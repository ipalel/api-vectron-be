const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const axios = require('axios');

const { ROOT_DIR } = require('../config/constants');
const logger = require('../utils/logger');

const BIN_DIR = path.join(ROOT_DIR, 'bin');
const BINARY_NAME = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
const LOCAL_BINARY_PATH = path.join(BIN_DIR, BINARY_NAME);

const QUICK_TUNNEL_REGEX = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const RESTART_DELAY_MS = 5000;

let tunnelProcess = null;
let quickTunnelUrl = null;
let restartTimer = null;
let shuttingDown = false;
let shutdownHooksRegistered = false;

function normalizeBaseUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch (_) {
    return null;
  }
}

function extractQuickTunnelUrl(text) {
  const match = QUICK_TUNNEL_REGEX.exec(String(text || ''));
  return match ? match[0].toLowerCase() : null;
}

function getQuickTunnelUrl() {
  return quickTunnelUrl;
}

function setQuickTunnelUrl(url) {
  quickTunnelUrl = normalizeBaseUrl(url);
}

/**
 * Menentukan base URL publik untuk Link Lab.
 * Prioritas:
 * 1. `process.env.LAB_PUBLIC_URL` (domain kustom / Named Tunnel)
 * 2. URL runtime dari Cloudflare Quick Tunnel (`https://*.trycloudflare.com`)
 * 3. Fallback dari header request (`X-Forwarded-Host` / `Host`)
 */
function getPublicBaseUrl(fallbackUrl) {
  const configured = normalizeBaseUrl(process.env.LAB_PUBLIC_URL);
  if (configured) return configured;
  if (quickTunnelUrl) return quickTunnelUrl;
  return normalizeBaseUrl(fallbackUrl) || fallbackUrl || 'http://127.0.0.1';
}

function getCloudflaredAssetName() {
  if (process.platform === 'linux' && process.arch === 'x64') {
    return 'cloudflared-linux-amd64';
  }
  if (process.platform === 'linux' && process.arch === 'arm64') {
    return 'cloudflared-linux-arm64';
  }
  if (process.platform === 'win32' && process.arch === 'x64') {
    return 'cloudflared-windows-amd64.exe';
  }
  return null;
}

function isExecutableAvailable(cmd) {
  try {
    const res = spawnSync(cmd, ['--version'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    return res.status === 0;
  } catch (_) {
    return false;
  }
}

async function ensureCloudflaredBinary() {
  const customPath = String(process.env.CLOUDFLARED_PATH || '').trim();
  if (customPath && fs.existsSync(customPath)) {
    return customPath;
  }

  if (isExecutableAvailable('cloudflared')) {
    return 'cloudflared';
  }

  if (fs.existsSync(LOCAL_BINARY_PATH)) {
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(LOCAL_BINARY_PATH, 0o755);
      } catch (_) {}
    }
    return LOCAL_BINARY_PATH;
  }

  const asset = getCloudflaredAssetName();
  if (!asset) {
    throw new Error(
      `Platform ${process.platform}/${process.arch} belum didukung untuk auto-download cloudflared`,
    );
  }

  const downloadUrl = `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`;
  logger.info('LAB', `Mengunduh cloudflared (${asset})...`);

  fs.mkdirSync(BIN_DIR, { recursive: true });
  const tempPath = `${LOCAL_BINARY_PATH}.tmp`;

  const response = await axios({
    method: 'GET',
    url: downloadUrl,
    responseType: 'stream',
    timeout: 60000,
    maxRedirects: 5,
  });

  await new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(tempPath);
    response.data.pipe(writer);
    writer.on('finish', resolve);
    writer.on('error', reject);
  });

  if (fs.existsSync(LOCAL_BINARY_PATH)) {
    fs.unlinkSync(LOCAL_BINARY_PATH);
  }
  fs.renameSync(tempPath, LOCAL_BINARY_PATH);

  if (process.platform !== 'win32') {
    fs.chmodSync(LOCAL_BINARY_PATH, 0o755);
  }

  logger.info('LAB', `cloudflared siap di ${LOCAL_BINARY_PATH}`);
  return LOCAL_BINARY_PATH;
}

function registerShutdownHooks() {
  if (shutdownHooksRegistered) return;
  shutdownHooksRegistered = true;

  const cleanup = () => {
    stopLabTunnel();
  };

  process.once('exit', cleanup);
  process.once('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
}

function stopLabTunnel() {
  shuttingDown = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (tunnelProcess) {
    try {
      tunnelProcess.kill('SIGTERM');
    } catch (_) {}
    tunnelProcess = null;
  }
}

function startTunnelProcess(binaryPath, port) {
  if (shuttingDown) return;

  const tunnelToken = String(process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim();
  const useNamedTunnel = tunnelToken.length > 0;
  const targetUrl = `http://127.0.0.1:${port}`;

  const args = useNamedTunnel
    ? ['tunnel', '--no-autoupdate', 'run', '--token', tunnelToken]
    : ['tunnel', '--no-autoupdate', '--url', targetUrl];

  if (!useNamedTunnel) {
    quickTunnelUrl = null;
    logger.info('LAB', `Menjalankan Cloudflare Quick Tunnel -> ${targetUrl}`);
  } else {
    logger.info('LAB', 'Menjalankan Cloudflare Named Tunnel...');
  }

  const proc = spawn(binaryPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  tunnelProcess = proc;

  const handleOutput = (chunk) => {
    const text = String(chunk || '');
    if (!useNamedTunnel) {
      const found = extractQuickTunnelUrl(text);
      if (found && found !== quickTunnelUrl) {
        quickTunnelUrl = found;
        logger.info('LAB', `Quick Tunnel aktif: ${quickTunnelUrl}`);
      }
    }
    if (/error|failed|unable/i.test(text)) {
      const line = text.trim().split('\n')[0];
      if (line) logger.warn('LAB', `cloudflared: ${line}`);
    }
  };

  proc.stdout.on('data', handleOutput);
  proc.stderr.on('data', handleOutput);

  proc.on('error', (err) => {
    logger.error('LAB', `cloudflared process error: ${err.message}`);
  });

  proc.on('exit', (code, signal) => {
    if (tunnelProcess === proc) tunnelProcess = null;
    if (shuttingDown) return;

    logger.warn(
      'LAB',
      `cloudflared berhenti (code=${code}, signal=${signal}). Restart dalam ${RESTART_DELAY_MS / 1000}s...`,
    );
    restartTimer = setTimeout(() => {
      restartTimer = null;
      startTunnelProcess(binaryPath, port);
    }, RESTART_DELAY_MS);
  });
}

async function initLabTunnel(port) {
  const configuredPublic = normalizeBaseUrl(process.env.LAB_PUBLIC_URL);
  if (configuredPublic) {
    logger.info('LAB', `Host publik Link Lab (LAB_PUBLIC_URL): ${configuredPublic}`);
  }

  const tunnelToken = String(process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim();
  const quickEnv = String(process.env.LAB_QUICK_TUNNEL || '').trim().toLowerCase();
  const quickEnabled = quickEnv === '1' || quickEnv === 'true';

  if (!tunnelToken && !quickEnabled) {
    return;
  }

  shuttingDown = false;
  registerShutdownHooks();

  try {
    const binaryPath = await ensureCloudflaredBinary();
    startTunnelProcess(binaryPath, port);
  } catch (err) {
    logger.error('LAB', `Gagal memulai Cloudflare Tunnel: ${err.message}`);
  }
}

module.exports = {
  initLabTunnel,
  stopLabTunnel,
  getPublicBaseUrl,
  getQuickTunnelUrl,
  setQuickTunnelUrl,
  extractQuickTunnelUrl,
  normalizeBaseUrl,
};

// Load .env file if present (without overriding existing environment variables)
const fs = require('fs');
const path = require('path');
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = val;
    }
  }
} catch (_) {}

// Global Process Handlers & Log Suppression
const originalStdoutWrite = process.stdout.write.bind(process.stdout);
const originalStderrWrite = process.stderr.write.bind(process.stderr);
const logger = require('./src/utils/logger');

process.on('unhandledRejection', (reason) => {
  logger.error('SYSTEM', `Unhandled Rejection: ${reason?.message || reason}`);
});

process.on('uncaughtException', (err) => {
  logger.error('SYSTEM', `Uncaught Exception: ${err?.message || err}`);
});

process.stdout.write = (chunk, encoding, callback) => {
  if (typeof chunk === 'string' && (
    chunk.includes('Closing stale open session') ||
    chunk.includes('Closing session') ||
    chunk.includes('Failed to decrypt message') ||
    chunk.includes('Session error') ||
    chunk.includes('Closing open session') ||
    chunk.includes('Removing old closed'))
  ) return true;
  return originalStdoutWrite(chunk, encoding, callback);
};

process.stderr.write = (chunk, encoding, callback) => {
  if (typeof chunk === 'string' && (
    chunk.includes('Closing stale open session') ||
    chunk.includes('Closing session:') ||
    chunk.includes('Failed to decrypt message') ||
    chunk.includes('Session error:') ||
    chunk.includes('Closing open session') ||
    chunk.includes('Removing old closed'))
  ) return true;
  return originalStderrWrite(chunk, encoding, callback);
};

// Main Application Modules
const http = require('http');
const app = require('./src/app');
const { PORT } = require('./src/config/constants');
const { startUserSessions } = require('./src/services/whatsapp.service');
const { initTelegramBot } = require('./src/bot/bot.service');
const { initWebSocketServer } = require('./src/services/ws.service');
const { initSocketIO } = require('./src/services/rat.service');
const { initLabTunnel } = require('./src/services/labTunnel.service');

// Create HTTP Server for Express & WebSockets
const server = http.createServer(app);

// Inisialisasi WebSocket Server pada path /ws
initWebSocketServer(server);

// Inisialisasi Socket.io RAT Server
initSocketIO(server);

// Start Server & Bootstrap Services
const LISTEN_PORT = Number(process.env.PORT || process.env.SERVER_PORT) || PORT;
const LISTEN_HOST = process.env.HOST ? String(process.env.HOST).trim() : undefined;

const onServerListening = () => {
  const addr = server.address();
  const boundHost =
    (addr && typeof addr === 'object' ? addr.address : LISTEN_HOST) || 'all interfaces';
  const boundPort =
    (addr && typeof addr === 'object' ? addr.port : LISTEN_PORT) || LISTEN_PORT;

  logger.banner(boundPort);
  logger.info('SERVER', `HTTP & WebSocket server listening on ${boundHost}:${boundPort}`);
  logger.info('LAB', 'Link Lab AKTIF (/r/<id>, /api/lab/*)');

  // Inisialisasi Cloudflare Tunnel jika LAB_QUICK_TUNNEL=1 atau CLOUDFLARE_TUNNEL_TOKEN diset
  initLabTunnel(boundPort);

  // Inisialisasi WhatsApp Baileys user sessions
  startUserSessions();

  // Inisialisasi Telegram Bot
  initTelegramBot();

  logger.info('SERVER', 'All services initialized and ready');
};

if (LISTEN_HOST) {
  server.listen(LISTEN_PORT, LISTEN_HOST, onServerListening);
} else {
  server.listen(LISTEN_PORT, onServerListening);
}
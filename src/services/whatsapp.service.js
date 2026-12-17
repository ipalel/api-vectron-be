const fs = require('fs');
const path = require('path');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason
} = require('@whiskeysockets/baileys');
const { SESSION_PATH } = require('../config/constants');
const { sleep } = require('../utils/helper');
const logger = require('../utils/logger');

const activeConnections = {};
const biz = {}; // Untuk socket Business

// Koneksi yang sedang dibuka / akan dibuka (dipakai untuk reconnect on-demand).
const pendingConnects = new Map(); // `${owner}/${id}` -> Promise<sock|null>
// Waktu kegagalan terakhir untuk mencegah percobaan reconnect berulang.
const failedSessions = new Map(); // `${owner}/${id}` -> { at, code, permanent }
// Generasi sesi: dinaikkan saat sesi dihapus/di-pairing ulang agar koneksi
// lama yang masih in-flight tidak mendaftarkan diri kembali.
const sessionVersions = new Map(); // `${owner}/${id}` -> number

const waiting = async (ms) => new Promise(resolve => setTimeout(resolve, ms));

function sessionKey(owner, id) {
  return `${owner}/${id}`;
}

function getSessionVersion(owner, id) {
  return sessionVersions.get(sessionKey(owner, id)) || 0;
}

function invalidateSession(owner, id) {
  if (!owner || !id) return;
  const key = sessionKey(owner, id);
  sessionVersions.set(key, (sessionVersions.get(key) || 0) + 1);
  pendingConnects.delete(key);
  failedSessions.delete(key);
}

function markSessionFailure(owner, id, info = {}) {
  if (!owner || !id) return;
  failedSessions.set(sessionKey(owner, id), {
    at: Date.now(),
    code: info.code || 'UNKNOWN',
    permanent: !!info.permanent
  });
}

function clearSessionFailure(owner, id) {
  if (!owner || !id) return;
  failedSessions.delete(sessionKey(owner, id));
}

function registerActiveConnection(owner, id, sock) {
  const sessionId = String(id);
  activeConnections[sessionId] = sock;
  biz[sessionId] = sock;
  if (owner) {
    activeConnections[sessionKey(owner, sessionId)] = sock;
    biz[sessionKey(owner, sessionId)] = sock;
  }
  clearSessionFailure(owner, sessionId);
}

function unregisterActiveConnection(sock, id) {
  if (id) {
    if (activeConnections[String(id)] === sock) {
      delete activeConnections[String(id)];
      delete biz[String(id)];
    }
  }
  for (const key of Object.keys(activeConnections)) {
    if (activeConnections[key] === sock) {
      delete activeConnections[key];
      delete biz[key];
    }
  }
}

function isSocketUsable(sock) {
  if (!sock) return false;
  try {
    const ws = sock.ws;
    if (ws) {
      if (ws.isClosed === true) return false;
      if (ws.isOpen === false) return false;
      if (typeof ws.readyState === 'number' && ws.readyState !== 1) return false;
    }
    if (sock.authState && sock.authState.creds && sock.authState.creds.registered === false) {
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

function findUsableConnection(owner, id) {
  if (!id) return null;
  const keys = [String(id)];
  if (owner) keys.push(sessionKey(owner, id));
  for (const key of keys) {
    const sock = activeConnections[key];
    if (isSocketUsable(sock)) return sock;
  }
  return null;
}

/** Hapus hanya file sesi milik sender ini, jangan folder owner. */
function removeSessionFiles(folderPath, sessionName) {
  try {
    const sessionDir = path.join(folderPath, sessionName);
    if (fs.existsSync(sessionDir)) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }
    const legacyFile = path.join(folderPath, `${sessionName}.json`);
    if (fs.existsSync(legacyFile)) {
      fs.unlinkSync(legacyFile);
    }
  } catch (_) {}
}

async function connectSession(folderPath, sessionName, retries = 100, options = {}) {
  if (!makeWASocket) return null;

  const owner = path.basename(folderPath);
  const startVersion = options.version ?? getSessionVersion(owner, sessionName);
  const deadline = options.deadline || (options.openTimeoutMs ? Date.now() + options.openTimeoutMs : 0);

  return new Promise(async (resolve) => {
    let settled = false;
    let expiryTimer = null;
    const resolveOnce = (value) => {
      if (settled) return;
      settled = true;
      if (expiryTimer) clearTimeout(expiryTimer);
      resolve(value);
    };
    const isStale = () => getSessionVersion(owner, sessionName) !== startVersion;

    try {
      const sessionsFold = path.join(folderPath, sessionName);
      const { state, saveCreds } = await useMultiFileAuthState(sessionsFold);
      const { version } = await fetchLatestBaileysVersion();

      let sock = null;

      const expire = (code) => {
        if (settled) return;
        logger.warn('WHATSAPP', `Session '${sessionName}' timeout menghubungkan WhatsApp (${code})`);
        if (sock) {
          sock.__aborted = true;
          unregisterActiveConnection(sock, sessionName);
          try { sock.ws?.close(); } catch (_) {}
        }
        markSessionFailure(owner, sessionName, { code });
        resolveOnce(null);
      };

      const armDeadline = () => {
        if (!deadline || settled) return;
        if (expiryTimer) clearTimeout(expiryTimer);
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          expire('CONNECT_TIMEOUT');
          return;
        }
        expiryTimer = setTimeout(() => expire('CONNECT_TIMEOUT'), remaining);
        expiryTimer.unref?.();
      };

      if (isStale()) {
        resolveOnce(null);
        return;
      }

      sock = makeWASocket({
        auth: state,
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
        version: version,
        defaultQueryTimeoutMs: undefined,
      });

      sock.ev.on("creds.update", saveCreds);

      sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
        if (expiryTimer) {
          clearTimeout(expiryTimer);
          expiryTimer = null;
        }
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reason = lastDisconnect?.error?.message || 'unknown';
        const isLoggedOut = statusCode === DisconnectReason?.loggedOut || statusCode === 403;

        if (connection === "open") {
          if (sock.__aborted || sock.__deleted || isStale()) {
            sock.__deleted = true;
            unregisterActiveConnection(sock, sessionName);
            try { sock.ws?.close(); } catch (_) {}
            resolveOnce(null);
            return;
          }
          registerActiveConnection(owner, sessionName, sock);
          logger.info('WHATSAPP', `Session '${sessionName}' connected successfully`);
          resolveOnce(sock);
        } else if (connection === "close") {
          // Abaikan close dari socket yang sudah dibuang (timeout/diganti).
          if (sock.__aborted) {
            resolveOnce(null);
            return;
          }
          logger.warn('WHATSAPP', `Session '${sessionName}' closed (Status: ${statusCode || 'unknown'}) - ${reason}`);
          unregisterActiveConnection(sock, sessionName);

          // Sesi yang sudah dihapus user tidak boleh dihidupkan lagi.
          if (sock.__deleted) {
            resolveOnce(null);
            return;
          }

          if (isStale()) {
            resolveOnce(null);
            return;
          }

          if (statusCode === 440) {
            logger.warn('WHATSAPP', `Session '${sessionName}' digantikan koneksi lain (conflict)`);
            markSessionFailure(owner, sessionName, { code: statusCode });
            if (!options.preserveSession) {
              removeSessionFiles(folderPath, sessionName);
            }
            resolveOnce(null);
            return;
          }

          if (isLoggedOut) {
            logger.warn('WHATSAPP', `Session '${sessionName}' logout dari WhatsApp; perlu pairing ulang`);
            markSessionFailure(owner, sessionName, { code: statusCode, permanent: true });
            if (!options.preserveSession) {
              removeSessionFiles(folderPath, sessionName);
            }
            resolveOnce(null);
            return;
          }

          if (retries > 0) {
            await sleep(3000);
            if (isStale()) {
              resolveOnce(null);
              return;
            }
            const nextSock = await connectSession(folderPath, sessionName, retries - 1, {
              ...options,
              version: startVersion,
              deadline
            });
            resolveOnce(nextSock);
          } else {
            logger.warn('WHATSAPP', `Session '${sessionName}' gagal reconnect (retry habis)`);
            markSessionFailure(owner, sessionName, { code: statusCode });
            resolveOnce(null);
          }
        }
      });

      armDeadline();
    } catch (err) {
      logger.debug('WHATSAPP', `Session '${sessionName}' skipped (inactive/invalid): ${err.message}`);
      markSessionFailure(owner, sessionName, { code: 'INIT_ERROR' });
      resolveOnce(null);
    }
  });
}

/**
 * Pastikan sender punya socket aktif. Jika belum ada di memori tetapi file
 * sesinya masih tersimpan, coba reconnect dari disk (dengan dedupe + cooldown).
 */
function ensureSessionConnected(owner, sessionId, options = {}) {
  const ownerName = String(owner || '').trim();
  const id = String(sessionId || '').trim();
  if (!ownerName || !id) return Promise.resolve(null);

  const existing = findUsableConnection(ownerName, id);
  if (existing) return Promise.resolve(existing);

  const ownerDir = path.join(SESSION_PATH, ownerName);
  const sessionDir = path.join(ownerDir, id);
  if (!fs.existsSync(path.join(sessionDir, 'creds.json'))) {
    return Promise.resolve(null);
  }

  const key = sessionKey(ownerName, id);
  const version = getSessionVersion(ownerName, id);
  const failure = failedSessions.get(key);
  if (failure) {
    const cooldownMs = failure.permanent
      ? 5 * 60 * 1000
      : (options.cooldownMs ?? 20000);
    if (Date.now() - failure.at < cooldownMs) {
      return Promise.resolve(null);
    }
  }

  let pending = pendingConnects.get(key);
  if (!pending) {
    logger.info('WHATSAPP', `Mencoba menghubungkan ulang sender '${id}' milik '${ownerName}' dari sesi tersimpan`);
    pending = connectSession(ownerDir, id, 1, {
      preserveSession: true,
      openTimeoutMs: 15000,
      version
    })
      .then((sock) => {
        if (getSessionVersion(ownerName, id) !== version) return null;
        const usable = isSocketUsable(sock);
        if (usable) {
          logger.info('WHATSAPP', `Sender '${id}' milik '${ownerName}' aktif kembali`);
          return sock;
        }
        // Jangan menimpa kegagalan permanen (mis. 401 logout) dari connectSession.
        if (!failedSessions.has(key)) {
          markSessionFailure(ownerName, id, { code: 'CONNECT_FAILED' });
        }
        return null;
      })
      .catch((err) => {
        if (getSessionVersion(ownerName, id) !== version) return null;
        logger.warn('WHATSAPP', `Gagal reconnect sender '${id}' milik '${ownerName}': ${err.message}`);
        if (!failedSessions.has(key)) {
          markSessionFailure(ownerName, id, { code: 'CONNECT_ERROR' });
        }
        return null;
      })
      .finally(() => {
        if (pendingConnects.get(key) === pending) {
          pendingConnects.delete(key);
        }
      });
    pendingConnects.set(key, pending);
  }

  const timeoutMs = options.timeoutMs ?? 7000;
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(null);
      }
    }, timeoutMs);
    pending.then((sock) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const stillValid = getSessionVersion(ownerName, id) === version;
      resolve(stillValid && isSocketUsable(sock) ? sock : null);
    }).catch(() => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(null);
    });
  });
}

async function pairingWa(number, owner, attempt = 1) {
  if (!makeWASocket) return null;
  if (attempt > 5) {
    logger.warn('WHATSAPP', `Reconnect sender '${number}' dihentikan setelah 5 percobaan`);
    return false;
  }

  const version = getSessionVersion(owner, number);
  const sessionDir = path.join(SESSION_PATH, owner, number);
  if (!fs.existsSync(SESSION_PATH)) fs.mkdirSync(SESSION_PATH, { recursive: true });
  if (!fs.existsSync(sessionDir)) fs.mkdirSync(sessionDir, { recursive: true });

  try {
    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    const { version: waVersion } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      auth: state,
      printQRInTerminal: false,
      logger: pino({ level: "silent" }),
      version: waVersion,
      defaultQueryTimeoutMs: undefined,
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect } = update;

      if (connection === "close") {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reason = lastDisconnect?.error?.message || 'unknown';
        unregisterActiveConnection(sock, number);

        // Sesi sudah dihapus lewat /deleteSender (atau sudah di-pairing ulang): jangan reconnect.
        if (sock.__deleted || getSessionVersion(owner, number) !== version) {
          logger.info('WHATSAPP', `Deleted session '${number}' closed without reconnect`);
          return;
        }

        const isLoggedOut = statusCode === DisconnectReason?.loggedOut || statusCode === 403;
        logger.warn('WHATSAPP', `Sender socket '${number}' closed (Status: ${statusCode || 'unknown'}) - ${reason}`);

        if (isLoggedOut) {
          logger.warn('WHATSAPP', `Sender socket '${number}' logout dari WhatsApp; perlu pairing ulang`);
          markSessionFailure(owner, number, { code: statusCode, permanent: true });
          return;
        }

        // Sudah ada socket lain yang aktif untuk sender ini: jangan buka koneksi kedua.
        const existing = findUsableConnection(owner, number);
        if (existing && existing !== sock) {
          logger.info('WHATSAPP', `Sender '${number}' sudah punya koneksi aktif; reconnect dilewati`);
          return;
        }

        if (attempt >= 5) {
          logger.warn('WHATSAPP', `Reconnect sender '${number}' dihentikan setelah 5 percobaan`);
          markSessionFailure(owner, number, { code: statusCode });
          return;
        }

        logger.info('WHATSAPP', `Reconnecting '${number}' (Attempt ${attempt + 1}/5)`);
        await waiting(3000);
        if (sock.__deleted || getSessionVersion(owner, number) !== version) return;
        await pairingWa(number, owner, attempt + 1);
      } else if (connection === "open") {
        if (sock.__deleted || getSessionVersion(owner, number) !== version) {
          unregisterActiveConnection(sock, number);
          try { sock.ws?.close(); } catch (_) {}
          return;
        }
        attempt = 1;
        registerActiveConnection(owner, number, sock);
        logger.info('WHATSAPP', `Sender socket '${number}' aktif (owner: ${owner})`);
        const sourceCreds = path.join(sessionDir, 'creds.json');
        const destCreds = path.join(SESSION_PATH, owner, `${number}.json`);

        try {
          await waiting(3000);
          if (!isSocketUsable(sock) || sock.__deleted || getSessionVersion(owner, number) !== version) return;
          if (fs.existsSync(sourceCreds)) {
            const data = fs.readFileSync(sourceCreds);
            fs.writeFileSync(destCreds, data);
            logger.info('WHATSAPP', `Session credentials synced for '${number}'`);
          }
        } catch (e) {
          logger.error('WHATSAPP', `Failed to sync credentials for '${number}': ${e.message}`);
        }
      }
    });

    return sock;
  } catch (err) {
    logger.error('WHATSAPP', `Gagal membuka socket sender '${number}': ${err.message}`);
    markSessionFailure(owner, number, { code: 'INIT_ERROR' });
    return null;
  }
}

async function checkActiveSessionInFolder(username) {
  const userPath = path.join(SESSION_PATH, username);
  if (!fs.existsSync(userPath)) return null;

  try {
    const items = fs.readdirSync(userPath);
    for (const item of items) {
      // 1. Nama folder sesi aktif di memori.
      const dirSock = findUsableConnection(username, item);
      if (dirSock) return dirSock;

      // 2. File .json legacy -> nama sesi tanpa ekstensi.
      if (item.endsWith('.json')) {
        const sessionName = path.basename(item, '.json');
        const legacySock = findUsableConnection(username, sessionName);
        if (legacySock) return legacySock;
      }
    }
  } catch (_) {}
  return null;
}

async function startUserSessions() {
  const baseDir = SESSION_PATH;

  if (fs.existsSync(baseDir)) {
    const subfolders = fs.readdirSync(baseDir)
      .map(name => path.join(baseDir, name))
      .filter(p => {
        try {
          return fs.lstatSync(p).isDirectory();
        } catch (_) {
          return false;
        }
      });

    for (const folder of subfolders) {
      try {
        const items = fs.readdirSync(folder);

        for (const item of items) {
          const full = path.join(folder, item);

          // 1. Subfolder sesi (cth: nomor/creds.json)
          if (fs.existsSync(full) && fs.lstatSync(full).isDirectory()) {
            const credPath = path.join(full, 'creds.json');
            if (fs.existsSync(credPath)) {
              if (findUsableConnection(path.basename(folder), item)) continue;
              try {
                await connectSession(folder, item);
              } catch (err) {
                logger.error('WHATSAPP', `Failed to start session '${item}': ${err.message}`);
              }
            }
          }
          // 2. File .json langsung
          else if (item.endsWith(".json")) {
            const sessionName = path.basename(item, ".json");
            if (findUsableConnection(path.basename(folder), sessionName)) continue;
            // Hindari koneksi ganda bila folder sesi dengan id yang sama sudah ada.
            if (fs.existsSync(path.join(folder, sessionName))) continue;
            try {
              await connectSession(folder, sessionName);
            } catch (err) {
              logger.error('WHATSAPP', `Failed to start session '${sessionName}': ${err.message}`);
            }
          }
        }
      } catch (err) {
        logger.error('WHATSAPP', `Directory scan error on '${folder}': ${err.message}`);
      }
    }
  }
}

module.exports = {
  activeConnections,
  biz,
  connectSession,
  pairingWa,
  ensureSessionConnected,
  invalidateSession,
  isSocketUsable,
  checkActiveSessionInFolder,
  startUserSessions
};

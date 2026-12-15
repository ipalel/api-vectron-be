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

const waiting = async (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function connectSession(folderPath, sessionName, retries = 100) {
  if (!makeWASocket) return;

  return new Promise(async (resolve) => {
    try {
      const sessionsFold = path.join(folderPath, sessionName);
      const { state } = await useMultiFileAuthState(sessionsFold);
      const { version } = await fetchLatestBaileysVersion();

      const sock = makeWASocket({
        auth: state,
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
        version: version,
        defaultQueryTimeoutMs: undefined,
      });

      sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason?.loggedOut || statusCode === 403;

        if (connection === "open") {
          activeConnections[sessionName] = sock;
          biz[sessionName] = sock;
          logger.info('WHATSAPP', `Session '${sessionName}' connected successfully`);
          resolve();
        } else if (connection === "close") {
          logger.warn('WHATSAPP', `Session '${sessionName}' closed (Status: ${statusCode || 'unknown'})`);

          // Sesi yang sudah dihapus user tidak boleh dihidupkan lagi.
          if (sock.__deleted) {
            delete activeConnections[sessionName];
            delete biz[sessionName];
            resolve();
            return;
          }

          if (statusCode === 440) {
            delete activeConnections[sessionName];
            delete biz[sessionName];
            if (fs.existsSync(folderPath)) {
              fs.rmSync(folderPath, { recursive: true, force: true });
            }
          } else if (!isLoggedOut && retries > 0) {
            await sleep(3000);
            resolve(await connectSession(folderPath, sessionName, retries - 1));
          } else {
            logger.warn('WHATSAPP', `Session '${sessionName}' logged out or retries exhausted`);
            if (fs.existsSync(folderPath)) {
              fs.rmSync(folderPath, { recursive: true, force: true });
            }
            delete activeConnections[sessionName];
            delete biz[sessionName];
            resolve();
          }
        }
      });
    } catch (err) {
      logger.debug('WHATSAPP', `Session '${sessionName}' skipped (inactive/invalid)`);
      resolve();
    }
  });
}

async function pairingWa(number, owner, attempt = 1) {
  if (!makeWASocket) return null;
  if (attempt >= 5) return false;

  const sessionDir = path.join(SESSION_PATH, owner, number);
  if (!fs.existsSync(SESSION_PATH)) fs.mkdirSync(SESSION_PATH, { recursive: true });
  if (!fs.existsSync(sessionDir)) fs.mkdirSync(sessionDir, { recursive: true });

  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    auth: state,
    printQRInTerminal: false,
    logger: pino({ level: "silent" }),
    version: version,
    defaultQueryTimeoutMs: undefined,
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === "close") {
      // Sesi sudah dihapus lewat /deleteSender: jangan reconnect/re-register.
      if (sock.__deleted) {
        delete activeConnections[number];
        delete biz[number];
        logger.info('WHATSAPP', `Deleted session '${number}' closed without reconnect`);
        return;
      }

      const isLoggedOut = lastDisconnect?.error?.output?.statusCode === DisconnectReason?.loggedOut;
      if (!isLoggedOut) {
        logger.info('WHATSAPP', `Reconnecting '${number}' (Attempt ${attempt}/5)`);
        await waiting(3000);
        await pairingWa(number, owner, attempt + 1);
      } else {
        delete activeConnections[number];
        delete biz[number];
      }
    } else if (connection === "open") {
      activeConnections[number] = sock;
      biz[number] = sock;
      const sourceCreds = path.join(sessionDir, 'creds.json');
      const destCreds = path.join(SESSION_PATH, owner, `${number}.json`);

      try {
        await waiting(3000);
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

async function checkActiveSessionInFolder(username) {
  const userPath = path.join(SESSION_PATH, username);
  if (!fs.existsSync(userPath)) return null;

  try {
    const items = fs.readdirSync(userPath);
    for (const item of items) {
      // 1. Cek jika nama folder sesi aktif di memori
      if (activeConnections[item]) return activeConnections[item];
      if (activeConnections[`${username}/${item}`]) return activeConnections[`${username}/${item}`];

      // 2. Cek file .json langsung
      if (item.endsWith('.json')) {
        const sessionName = path.basename(item, '.json');
        if (activeConnections[sessionName]) return activeConnections[sessionName];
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
              if (activeConnections[item]) continue;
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
            if (activeConnections[sessionName]) continue;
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
  checkActiveSessionInFolder,
  isSocketUsable,
  startUserSessions
};

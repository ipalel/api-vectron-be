const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason
} = require('@whiskeysockets/baileys');
const { loadDatabase, activeKeys, getActiveCredsInFolder, getAllActiveCreds, saveUserLog } = require('../services/database.service');
const { SESSION_PATH } = require('../config/constants');
const { activeConnections, pairingWa, isSocketUsable } = require('../services/whatsapp.service');
const logger = require('../utils/logger');

const waiting = async (ms) => new Promise(resolve => setTimeout(resolve, ms));

function findActiveSocket(cred) {
  if (!cred) return null;
  const keys = [cred.id, cred.sessionName].filter(Boolean);
  for (const key of keys) {
    const sock = activeConnections[key];
    if (isSocketUsable(sock)) return sock;
  }
  return null;
}

// Karakter Crockford base32 (tanpa I, L, O, U) — format kode pairing WhatsApp.
const PAIRING_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTVWXYZ';

/**
 * Buat kode pairing 8 digit acak yang valid.
 * Kode pairing WhatsApp dibuat di sisi companion (client), lalu dipakai
 * HP utama untuk membuka kunci ephemeral key saat proses link perangkat.
 */
function generatePairingCode() {
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
  }
  return code;
}

// Kode pairing WhatsApp hanya hidup sebentar dan sekali pakai.
// Simpan socket pairing yang sedang berjalan agar tidak ada dua koneksi
// yang saling berebut sesi yang sama.
const PAIRING_TTL_MS = 60 * 1000;
const activePairingSockets = new Map(); // `${username}:${number}` -> socket

/** Normalisasi nomor ke format internasional: hanya digit, tanpa '+', spasi, atau 0 depan. */
function normalizePhoneNumber(input) {
  let digits = String(input || '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  return digits;
}

/** Tutup socket pairing lama (jika ada) untuk key yang sama. */
function closePairingSocket(pairingKey) {
  const old = activePairingSockets.get(pairingKey);
  if (!old) return;
  activePairingSockets.delete(pairingKey);
  try {
    old.end?.(undefined);
  } catch (_) {}
}

const senderController = {
  // GET /getSenderStats
  getSenderStats: (req, res) => {
    let key = req.query?.key || req.body?.key;
    let mode = req.query?.mode || req.body?.mode;
    const keyInfo = activeKeys[key];
    if (!keyInfo) return res.status(401).json({ valid: false, error: "Invalid session key" });

    const username = keyInfo.username;

    // 1. Ambil Private Sender milik user, tandai online hanya jika socket aktif.
    const privateCreds = getActiveCredsInFolder(username).map(c => {
      const online = !!findActiveSocket(c);
      return { ...c, isOnline: online, status: online ? 'online' : 'offline' };
    });
    const privateCount = privateCreds.filter(c => c.isOnline).length;

    // 2. Ambil Global Sender seluruh akun, hanya hitung socket yang benar-benar aktif.
    const allGlobalCreds = getAllActiveCreds().map(c => {
      const online = !!findActiveSocket(c);
      return { ...c, isOnline: online, status: online ? 'online' : 'offline' };
    });
    const onlineSockets = new Set(
      Object.values(activeConnections).filter(isSocketUsable)
    );
    const globalCount = Math.max(
      allGlobalCreds.filter(c => c.isOnline).length,
      onlineSockets.size
    );

    const count = mode === "global" ? globalCount : privateCount;

    return res.json({
      valid: true,
      status: true,
      mode: mode || "private",
      activeCount: count,
      privateCount: privateCount,
      globalCount: globalCount,
      private_senders: privateCreds,
      global_senders: allGlobalCreds
    });
  },

  // GET /mySender
  mySender: (req, res) => {
    const key = req.query?.key || req.body?.key;
    const keyInfo = activeKeys[key];
    if (!keyInfo) return res.status(401).json({ valid: false, error: "Invalid session key" });

    const db = loadDatabase();
    const user = db.find(u => u.username === keyInfo.username);
    if (!user) return res.status(401).json({ valid: false, error: "User not found" });

    const userRole = (user.role || 'member').toLowerCase();
    let conns = [];

    // Jika role owner atau vip, tampilkan seluruh sender di sistem
    if (['owner', 'vip'].includes(userRole)) {
      conns = getAllActiveCreds();
    } else {
      conns = getActiveCredsInFolder(user.username);
    }

    // Periksa status online socket memori untuk tiap koneksi
    const enrichedConns = conns.map(c => {
      const isOnline = !!findActiveSocket(c);
      return {
        ...c,
        isOnline: isOnline,
        status: isOnline ? 'online' : 'offline'
      };
    });

    return res.json({
      valid: true,
      role: userRole,
      isAllSenders: ['owner', 'vip'].includes(userRole),
      connections: enrichedConns
    });
  },

  // GET /getPairing
  getPairing: async (req, res) => {
    const key = req.query?.key || req.body?.key;
    const rawNumber = req.query?.number || req.body?.number;
    const keyInfo = activeKeys[key];
    if (!keyInfo) return res.json({ valid: false, error: "Invalid session key" });

    const db = loadDatabase();
    const user = db.find(u => u.username === keyInfo.username);
    if (!user) return res.status(401).json({ valid: false, error: "User not found" });

    const number = normalizePhoneNumber(rawNumber);
    if (!number || number.length < 8) {
      return res.status(400).json({
        valid: false,
        error: "Nomor tidak valid. Gunakan format internasional tanpa '+', contoh 628xxxxxxxxxx."
      });
    }

    if (!makeWASocket) {
      return res.status(500).json({ valid: false, error: "Baileys engine not loaded" });
    }

    const pairingKey = `${user.username}:${number}`;

    try {
      // Jangan tinggalkan socket pairing lama yang masih hidup: dua koneksi
      // dengan kredensial yang sama bisa membuat proses pairing gagal.
      closePairingSocket(pairingKey);

      const baseDir = path.join(SESSION_PATH, user.username);
      const sessionDir = path.join(baseDir, number);

      if (fs.existsSync(sessionDir)) {
        fs.rmSync(sessionDir, { recursive: true, force: true });
      }

      if (!fs.existsSync(baseDir)) {
        fs.mkdirSync(baseDir, { recursive: true });
      }

      fs.mkdirSync(sessionDir, { recursive: true });

      const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
      const { version } = await fetchLatestBaileysVersion();

      const sock = makeWASocket({
        keepAliveIntervalMs: 50000,
        // "info" supaya error pairing dari engine kelihatan di terminal.
        logger: pino({ level: "info" }),
        auth: state,
        syncFullHistory: true,
        markOnlineOnConnect: true,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 0,
        generateHighQualityLinkPreview: true,
        browser: ["Ubuntu", "Chrome", "20.0.04"],
        version
      });

      activePairingSockets.set(pairingKey, sock);

      sock.ev.on("creds.update", saveCreds);

      sock.ev.on("connection.update", async ({ connection, lastDisconnect, isNewLogin, pairingCode: emittedCode }) => {
        if (emittedCode) {
          logger.info('SENDER', `Pairing code emitted for '${number}': ${emittedCode}`);
        }
        if (isNewLogin) {
          logger.info('SENDER', `New login confirmed for '${number}'`);
        }

        if (connection === "open") {
          if (activePairingSockets.get(pairingKey) === sock) {
            activePairingSockets.delete(pairingKey);
          }
          // Simpan socket yang baru selesai pairing agar bisa langsung dipakai
          // untuk mengirim payload tanpa harus menunggu reconnect.
          activeConnections[number] = sock;
          logger.info('SENDER', `Pairing completed for '${number}' (User: ${user.username})`);
          return;
        }

        if (connection === "close") {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const reason = lastDisconnect?.error?.message || 'unknown';
          logger.warn(
            'SENDER',
            `Pairing socket '${number}' closed (status: ${statusCode || 'unknown'}) - ${reason}`
          );

          if (activePairingSockets.get(pairingKey) === sock) {
            activePairingSockets.delete(pairingKey);
          }

          const isLoggedOut = statusCode === DisconnectReason?.loggedOut;
          if (isLoggedOut) {
            delete activeConnections[number];
            return;
          }

          // Selama perangkat belum terdaftar, JANGAN reconnect otomatis:
          // reconnect di tengah proses pairing justru membatalkan kode yang
          // sedang dimasukkan di HP. Reconnect hanya perlu setelah registered.
          if (sock.authState.creds.registered) {
            await waiting(3000);
            await pairingWa(number, user.username);
          }
        }
      });

      // Tunggu WebSocket benar-benar terbuka sebelum mengirim companion_hello.
      // Kalau dikirim terlalu cepat, server menolak pairing tanpa error terlihat
      // dan HP akan menampilkan pesan seperti "periksa nomor telepon".
      try {
        if (typeof sock.waitForSocketOpen === 'function') {
          await sock.waitForSocketOpen();
        }
      } catch (e) {
        logger.warn('SENDER', `Socket belum siap untuk '${number}': ${e.message}`);
      }
      await waiting(1500);

      if (sock.authState.creds.registered) {
        closePairingSocket(pairingKey);
        return res.json({
          valid: false,
          error: "Nomor ini sudah tertaut. Hapus sender terlebih dahulu lalu coba pairing ulang."
        });
      }

      const code = await sock.requestPairingCode(number, generatePairingCode());
      if (!code) {
        closePairingSocket(pairingKey);
        return res.json({ valid: false, error: "Gagal membuat kode pairing." });
      }

      // Tutup socket bila kode tidak dipakai dalam masa berlakunya.
      const expiryTimer = setTimeout(() => {
        if (activePairingSockets.get(pairingKey) === sock) {
          // Jangan putus kalau perangkat sudah terdaftar dan tinggal finalisasi.
          if (sock.authState.creds.registered) return;
          activePairingSockets.delete(pairingKey);
          try {
            sock.end?.(undefined);
          } catch (_) {}
          logger.info('SENDER', `Pairing window for '${number}' expired without use`);
        }
      }, PAIRING_TTL_MS);
      expiryTimer.unref?.();

      logger.info(
        'SENDER',
        `Pairing code generated for '${number}' (User: ${user.username}, valid ${PAIRING_TTL_MS / 1000}s)`
      );

      return res.json({
        valid: true,
        number,
        pairingCode: code,
        expiresIn: Math.floor(PAIRING_TTL_MS / 1000)
      });
    } catch (err) {
      closePairingSocket(pairingKey);
      logger.error('SENDER', `Pairing error for number '${number}': ${err.message}`);
      return res.status(500).json({ valid: false, error: err.message });
    }
  },

  // GET or POST /deleteSender
  deleteSender: (req, res) => {
    const key = req.query?.key || req.body?.key;
    const senderId = req.query?.senderId || req.body?.senderId || req.query?.number || req.body?.number || req.query?.id || req.body?.id;

    const keyInfo = activeKeys[key];
    if (!keyInfo) return res.status(401).json({ valid: false, error: "Invalid session key" });
    if (!senderId) return res.status(400).json({ valid: false, error: "Sender ID is required" });

    // Mendukung format "Darkness/6285784600825" atau "6285784600825"
    let targetUser = keyInfo.username;
    let number = senderId;
    if (senderId.includes('/')) {
      const parts = senderId.split('/');
      targetUser = parts[0] || targetUser;
      number = parts[1] || senderId;
    }

    // Role check
    if (targetUser !== keyInfo.username && keyInfo.role !== 'owner') {
      logger.warn('SENDER', `Unauthorized delete attempt on sender '${senderId}' by '${keyInfo.username}'`);
      return res.status(403).json({ valid: false, error: "Unauthorized sender deletion" });
    }

    const targetFile = path.join(SESSION_PATH, targetUser, `${number}.json`);
    const targetFolder = path.join(SESSION_PATH, targetUser, number);

    if (activeConnections[number]) {
      try {
        // Tandai agar handler close tidak reconnect dan membuat sesi lagi.
        activeConnections[number].__deleted = true;
        activeConnections[number].ws?.close();
      } catch (_) {}
      delete activeConnections[number];
    }

    if (fs.existsSync(targetFile)) {
      try { fs.unlinkSync(targetFile); } catch (_) {}
    }
    if (fs.existsSync(targetFolder)) {
      try { fs.rmSync(targetFolder, { recursive: true, force: true }); } catch (_) {}
    }

    logger.info('SENDER', `Sender session '${number}' (User: ${targetUser}) deleted by '${keyInfo.username}'`);

    saveUserLog(
      keyInfo.username,
      "sender",
      "Hapus Sesi Sender",
      `Session: ${number} | User: ${targetUser}`
    );

    return res.json({ valid: true, success: true, message: `Sender ${number} deleted` });
  }
};

module.exports = senderController;

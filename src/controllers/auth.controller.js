const {
  loadDatabase,
  saveDatabase,
  loadKeyList,
  saveKeyList,
  recordKey,
  saveUserLog,
  activeKeys
} = require('../services/database.service');
const { generateKey, isExpired } = require('../utils/helper');
const { BUGS, DDOS } = require('../config/constants');
const logger = require('../utils/logger');
const crypto = require('crypto');

const { sessions, saveRatSession, deleteRatSession } = require('../services/rat.service');

const authController = {
  // GET or POST /validate
  validate: (req, res) => {
    const username = req.body?.username || req.query?.username;
    const password = req.body?.password || req.query?.password;
    const version = req.body?.version || req.query?.version;
    const androidId = req.body?.androidId || req.query?.androidId;

    if (!androidId) {
      logger.warn('AUTH', `Validation rejected: Missing androidId for '${username}'`);
      return res.json({ valid: false, message: "Device ID tidak terdeteksi. Silakan coba lagi." });
    }

    const db = loadDatabase();
    const userIndex = db.findIndex(u => u.username === username && u.password === password);
    
    // --- LOGIKA CEK PERANGKAT (DEVICE LOCK) ---
    const keyList = loadKeyList();
    const existingSession = keyList.find(e => e.username === username);

    // Jika user sudah punya session dan Device ID berbeda dengan yang login sekarang
    if (existingSession) {
      const oldAndroid = existingSession.androidId;
      const newAndroid = androidId;
    }

    if (userIndex === -1) {
      logger.warn('AUTH', `Validation failed for unknown or invalid credentials: '${username}'`);
      return res.json({ valid: false, message: "Username atau password salah." });
    }

    const user = db[userIndex];

    if (isExpired(user)) {
      logger.warn('AUTH', `Validation failed: User account expired: '${username}'`);
      return res.json({ valid: true, expired: true, message: "Masa aktif akun telah habis." });
    }

    // --- Device Lock / Binding Security ---
    // Jika akun sudah tertanam di perangkat lain dan belum logout:
    if (user.deviceId && user.deviceId !== androidId) {
      logger.warn('AUTH', `Login rejected: '${username}' is bound to another device (Active: ${user.deviceId} | Attempted: ${androidId})`);
      return res.json({
        valid: false,
        deviceMismatch: true,
        message: "Akun ini sedang aktif di perangkat lain. Silakan logout terlebih dahulu di perangkat lama jika ingin berpindah perangkat."
      });
    }

    // Tanamkan deviceId ke akun jika belum ada
    if (!user.deviceId) {
      db[userIndex].deviceId = androidId;
      saveDatabase(db);
      logger.info('AUTH', `Device ID '${androidId}' bound to user account '${username}'`);
    }

    const key = generateKey();
    activeKeys[key] = {
      username,
      created: Date.now(),
      expires: Date.now() + 24 * 60 * 60 * 1000,
    };

    const clientIp = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || '127.0.0.1';
    const deviceName = req.body?.deviceName || req.query?.deviceName || androidId;

    recordKey({
      username,
      key,
      role: user.role || 'member',
      ip: clientIp,
      androidId,
    });

    saveUserLog(
      username,
      "login",
      "Login Berhasil",
      `IP: ${clientIp} | Device: ${deviceName}`
    );

    logger.info('AUTH', `User '${username}' (Role: ${user.role || 'member'}) authenticated successfully from IP: ${clientIp} (Device: ${androidId})`);
    
    // === TAMBAHKAN UID DI SINI ===
    // Pastikan user punya UID, jika belum buat baru
    if (!user.uid) {
      user.uid = crypto.randomBytes(16).toString('hex');
      saveDatabase(db); // Simpan perubahan UID ke database
    }

    // Simpan session untuk RAT (Socket.io auth) — persist ke disk
    saveRatSession(key, {
      username: user.username,
      uid: user.uid
    });
    // ==================================

    return res.json({
      valid: true,
      expired: false,
      key,
      expiredDate: user.expiredDate,
      role: user.role || "member",
      listBug: BUGS,
      listDdos: DDOS,
      uid: user.uid // ⬅️ Tambahkan UID di response
    });
  },

  // GET or POST /myInfo
  myInfo: (req, res) => {
    const username = req.query?.username || req.body?.username;
    const password = req.query?.password || req.body?.password;
    const androidId = req.query?.androidId || req.body?.androidId;
    const key = req.query?.key || req.body?.key;

    const db = loadDatabase();
    const user = db.find(u => u.username === username && u.password === password);
    const keyList = loadKeyList();
    const userKey = keyList.find(k => k.username === username);

    if (!userKey) {
      logger.warn('AUTH', `Session query rejected: Invalid or missing session key for '${username}'`);
      return res.json({ valid: false, reason: "session" });
    }

    // Cek mismatch device
    if ((user?.deviceId && androidId && user.deviceId !== androidId) ||
        (androidId && userKey.androidId && userKey.androidId !== androidId)) {
      logger.warn('AUTH', `Session query rejected: Device mismatch for '${username}' (Bound: ${user?.deviceId || userKey.androidId} != Current: ${androidId})`);
      return res.json({ valid: false, reason: "device", message: "Akun sedang aktif di perangkat lain." });
    }

    if (!user) {
      logger.warn('AUTH', `Session query failed: User not found '${username}'`);
      return res.json({ valid: false });
    }

    if (isExpired(user)) {
      logger.warn('AUTH', `Session query: User '${username}' expired`);
      return res.json({ valid: true, expired: true });
    }

    const clientIp = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || '127.0.0.1';

    recordKey({
      username,
      key,
      role: user.role || 'member',
      ip: clientIp,
      androidId: androidId || userKey.androidId
    });
    
    // === TAMBAHKAN UID DI SINI ===
    // Pastikan user punya UID, jika belum buat baru
    if (!user.uid) {
      user.uid = crypto.randomBytes(16).toString('hex');
      saveDatabase(db); // Simpan perubahan UID ke database
    }

    // Simpan session untuk RAT (Socket.io auth) — persist ke disk
    saveRatSession(key, {
      username: user.username,
      uid: user.uid
    });
    // ==================================

    console.log("[✅ INFO] Info dikirim untuk:", username);

    return res.json({
      valid: true,
      expired: false,
      key,
      username: user.username,
      password: "******",
      expiredDate: user.expiredDate,
      role: user.role || "member",
      listBug: BUGS,
      listDdos: DDOS,
      uid: user.uid // ⬅️ Tambahkan UID di response
    });
  },

  // GET or POST /logout
  logout: (req, res) => {
    const key = req.query?.key || req.body?.key;
    const username = req.query?.username || req.body?.username;

    const db = loadDatabase();
    let targetUsername = username;

    if (!targetUsername && key && activeKeys[key]) {
      targetUsername = activeKeys[key].username;
    }

    if (targetUsername) {
      const idx = db.findIndex(u => u.username === targetUsername);
      if (idx !== -1) {
        delete db[idx].deviceId;
        saveDatabase(db);
      }
    }

    // Hapus dari sesi aktif
    if (key && activeKeys[key]) {
      delete activeKeys[key];
    }

    // Hapus session RAT dari memory + disk
    if (key) {
      deleteRatSession(key);
    }

    if (targetUsername) {
      const keyList = loadKeyList().filter(k => k.username !== targetUsername && k.sessionKey !== key);
      saveKeyList(keyList);

      saveUserLog(
        targetUsername,
        "logout",
        "Logout Berhasil",
        "Device unlinked and session closed"
      );
      logger.info('AUTH', `User '${targetUsername}' logged out. Device binding released.`);
    }

    return res.json({ valid: true, message: "Logout berhasil. Device ID telah dilepaskan." });
  },

  // GET or POST /changepass
  changePass: (req, res) => {
    const username = req.body?.username || req.query?.username;
    const oldPass = req.body?.oldPass || req.query?.oldPass;
    const newPass = req.body?.newPass || req.query?.newPass;

    if (!username || !oldPass || !newPass) {
      return res.json({ success: false, message: "Incomplete data" });
    }

    const db = loadDatabase();
    const idx = db.findIndex(u => u.username === username && u.password === oldPass);
    if (idx === -1) {
      logger.warn('AUTH', `Password change failed for '${username}': Invalid credentials`);
      return res.json({ success: false, message: "Invalid credentials" });
    }

    db[idx].password = newPass;
    saveDatabase(db);

    saveUserLog(username, "auth", "Ubah Password", "Password berhasil diperbarui.");
    logger.info('AUTH', `Password updated successfully for user '${username}'`);

    return res.json({ success: true, message: "Password updated successfully" });
  }
};

module.exports = authController;
const { loadKeyList, activeKeys: dbActiveKeys } = require('../services/database.service');
const logger = require('../utils/logger');

// Pakai activeKeys langsung dari database.service (satu sumber kebenaran)
const activeKeys = dbActiveKeys;

function authMiddleware(req, res, next) {
  const key = (req.query && req.query.key) || (req.body && req.body.key) || null;

  if (!key) {
    return res.status(401).json({ error: "API key is required" });
  }

  // Cek di activeKeys (in-memory, sudah diisi database.service saat initKeyList)
  if (!activeKeys[key]) {
    // Fallback: coba baca ulang dari file
    const keyList = loadKeyList();
    const keyInfo = keyList.find(k => k.sessionKey === key);

    if (!keyInfo) {
      return res.status(401).json({ error: "Invalid API key" });
    }

    // Tambah ke memory cache
    activeKeys[key] = {
      username: keyInfo.username,
      role: keyInfo.role || 'member',
      sessionKey: key,
    };
  }

  // Tambah user info ke request
  req.user = {
    username: activeKeys[key].username,
    key: key
  };

  next();
}

function generateKey() {
  const crypto = require('crypto');
  const key = crypto.randomBytes(8).toString("hex");
  logger.info(`[🔑 GEN] Key baru dibuat: ${key}`);
  return key;
}

function recordKey({ username, key, role, ip, androidId }) {
  const { saveKeyList } = require('../services/database.service');
  const list = loadKeyList();
  const stamp = new Date().toISOString();
  const idx = list.findIndex(e => e.username === username);

  if (idx !== -1) {
    list[idx] = { username, lastLogin: stamp, sessionKey: key, role, ipAddress: ip, androidId };
  } else {
    list.push({ username, lastLogin: stamp, sessionKey: key, role, ipAddress: ip, androidId });
  }

  saveKeyList(list);
}

module.exports = authMiddleware;
module.exports.generateKey = generateKey;
module.exports.recordKey = recordKey;
module.exports.activeKeys = activeKeys;

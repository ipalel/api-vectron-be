const { sessions, saveRatSession } = require('../services/rat.service');
const { activeKeys, getUserByKey, loadDatabase } = require('../services/database.service');
const logger = require('../utils/logger');

// Throttle log agar tidak spam (polling tiap 10 detik)
const lastWarnAt = new Map();

function maskToken(token) {
  if (!token) return '(empty)';
  const s = String(token);
  return s.length <= 8 ? s : `${s.slice(0, 8)}...`;
}

function warnOnce(token, path) {
  const now = Date.now();
  const key = String(token);
  if (now - (lastWarnAt.get(key) || 0) < 60000) return;
  if (lastWarnAt.size > 500) lastWarnAt.clear();
  lastWarnAt.set(key, now);
  logger.warn('AUTH', `Token '${maskToken(token)}' rejected on ${path} (tidak ada di RAT session maupun key list)`);
}

function findUid(username) {
  try {
    const db = loadDatabase();
    const user = db.find(u => u.username === username);
    return user?.uid || null;
  } catch (e) {
    return null;
  }
}

/**
 * Middleware auth untuk endpoint RAT / builder.
 * Membaca token dari header `x-auth-token` atau query param `token`.
 *
 * Urutan validasi:
 *  1. RAT session in-memory (rat.service)
 *  2. Fallback key list persisten (database/sessions.json) — supaya tetap
 *     valid setelah restart / beda replica, sama seperti authMiddleware.
 */
function requireRatAuth(req, res, next) {
  const token = req.headers['x-auth-token'] || req.query.token;

  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // 1) Session RAT in-memory
  const ratSession = sessions[token];
  if (ratSession) {
    req.username = ratSession.username;
    req.uid = ratSession.uid;
    return next();
  }

  // 2) Fallback: key list yang tersimpan di disk
  const cached = activeKeys[token];
  let username = cached && cached.username ? cached.username : null;
  if (!username) username = getUserByKey(token);

  if (username) {
    const uid = findUid(username);
    req.username = username;
    req.uid = uid;

    // Rehidrasi session RAT agar socket.io & request berikutnya ikut pulih
    if (uid) {
      try {
        saveRatSession(token, { username, uid });
      } catch (e) {
        logger.error('AUTH', `Gagal rehidrasi session RAT: ${e.message}`);
      }
    }
    return next();
  }

  warnOnce(token, (req.originalUrl || req.path || '').split('?')[0]);
  return res.status(401).json({ error: 'Unauthorized' });
}

module.exports = requireRatAuth;

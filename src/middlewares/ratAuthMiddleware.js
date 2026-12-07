const { sessions } = require('../services/rat.service');
const logger = require('../utils/logger');

/**
 * Middleware auth untuk endpoint RAT.
 * Membaca token dari header `x-auth-token` atau query param `token`.
 * Set req.username dan req.uid jika valid.
 */
function requireRatAuth(req, res, next) {
  const token = req.headers['x-auth-token'] || req.query.token;
  if (!token || !sessions[token]) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.username = sessions[token].username;
  req.uid = sessions[token].uid;
  next();
}

module.exports = requireRatAuth;

const { LOG_FILE } = require('../config/constants');
const { appendLogAsync } = require('../utils/fileManager');
const logger = require('../utils/logger');

function requestLogger(req, res, next) {
  // Abaikan logging endpoint polling chat agar console tidak spam
  if (req.originalUrl.startsWith('/chatMessages')) {
    return next();
  }

  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  const start = Date.now();

  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.http(req.method, req.originalUrl, res.statusCode, ip, duration);
  });

  const timestamp = logger.getTimestamp();
  const fileLog = `[${timestamp}] ${req.method} ${req.originalUrl} - IP: ${ip}\n`;
  appendLogAsync(LOG_FILE, fileLog);

  next();
}

module.exports = requestLogger;

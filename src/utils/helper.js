const crypto = require('crypto');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function generateKey() {
  return "KEY-" + crypto.randomBytes(4).toString("hex").toUpperCase();
}

function isExpired(user) {
  if (!user || !user.expiredDate) return true;
  const today = new Date().toISOString().split("T")[0];
  return today > user.expiredDate;
}

module.exports = {
  sleep,
  generateKey,
  isExpired
};

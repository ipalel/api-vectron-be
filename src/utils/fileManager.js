const fs = require('fs');
const fsPromises = require('fs').promises;
const path = require('path');
const logger = require('./logger');

function ensureDirectoryExists(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function readJsonSafe(filePath, defaultValue = []) {
  try {
    if (!fs.existsSync(filePath)) {
      ensureDirectoryExists(path.dirname(filePath));
      fs.writeFileSync(filePath, JSON.stringify(defaultValue, null, 2));
      return defaultValue;
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    logger.error('FILE', `Failed to read file '${filePath}': ${e.message}`);
    return defaultValue;
  }
}

function writeJsonSafe(filePath, data) {
  try {
    ensureDirectoryExists(path.dirname(filePath));
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    return true;
  } catch (e) {
    logger.error('FILE', `Failed to write file '${filePath}': ${e.message}`);
    return false;
  }
}

async function appendLogAsync(filePath, data) {
  try {
    ensureDirectoryExists(path.dirname(filePath));
    await fsPromises.appendFile(filePath, data);
  } catch (err) {
    logger.error('FILE', `Failed to append log file '${filePath}': ${err.message}`);
  }
}

module.exports = {
  ensureDirectoryExists,
  readJsonSafe,
  writeJsonSafe,
  appendLogAsync
};

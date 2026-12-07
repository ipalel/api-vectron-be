const fs = require('fs');
const path = require('path');
const {
  USERS_FILE,
  SESSIONS_FILE,
  USER_LOGS_DIR,
  SESSION_PATH
} = require('../config/constants');
const { readJsonSafe, writeJsonSafe, ensureDirectoryExists } = require('../utils/fileManager');
const logger = require('../utils/logger');

// VPS list file path
const VPS_FILE = path.join(path.resolve(__dirname, '../../'), 'database', 'vps.json');

let activeKeys = {};

// Inisialisasi awal key list
function initKeyList() {
  const list = readJsonSafe(SESSIONS_FILE, []);
  list.forEach(k => {
    if (k.sessionKey) {
      activeKeys[k.sessionKey] = k;
    }
  });
}
initKeyList();

// Watch file sessions.json untuk auto reload
if (fs.existsSync(SESSIONS_FILE)) {
  fs.watchFile(SESSIONS_FILE, () => {
    logger.info('DATABASE', 'sessions.json modified on disk, reloading session cache');
    initKeyList();
  });
}

function loadDatabase() {
  return readJsonSafe(USERS_FILE, []);
}

function saveDatabase(data) {
  return writeJsonSafe(USERS_FILE, data);
}

function loadKeyList() {
  return readJsonSafe(SESSIONS_FILE, []);
}

function saveKeyList(list) {
  // Update in-place agar semua module yang sudah pegang reference tetap sync
  Object.keys(activeKeys).forEach(k => delete activeKeys[k]);
  list.forEach(k => {
    if (k.sessionKey) {
      activeKeys[k.sessionKey] = k;
    }
  });
  return writeJsonSafe(SESSIONS_FILE, list);
}

function recordKey({ username, key, role, ip, androidId }) {
  const list = loadKeyList();
  const existing = list.find(k => k.sessionKey === key);

  if (!existing) {
    list.push({
      sessionKey: key,
      username,
      role,
      ip,
      androidId,
      loginAt: new Date().toISOString()
    });
    saveKeyList(list);
  }
}

function getUserByKey(key) {
  const list = loadKeyList();
  const found = list.find(k => k.sessionKey === key);
  return found ? found.username : null;
}

function saveUserLog(username, type, title, description) {
  try {
    ensureDirectoryExists(USER_LOGS_DIR);
    const userLogPath = path.join(USER_LOGS_DIR, `${username}.json`);

    let logs = [];
    if (fs.existsSync(userLogPath)) {
      logs = readJsonSafe(userLogPath, []);
    }

    logs.push({
      type: type,
      title: title,
      description: description,
      timestamp: Date.now()
    });

    writeJsonSafe(userLogPath, logs);
    logger.info('DATABASE', `Activity recorded for user '${username}' (Action: ${type})`);
  } catch (err) {
    logger.error('DATABASE', `Failed to save activity log for '${username}': ${err.message}`);
  }
}

function getUserLogs(username) {
  ensureDirectoryExists(USER_LOGS_DIR);
  const userLogPath = path.join(USER_LOGS_DIR, `${username}.json`);
  if (!fs.existsSync(userLogPath)) return [];
  return readJsonSafe(userLogPath, []);
}

// ── VPS Functions ─────────────────────────────────────────────────────────────
function loadVpsList() {
  return readJsonSafe(VPS_FILE, []);
}

function saveVpsList(list) {
  return writeJsonSafe(VPS_FILE, list);
}
// ─────────────────────────────────────────────────────────────────────────────

function getActiveCredsInFolder(subfolderName) {
  try {
    const targetDir = path.join(SESSION_PATH, subfolderName);
    if (!fs.existsSync(targetDir)) return [];

    const files = fs.readdirSync(targetDir);
    const creds = [];

    for (const f of files) {
      const full = path.join(targetDir, f);
      const isDir = fs.lstatSync(full).isDirectory();
      if (isDir) {
        const credPath = path.join(full, 'creds.json');
        if (fs.existsSync(credPath)) {
          creds.push({
            id: f,
            owner: subfolderName,
            sessionName: `${subfolderName}/${f}`
          });
        }
      }
    }
    return creds;
  } catch (err) {
    logger.error('DATABASE', `Error scanning directory for '${subfolderName}': ${err.message}`);
    return [];
  }
}

function getAllActiveCreds() {
  try {
    const baseDir = SESSION_PATH;
    if (!fs.existsSync(baseDir)) return [];

    const subfolders = fs.readdirSync(baseDir).filter(f =>
      fs.lstatSync(path.join(baseDir, f)).isDirectory()
    );

    const allCreds = [];
    for (const userFolder of subfolders) {
      const userDir = path.join(baseDir, userFolder);
      const items = fs.readdirSync(userDir);

      for (const item of items) {
        const full = path.join(userDir, item);
        if (fs.lstatSync(full).isDirectory()) {
          const credPath = path.join(full, 'creds.json');
          if (fs.existsSync(credPath)) {
            allCreds.push({
              id: item,
              owner: userFolder,
              sessionName: `${userFolder}/${item}`
            });
          }
        }
      }
    }
    return allCreds;
  } catch (err) {
    logger.error('DATABASE', `Error scanning all directories: ${err.message}`);
    return [];
  }
}

module.exports = {
  activeKeys,
  loadDatabase,
  saveDatabase,
  loadKeyList,
  saveKeyList,
  recordKey,
  getUserByKey,
  saveUserLog,
  getUserLogs,
  loadVpsList,
  saveVpsList,
  getActiveCredsInFolder,
  getAllActiveCreds
};

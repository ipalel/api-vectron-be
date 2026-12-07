const fs = require('fs');
const { BOT_CONFIG_FILE } = require('./constants');
const logger = require('../utils/logger');

function loadTelegramConfig() {
  try {
    if (!fs.existsSync(BOT_CONFIG_FILE)) {
      const emptyConfig = { botToken: "", ownerIds: [], groupIds: [] };
      fs.writeFileSync(BOT_CONFIG_FILE, JSON.stringify(emptyConfig, null, 2));
      return emptyConfig;
    }
    const raw = JSON.parse(fs.readFileSync(BOT_CONFIG_FILE, 'utf8'));
    const botToken = raw.botToken || raw.token || "";
    const ownerIds = (raw.ownerIds || raw.ownerList || []).map(Number);
    const groupIds = (raw.groupIds || raw.groupList || []).map(Number);   
    return {
      botToken,
      ownerIds, 
      groupIds
    };
  } catch (e) {
    logger.error('BOT', `Error loading bot config: ${e.message}`);
    return { botToken: "", ownerIds: [] };
  }
}

function saveTelegramConfig(config) {
  try {
    const toSave = {
      botToken: config.botToken || "",
      ownerIds: (config.ownerIds || config.ownerList || []).map(Number), 
      groupIds: (config.groupIds || config.groupList || []).map(Number)
    };
    fs.writeFileSync(BOT_CONFIG_FILE, JSON.stringify(toSave, null, 2));
  } catch (e) {
    logger.error('BOT', `Error saving bot config: ${e.message}`);
  }
}

function isBotOwner(userId) {
  const config = loadTelegramConfig();
  const numId = Number(userId);
  return config.ownerIds.some(id => Number(id) === numId);
}

module.exports = {
  loadTelegramConfig,
  saveTelegramConfig,
  isBotOwner
};

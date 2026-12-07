const TelegramBot = require('node-telegram-bot-api');
const { loadTelegramConfig } = require('../config/bot.config');
const { registerBotCommands } = require('./bot.commands');
const { registerBotCallbacks } = require('./bot.callbacks');
const logger = require('../utils/logger');

let botInstance = null;

function initTelegramBot() {
  if (botInstance) return botInstance;

  try {
    const { botToken } = loadTelegramConfig();
    if (!botToken || botToken.trim() === '') {
      logger.warn('TELEGRAM', 'Bot token not found in bot_config.json, skipping bot start');
      return null;
    }

    botInstance = new TelegramBot(botToken, { polling: true });
    registerBotCommands(botInstance);
    registerBotCallbacks(botInstance);

    logger.info('TELEGRAM', 'Bot initialized and listening for events');
    return botInstance;
  } catch (err) {
    logger.error('TELEGRAM', `Initialization error: ${err.message}`);
    return null;
  }
}

function getBotInstance() {
  return botInstance;
}

async function notifyOwnersOnUserCreation({ newUser, creator, clientIp, day }) {
  if (!botInstance) return;

  try {
    const { ownerIds } = loadTelegramConfig();
    if (!ownerIds || ownerIds.length === 0) return;

    const timeStr = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });

    const messageText =
      `🔔 *NOTIFIKASI: AKUN BARU DIBUAT VIA APK*\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `📋 *Rincian Akun Baru:*\n` +
      `• 👤 *Username*    : \`${newUser.username}\`\n` +
      `• 🔐 *Password*    : \`${newUser.password}\`\n` +
      `• 👑 *Role*        : \`${(newUser.role || 'member').toUpperCase()}\`\n` +
      `• ⏳ *Masa Aktif*  : \`${newUser.expiredDate}\` (${day || '30'} Hari)\n\n` +
      
      `🛠️ *Dibuat Oleh:*\n` +
      `• 👤 *Creator*     : \`${creator.username}\` (Role: \`${(creator.role || 'member').toUpperCase()}\`)\n` +
      `• 🌐 *IP Address*  : \`${clientIp || '127.0.0.1'}\`\n` +
      `• ⏰ *Waktu*       : \`${timeStr} WIB\`\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
     `Silakan gunakan tombol di bawah untuk mengelola langsung akun ini:`;

    const options = {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [
            { text: `🗑️ Hapus Akun (${newUser.username})`, callback_data: `quick_del_user:${newUser.username}` },
            { text: `⛔ Hapus Creator (${creator.username})`, callback_data: `quick_del_user:${creator.username}` }
          ],
          [
            { text: `⏳ Perpanjang (${newUser.username})`, callback_data: `quick_extend_user:${newUser.username}` },
            { text: `📋 List Semua Akun`, callback_data: `menu_list_user` }
          ]
        ]
      }
    };

    // Kirim ke PV owner
    for (const ownerId of ownerIds) {
      try {
        await botInstance.sendMessage(ownerId, messageText, options);
      } catch (err) {
        logger.error('TELEGRAM', `Failed to send notification to owner ${ownerId}: ${err.message}`);
      }
    }
  } catch (err) {
    logger.error('TELEGRAM', `Error in notifyOwnersOnUserCreation: ${err.message}`);
  }
}

async function notifyOwnersOnUserDeleted({ deleteUser, creator, clientIp, day }) {
  if (!botInstance) return;

  try {
    const { ownerIds } = loadTelegramConfig();
    if (!ownerIds || ownerIds.length === 0) return;

    const timeStr = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });

    const messageText =
      `🗑️ *NOTIFIKASI: HAPUS AKUN VIA APK*\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `📋 *Rincian Akun Baru:*\n` +
      `• 👤 *Username*    : \`${deleteUser.username}\`\n` +
      `• 👑 *Role*        : \`${(deleteUser.role || 'member').toUpperCase()}\`\n` +
      `• ⏳ *Masa Aktif*  : \`${deleteUser.expiredDate}\` (${day || '30'} Hari)\n\n` +
      
      `🛠️ *Dihapus Oleh:*\n` +
      `• 👤 *Creator*     : \`${creator.username}\` (Role: \`${(creator.role || 'member').toUpperCase()}\`)\n` +
      `• 🌐 *IP Address*  : \`${clientIp || '127.0.0.1'}\`\n` +
      `• ⏰ *Waktu*       : \`${timeStr} WIB\`\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `Silakan gunakan tombol di bawah untuk mengelola langsung akun ini:`;

    const options = {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [
            { text: `⛔ Hapus Creator (${creator.username})`, callback_data: `quick_del_user:${creator.username}` },
            { text: `📋 List Semua Akun`, callback_data: `menu_list_user` }
          ]
        ]
      }
    };

    // Kirim ke PV owner
    for (const ownerId of ownerIds) {
      try {
        await botInstance.sendMessage(ownerId, messageText, options);
      } catch (err) {
        logger.error('TELEGRAM', `Failed to send notification to owner ${ownerId}: ${err.message}`);
      }
    }
  } catch (err) {
    logger.error('TELEGRAM', `Error in notifyOwnersOnUserCreation: ${err.message}`);
  }
}

async function notifyGroupsOnUserCreation({ newUser, creator, clientIp, day }) {
  if (!botInstance) return;

  try {
    const { groupIds } = loadTelegramConfig();
    if (!groupIds || groupIds.length === 0) return;

    const timeStr = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });

    const messageText =
      `🔔 *NOTIFIKASI: AKUN BARU DIBUAT VIA APK*\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `📋 *Rincian Akun Baru:*\n` +
      `• 👤 *Username*    : \`${newUser.username}\`\n` +
      /*`• 🔐 *Password*    : \`${newUser.password}\`\n` +*/
      `• 👑 *Role*        : \`${(newUser.role || 'member').toUpperCase()}\`\n` +
      `• ⏳ *Masa Aktif*  : \`${newUser.expiredDate}\`\n\n` +
      
      `🛠️ *Dibuat Oleh:*\n` +
      `• 👤 *Creator*     : \`${creator.username}\` (Role: \`${(creator.role || 'member').toUpperCase()}\`)\n` +
      /*`• 🌐 *IP Address*  : \`${clientIp || '127.0.0.1'}\`\n` +*/
      `• ⏰ *Waktu*       : \`${timeStr} WIB\`\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n`
     /* `Silakan gunakan tombol di bawah untuk mengelola langsung akun ini:`*/;
  
  // Kirim ke Grup Telegram
    if (groupIds && groupIds.length > 0) {
      for (const groupId of groupIds) {
        try {
          await botInstance.sendMessage(groupId, messageText, { parse_mode: 'Markdown' });
        } catch (err) {
          logger.error('TELEGRAM', `Failed to send to group ${groupId}: ${err.message}`);
        }
      }
    }
  } catch (err) {
    logger.error('TELEGRAM', `Error in notifyOwnersOnUserDeleted: ${err.message}`);
  }
}

async function notifyGroupsOnUserDeleted({ deleteUser, creator, clientIp, day }) {
  if (!botInstance) return;

  try {
    const { groupIds } = loadTelegramConfig();
    if (!groupIds || groupIds.length === 0) return;

    const timeStr = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });

    const messageText =
      `🗑️ *NOTIFIKASI: HAPUS AKUN VIA APK*\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `📋 *Rincian Akun Baru:*\n` +
      `• 👤 *Username*    : \`${deleteUser.username}\`\n` +
      `• 👑 *Role*        : \`${(deleteUser.role || 'member').toUpperCase()}\`\n` +
      `• ⏳ *Masa Aktif*  : \`${deleteUser.expiredDate}\`\n\n` +
      
      `🛠️ *Dihapus Oleh:*\n` +
      `• 👤 *Creator*     : \`${creator.username}\` (Role: \`${(creator.role || 'member').toUpperCase()}\`)\n` +
      /*`• 🌐 *IP Address*  : \`${clientIp || '127.0.0.1'}\`\n` +*/
      `• ⏰ *Waktu*       : \`${timeStr} WIB\`\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` 
      /*`Silakan gunakan tombol di bawah untuk mengelola langsung akun ini:`*/;
    
    // Kirim ke Grup Telegram
    if (groupIds && groupIds.length > 0) {
      for (const groupId of groupIds) {
        try {
          await botInstance.sendMessage(groupId, messageText, { parse_mode: 'Markdown' });
        } catch (err) {
          logger.error('TELEGRAM', `Failed to send to group ${groupId}: ${err.message}`);
        }
      }
    }
  } catch (err) {
    logger.error('TELEGRAM', `Error in notifyOwnersOnUserDeleted: ${err.message}`);
  }
}

module.exports = {
  initTelegramBot,
  getBotInstance,
  notifyOwnersOnUserCreation,
  notifyOwnersOnUserDeleted, 
  notifyGroupsOnUserCreation, 
  notifyGroupsOnUserDeleted
};
const {
  loadDatabase,
  saveDatabase,
  activeKeys,
  saveUserLog
} = require('../services/database.service');
const { appendLogAsync } = require('../utils/fileManager');
const { LOG_FILE } = require('../config/constants');
const { notifyOwnersOnUserCreation } = require('../bot/bot.service');
const { notifyOwnersOnUserDeleted } = require('../bot/bot.service');
const { notifyGroupsOnUserCreation } = require('../bot/bot.service');
const { notifyGroupsOnUserDeleted } = require('../bot/bot.service');
const logger = require('../utils/logger');

function getRemainingDays(user) {
  if (!user || !user.expiredDate) return 0;
  if (user.expiredDate.startsWith('9999') || user.expiredDate.startsWith('99999')) return 999999;
  const exp = new Date(user.expiredDate);
  const now = new Date();
  const diffTime = exp.getTime() - now.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return diffDays > 0 ? diffDays : 0;
}

const userController = {
  // GET /listUsers
  listUsers: (req, res) => {
    const { key } = req.query;

    const keyInfo = activeKeys[key];
    if (!keyInfo) {
      return res.json({ valid: false, error: true, message: "Invalid key." });
    }

    const db = loadDatabase();
    const requester = db.find(u => u.username === keyInfo.username);

    if (!requester || !["owner", "moderator", "partner", "admin", "reseller"].includes(requester.role)) {
      logger.warn('USER', `Unauthorized user list access attempt by '${keyInfo.username}' (Role: ${requester?.role})`);
      return res.json({ valid: true, authorized: false, message: "Access denied." });
    }

    let users = db;

    if (requester.role === "reseller") {
      users = db.filter(u => u.role === "member");
    } else if (requester.role === "admin") {
      users = db.filter(u => ["member", "reseller"].includes(u.role));
    } else if (requester.role === "partner") {
      users = db.filter(u => ["member", "reseller", "admin"].includes(u.role));
    } else if (requester.role === "moderator") {
      users = db.filter(u => ["member", "reseller", "admin", "partner"].includes(u.role));
    }

    const sanitizedUsers = users.map(u => ({
      username: u.username,
      expiredDate: u.expiredDate,
      role: u.role || "member",
      parent: u.parent || "SYSTEM"
    }));

    logger.info('USER', `User list retrieved by '${requester.username}' (${sanitizedUsers.length} records)`);
    return res.json({ valid: true, authorized: true, users: sanitizedUsers });
  },

  // GET or POST /userAdd
  userAdd: (req, res) => {
    const key = req.query?.key || req.body?.key;
    const username = req.query?.username || req.body?.username || req.query?.newUser || req.body?.newUser;
    const password = req.query?.password || req.body?.password || req.query?.pass || req.body?.pass;
    const role = req.query?.role || req.body?.role;
    const day = req.query?.day || req.body?.day;

    const keyInfo = activeKeys[key];
    if (!keyInfo) return res.json({ valid: false, message: "Invalid key." });

    const db = loadDatabase();
    const creator = db.find(u => u.username === keyInfo.username);

    const hierarchy = {
      owner: ['admin', 'moderator', 'partner', 'vip', 'reseller', 'member'],
      moderator: ['partner', 'admin', 'reseller', 'member'],
      partner: ['admin', 'reseller', 'member'],
      admin: ['reseller', 'member'],
      reseller: ['member']
    };

    const creatorRole = creator?.role || "member";
    const targetRole = role || "member";

    if (!creator || !hierarchy[creatorRole]) {
      logger.warn('USER', `User creation rejected: '${creator?.username}' not authorized`);
      return res.json({ valid: true, authorized: false, message: "Not authorized." });
    }

    if (!hierarchy[creatorRole].includes(targetRole)) {
      logger.warn('USER', `User creation rejected: Role '${creatorRole}' cannot create '${targetRole}'`);
      return res.json({ valid: true, authorized: false, message: `Role ${creatorRole} cannot create ${targetRole}.` });
    }

    // Aturan Durasi Khusus Reseller
    if (creatorRole === "reseller") {
      const remainingDays = getRemainingDays(creator);
      if (remainingDays <= 31 && parseInt(day || '30') > 30) {
        logger.warn('USER', `Reseller 1 bulan '${creator.username}' attempted to create user > 30 days`);
        return res.json({
          valid: true,
          created: false,
          message: "Reseller 1 bulan hanya bisa membuat akun berdurasi 30 hari."
        });
      }
    }

    if (db.find(u => u.username === username)) {
      logger.warn('USER', `User creation failed: Username '${username}' already exists`);
      return res.json({ valid: true, created: false, message: "Username already exists." });
    }

    const expired = new Date();
    const durationDays = parseInt(day || '30');
    if (durationDays >= 9999) {
      expired.setFullYear(expired.getFullYear() + 100);
    } else {
      expired.setDate(expired.getDate() + durationDays);
    }

    const newUser = {
      username,
      password,
      role: targetRole,
      expiredDate: durationDays >= 9999 ? "99999-09-99" : expired.toISOString().split("T")[0],
      parent: creator.username
    };

    db.push(newUser);
    saveDatabase(db);

    const logLine = `${creator.username} Created ${username} Role ${targetRole} Days ${day}\n`;
    appendLogAsync(LOG_FILE, logLine);

    saveUserLog(
      creator.username,
      "create",
      `Buat Akun ${targetRole.toUpperCase()}`,
      `User: ${username} | Durasi: ${day} Hari`
    );

    const clientIp = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || '127.0.0.1';

    // Kirim notifikasi interaktif ke Telegram PV Owner
    notifyOwnersOnUserCreation({
      newUser,
      creator,
      clientIp,
      day: durationDays >= 9999 ? "Permanen" : day
    }).catch(err => logger.error('TELEGRAM', `Notification error: ${err.message}`));

    // Kirim notifikasi interaktif ke Telegram Group
    notifyGroupsOnUserCreation({
      newUser,
      creator,
      clientIp,
      day: durationDays >= 9999 ? "Permanen" : day
    }).catch(err => logger.error('TELEGRAM GROUP', `Notification error: ${err.message}`));

    logger.info('USER', `Account created: '${username}' (Role: ${targetRole}, Expiry: ${newUser.expiredDate}) by '${creator.username}'`);

    return res.json({ valid: true, authorized: true, created: true, user: newUser });
  },

  // GET or POST /editUser
  editUser: (req, res) => {
    const key = req.query?.key || req.body?.key;
    const username = req.query?.username || req.body?.username;
    const addDays = req.query?.addDays || req.body?.addDays;

    const keyInfo = activeKeys[key];
    if (!keyInfo) return res.json({ valid: false, message: "Invalid key." });

    const db = loadDatabase();
    const editor = db.find(u => u.username === keyInfo.username);

    if (!editor || !["owner", "moderator", "partner", "admin", "reseller"].includes(editor.role)) {
      logger.warn('USER', `User edit rejected: '${editor?.username}' access denied`);
      return res.json({ valid: true, authorized: false, message: "Access denied." });
    }

    // Aturan Khusus Reseller: Reseller 1 bulan tidak bisa menambah durasi
    if (editor.role === "reseller") {
      const remainingDays = getRemainingDays(editor);
      if (remainingDays <= 31) {
        logger.warn('USER', `Reseller 1 bulan '${editor.username}' attempted to add duration (Forbidden)`);
        return res.json({
          valid: true,
          edited: false,
          message: "Reseller 1 bulan tidak memiliki izin menambah durasi akun."
        });
      }
    }

    const targetUser = db.find(u => u.username === username);
    if (!targetUser) {
      return res.json({ valid: true, edited: false, message: "User not found." });
    }

    // Hirarki Edit:
    // Owner bisa edit vip, reseller, member (tidak bisa edit sesama owner)
    // Reseller hanya bisa edit member
    if (editor.role === "owner" && targetUser.role === "owner") {
      logger.warn('USER', `Hierarchy violation: Owner cannot edit another Owner account`);
      return res.json({ valid: true, edited: false, message: "Cannot edit another Owner account." });
    }

    if (editor.role === "reseller" && targetUser.role !== "member") {
      logger.warn('USER', `Hierarchy violation: Reseller cannot edit role '${targetUser.role}'`);
      return res.json({ valid: true, edited: false, message: "Reseller can only edit member accounts." });
    }

    const daysToAdd = parseInt(addDays || '30');
    if (daysToAdd >= 9999) {
      targetUser.expiredDate = "9999-12-31";
    } else {
      let baseDate = new Date();
      if (targetUser.expiredDate && !targetUser.expiredDate.startsWith('9999')) {
        const currentExp = new Date(targetUser.expiredDate);
        if (currentExp > baseDate) {
          baseDate = currentExp;
        }
      }
      baseDate.setDate(baseDate.getDate() + daysToAdd);
      targetUser.expiredDate = baseDate.toISOString().split("T")[0];
    }

    saveDatabase(db);
    const logLine = `${editor.username} Edited ${targetUser.username} Add Days ${addDays}\n`;
    appendLogAsync(LOG_FILE, logLine);

    saveUserLog(
      editor.username,
      "edit",
      "Perpanjang Masa Aktif",
      `User: ${targetUser.username} | Tambah: ${addDays} Hari | Exp: ${targetUser.expiredDate}`
    );

    logger.info('USER', `User '${targetUser.username}' extended +${addDays} days (New Exp: ${targetUser.expiredDate}) by '${editor.username}'`);

    return res.json({ valid: true, authorized: true, edited: true, user: targetUser });
  },

  // GET or POST /deleteUser
  deleteUser: (req, res) => {
    const key = req.query?.key || req.body?.key;
    const username = req.query?.username || req.body?.username;

    const keyInfo = activeKeys[key];
    if (!keyInfo) {
      return res.json({ valid: false, error: true, message: "Invalid key." });
    }

    const db = loadDatabase();
    const deleter = db.find(u => u.username === keyInfo.username);
    const targetUser = db.find(u => u.username === username);

    if (!deleter || !targetUser) {
      return res.json({ valid: true, deleted: false, message: "User not found." });
    }

    // Hirarki Hapus:
    // Owner bisa hapus vip, reseller, member (tidak bisa hapus sesama owner)
    // Reseller hanya bisa hapus member
    if (deleter.role === "owner" && targetUser.role === "owner") {
      logger.warn('USER', `Hierarchy violation: Owner cannot delete another Owner account`);
      return res.json({ valid: true, authorized: false, message: "Cannot delete another Owner account." });
    }

    if (deleter.role === "reseller" && targetUser.role !== "member") {
      logger.warn('USER', `Hierarchy violation: Reseller cannot delete role '${targetUser.role}'`);
      return res.json({ valid: true, authorized: false, message: "Reseller can only delete member accounts." });
    }

    if (!["owner", "moderator", "partner", "admin", "reseller"].includes(deleter.role)) {
      return res.json({ valid: true, authorized: false, message: "Access denied." });
    }

    const index = db.findIndex(u => u.username === username);
    if (index !== -1) {
      const deletedUser = db[index];
      db.splice(index, 1);
      saveDatabase(db);

      const logLine = `${deleter.username} Deleted ${username}\n`;
      appendLogAsync(LOG_FILE, logLine);

      saveUserLog(
        deleter.username,
        "delete",
        "Hapus User",
        `User: ${username} | Role: ${deletedUser.role}`
      );

      logger.info('USER', `User '${username}' (Role: ${deletedUser.role}) deleted by '${deleter.username}'`);

      const clientIp = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || '127.0.0.1';

      // Kirim notifikasi interaktif ke Telegram PV Owner
      notifyOwnersOnUserDeleted({
        deleteUser: deletedUser,
        creator: deleter,
        clientIp,
        day: 0,
      }).catch(err => logger.error('TELEGRAM', `Notification error: ${err.message}`));

      // Kirim notifikasi interaktif ke Telegram Group
      notifyGroupsOnUserDeleted({
        deleteUser: deletedUser,
        creator: deleter,
        clientIp,
        day: 0,
      }).catch(err => logger.error('TELEGRAM GROUP', `Notification error: ${err.message}`));

      return res.json({ valid: true, deleted: true, user: deletedUser });
    }

    return res.json({ valid: true, deleted: false, message: "Failed to delete user." });
  }
};

module.exports = userController;
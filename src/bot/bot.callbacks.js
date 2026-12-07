const { loadDatabase, saveDatabase, saveUserLog } = require('../services/database.service');
const { isBotOwner, loadTelegramConfig } = require('../config/bot.config');
const { SESSION_PATH } = require('../config/constants');
const fs = require('fs');
const path = require('path');

// State conversation in-memory untuk alur multi-step per user Telegram
const conversationState = {};

function resetState(chatId) {
  if (conversationState[chatId]) {
    delete conversationState[chatId];
    return true;
  }
  return false;
}

function calculateExpiry(days) {
  if (days === 'perm' || days === 'permanent') {
    return '99999-09-99';
  }
  const date = new Date();
  date.setDate(date.getDate() + parseInt(days, 10));
  return date.toISOString().split('T')[0];
}

function registerBotCallbacks(bot) {
  // Listener Pesan Teks untuk Interaksi Input Bertahap
  bot.on('message', async (msg) => {
    // Abaikan jika pesan berupa command (diawali /)
    if (!msg.text || msg.text.startsWith('/')) return;

    const id = msg.from.id;
    if (!isBotOwner(id)) return;

    const state = conversationState[id];
    if (!state) return;

    const text = msg.text.trim();

    // 1. FLOW BUAT AKUN: Step Input Username
    if (state.action === 'CREATE_ACCOUNT' && state.step === 'AWAIT_USERNAME') {
      const db = loadDatabase();
      const isExist = db.some(u => u.username.toLowerCase() === text.toLowerCase());

      if (isExist) {
        return bot.sendMessage(
          id,
          `❌ *Username '${text}' sudah terdaftar!*\n\n` +
          `Silakan masukkan username lain yang belum dipakai, atau ketik /cancel untuk membatalkan:`,
          { parse_mode: "Markdown" }
        );
      }

      // Username tersedia! Lanjut minta password
      state.data.username = text;
      state.step = 'AWAIT_PASSWORD';

      return bot.sendMessage(
        id,
        `✅ *Username Tersedia:*\n\`${text}\`\n\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `📝 *BUAT AKUN BARU (LANGKAH 2/4)*\n` +
        `Silakan masukkan *Password* untuk akun ini:\n\n` +
        `_(Ketik /cancel untuk membatalkan)_`,
        { parse_mode: "Markdown" }
      );
    }

    // 2. FLOW BUAT AKUN: Step Input Password
    if (state.action === 'CREATE_ACCOUNT' && state.step === 'AWAIT_PASSWORD') {
      if (text.length < 1) {
        return bot.sendMessage(id, "⚠️ Password tidak boleh kosong. Masukkan password:");
      }

      state.data.password = text;
      state.step = 'AWAIT_ROLE';

      const roleOptions = {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "👤 Member", callback_data: "set_role:member" },
              { text: "⭐ VIP", callback_data: "set_role:vip" }
            ],
            [
              { text: "💼 Reseller", callback_data: "set_role:reseller" },
              { text: "⛓️ Admin", callback_data: "set_role:admin" },
            ], 
            [
              { text: "🔨 Patrtner", callback_data: "set_role:partner" },
              { text: "🛠 Moderator", callback_data: "set_role:moderator" },
              ], 
              [
              { text: "👑 Owner", callback_data: "set_role:owner" }
            ],
            [
              { text: "❌ Batalkan Proses", callback_data: "cancel_action" }
            ]
          ]
        }
      };

      return bot.sendMessage(
        id,
        `✅ *Password Disimpan:*\n\`${text}\`\n\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `📝 *BUAT AKUN BARU (LANGKAH 3/4)*\n` +
        `Pilih *Role Akun* dengan menekan salah satu tombol di bawah:`,
        roleOptions
      );
    }

    // 3. FLOW PERPANJANG AKUN: Step Input Username
    if (state.action === 'SET_EXPIRE' && state.step === 'AWAIT_USERNAME') {
      const db = loadDatabase();
      const targetUser = db.find(u => u.username.toLowerCase() === text.toLowerCase());

      if (!targetUser) {
        return bot.sendMessage(
          id,
          `❌ *User '${text}' tidak ditemukan!*\n\nSilakan periksa ejaan username atau ketik /cancel untuk membatalkan:`,
          { parse_mode: "Markdown" }
        );
      }

      state.data.username = targetUser.username;
      state.data.currentExpire = targetUser.expiredDate;
      state.step = 'AWAIT_DURATION';

      const durOptions = {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🗓️ +1 Bulan (30 Hari)", callback_data: "extend_dur:30" },
              { text: "🗓️ +2 Bulan (60 Hari)", callback_data: "extend_dur:60" }
            ],
            [
              { text: "🗓️ +6 Bulan (180 Hari)", callback_data: "extend_dur:180" },
              { text: "🗓️ +1 Tahun (365 Hari)", callback_data: "extend_dur:365" }
            ],
            [
              { text: "♾️ Set Permanen", callback_data: "extend_dur:perm" }
            ],
            [
              { text: "❌ Batalkan", callback_data: "cancel_action" }
            ]
          ]
        }
      };

      return bot.sendMessage(
        id,
        `👤 *Target User:* \`${targetUser.username}\`\n` +
        `👑 *Role:* \`${targetUser.role || 'member'}\`\n` +
        `⏳ *Expired Saat Ini:* \`${targetUser.expiredDate}\`\n\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `Pilih masa perpanjangan durasi:`,
        durOptions
      );
    }

    // 4. FLOW HAPUS AKUN: Step Input Username
    if (state.action === 'DELETE_USER' && state.step === 'AWAIT_USERNAME') {
      const db = loadDatabase();
      const targetUser = db.find(u => u.username.toLowerCase() === text.toLowerCase());

      if (!targetUser) {
        return bot.sendMessage(
          id,
          `❌ *User '${text}' tidak ditemukan!*\n\nSilakan masukkan username yang tepat atau ketik /cancel:`,
          { parse_mode: "Markdown" }
        );
      }

      state.data.username = targetUser.username;
      state.step = 'AWAIT_CONFIRM';

      const confirmOptions = {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🗑️ YA, HAPUS AKUN", callback_data: `confirm_delete:${targetUser.username}` },
              { text: "❌ BATAL", callback_data: "cancel_action" }
            ]
          ]
        }
      };

      return bot.sendMessage(
        id,
        `⚠️ *KONFIRMASI PENGHAPUSAN AKUN*\n━━━━━━━━━━━━━━━━━━━━━━\n` +
        `Apakah Anda yakin ingin menghapus akun berikut secara permanen?\n\n` +
        `• *Username* : \`${targetUser.username}\`\n` +
        `• *Role*     : \`${targetUser.role || 'member'}\`\n` +
        `• *Expired*  : \`${targetUser.expiredDate}\`\n\n` +
        `_Tindakan ini tidak dapat dibatalkan._`,
        confirmOptions
      );
    }
  });

  // Listener Callback Query (Inline Keyboard Buttons)
  bot.on('callback_query', async (query) => {
    const id = query.from.id;
    const data = query.data;

    if (!isBotOwner(id)) {
      return bot.answerCallbackQuery(query.id, { text: "⛔ Akses ditolak.", show_alert: true });
    }

    // 1. Menu Utama: Buat Akun Baru
    if (data === "menu_create_account") {
      conversationState[id] = {
        action: 'CREATE_ACCOUNT',
        step: 'AWAIT_USERNAME',
        data: {}
      };

      await bot.answerCallbackQuery(query.id);
      return bot.sendMessage(
        id,
        `📝 *BUAT AKUN BARU (LANGKAH 1/4)*\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `Silakan ketik dan kirim *Username* untuk akun baru:\n\n` +
        `_(Ketik /cancel untuk membatalkan kapan saja)_`,
        { parse_mode: "Markdown" }
      );
    }

    // 2. Pemilihan Role Akun
    if (data.startsWith("set_role:")) {
      const role = data.split(":")[1];
      const state = conversationState[id];

      if (!state || state.action !== 'CREATE_ACCOUNT') {
        await bot.answerCallbackQuery(query.id, { text: "Sesi input telah kedaluwarsa." });
        return;
      }

      state.data.role = role;
      state.step = 'AWAIT_DURATION';

      const durOptions = {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🗓️ 1 Bulan (30 Hari)", callback_data: "set_dur:30" },
              { text: "🗓️ 2 Bulan (60 Hari)", callback_data: "set_dur:60" }
            ],
            [
              { text: "🗓️ 6 Bulan (180 Hari)", callback_data: "set_dur:180" },
              { text: "🗓️ 1 Tahun (365 Hari)", callback_data: "set_dur:365" }
            ],
            [
              { text: "♾️ Permanen", callback_data: "set_dur:perm" }
            ],
            [
              { text: "❌ Batalkan", callback_data: "cancel_action" }
            ]
          ]
        }
      };

      await bot.answerCallbackQuery(query.id);
      return bot.sendMessage(
        id,
        `✅ *Role Dipilih:*\n\`${role.toUpperCase()}\`\n\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `📝 *BUAT AKUN BARU (LANGKAH 4/4)*\n` +
        `Pilih *Masa Aktif (Durasi)* dengan menekan tombol di bawah:`,
        durOptions
      );
    }

    // 3. Pemilihan Durasi & Finalisasi Akun Baru
    if (data.startsWith("set_dur:")) {
      const durationKey = data.split(":")[1];
      const state = conversationState[id];

      if (!state || state.action !== 'CREATE_ACCOUNT') {
        await bot.answerCallbackQuery(query.id, { text: "Sesi input telah kedaluwarsa." });
        return;
      }

      const expiredDate = calculateExpiry(durationKey);
      const username = state.data.username;
      const password = state.data.password;
      const role = state.data.role || 'member';

      const db = loadDatabase();
      // Double check agar tidak duplikat
      if (db.some(u => u.username.toLowerCase() === username.toLowerCase())) {
        resetState(id);
        await bot.answerCallbackQuery(query.id);
        return bot.sendMessage(id, `❌ Gagal: Username \`${username}\` sudah terdaftar di database!`, { parse_mode: "Markdown" });
      }

      const newUser = {
        username: username,
        password: password,
        expiredDate: expiredDate,
        role: role
      };

      db.push(newUser);
      saveDatabase(db);
      saveUserLog(username, "REGISTER", `Created via Telegram Bot by ID ${id}`);

      // Hapus state
      resetState(id);

      const successOptions = {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "➕ Buat Akun Lagi", callback_data: "menu_create_account" },
              { text: "📋 Daftar Akun", callback_data: "menu_list_user" }
            ],
            [
              { text: "🏠 Menu Utama", callback_data: "menu_refresh" }
            ]
          ]
        }
      };

      await bot.answerCallbackQuery(query.id, { text: "Akun berhasil dibuat!" });
      return bot.sendMessage(
        id,
        `🎉 *AKUN BERHASIL DIBUAT!* 🎉\n` +
        `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
        `📋 *RINCIAN AKUN:*\n` +
        `• 👤 *Username*    : \`${username}\`\n` +
        `• 🔐 *Password*    : \`${password}\`\n` +
        `• 👑 *Role*        : \`${role.toUpperCase()}\`\n` +
        `• ⏳ *Masa Aktif*  : \`${expiredDate}\`\n` +
        `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
        `💡 _Akun sekarang aktif dan dapat langsung login di Aplikasi X-GTR4SH._`,
        successOptions
      );
    }

    // 4. Menu Perpanjang Akun
    if (data === "menu_set_expire") {
      conversationState[id] = {
        action: 'SET_EXPIRE',
        step: 'AWAIT_USERNAME',
        data: {}
      };

      await bot.answerCallbackQuery(query.id);
      return bot.sendMessage(
        id,
        `⏳ *PERPANJANG MASA AKTIF AKUN*\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `Silakan ketik *Username* akun yang ingin diperpanjang:\n\n` +
        `_(Ketik /cancel untuk membatalkan)_`,
        { parse_mode: "Markdown" }
      );
    }

    // 5. Finalisasi Perpanjangan Akun
    if (data.startsWith("extend_dur:")) {
      const durKey = data.split(":")[1];
      const state = conversationState[id];

      if (!state || state.action !== 'SET_EXPIRE') {
        await bot.answerCallbackQuery(query.id, { text: "Sesi telah kedaluwarsa." });
        return;
      }

      const db = loadDatabase();
      const user = db.find(u => u.username.toLowerCase() === state.data.username.toLowerCase());

      if (!user) {
        resetState(id);
        await bot.answerCallbackQuery(query.id);
        return bot.sendMessage(id, `❌ User \`${state.data.username}\` tidak ditemukan.`);
      }

      let newExpiredDate;
      if (durKey === 'perm') {
        newExpiredDate = '99999-09-99';
      } else {
        const days = parseInt(durKey, 10);
        let baseDate = new Date();
        if (user.expiredDate && user.expiredDate !== '99999-09-99' && !isNaN(new Date(user.expiredDate).getTime())) {
          const currentExp = new Date(user.expiredDate);
          if (currentExp > baseDate) {
            baseDate = currentExp;
          }
        }
        baseDate.setDate(baseDate.getDate() + days);
        newExpiredDate = baseDate.toISOString().split('T')[0];
      }

      user.expiredDate = newExpiredDate;
      saveDatabase(db);
      saveUserLog(user.username, "EXTEND_EXPIRED", `Extended to ${newExpiredDate} via Telegram Bot`);

      resetState(id);
      await bot.answerCallbackQuery(query.id, { text: "Masa aktif diperbarui!" });
      return bot.sendMessage(
        id,
        `✅ *MASA AKTIF DIPERBARUI!*\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `• 👤 *Username* : \`${user.username}\`\n` +
        `• ⏳ *Expired Baru* : \`${newExpiredDate}\`\n` +
        `━━━━━━━━━━━━━━━━━━━━━━`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [[{ text: "🏠 Menu Utama", callback_data: "menu_refresh" }]]
          }
        }
      );
    }

    // 6. Menu List Seluruh User
    if (data === "menu_list_user") {
      const db = loadDatabase();
      if (db.length === 0) {
        await bot.answerCallbackQuery(query.id);
        return bot.sendMessage(id, "ℹ️ *Belum ada akun terdaftar.*", { parse_mode: "Markdown" });
      }

      let textList = `📋 *DAFTAR PENGGUNA TERDAFTAR (${db.length})*\n━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
      db.forEach((u, index) => {
        const roleBadge = u.role === 'owner' ? '👑 OWNER' : u.role === 'moderator' ? '🛠 MODERATOR' : u.role === 'partner' ? '🛠 PARTNER' : u.role === 'admin' ? '⛓️ ADMIN' : u.role === 'vip' ? '⭐ VIP' : u.role === 'reseller' ? '💼 RESELLER' : '👤 MEMBER';
        textList += `${index + 1}. \`${u.username}\`\n   • Role: ${roleBadge}\n   • Exp : \`${u.expiredDate || 'N/A'}\`\n\n`;
      });
      textList += `━━━━━━━━━━━━━━━━━━━━━━━━━━`;

      await bot.answerCallbackQuery(query.id);
      return bot.sendMessage(id, textList, {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "➕ Tambah Akun", callback_data: "menu_create_account" },
              { text: "🔄 Refresh", callback_data: "menu_list_user" }
            ],
            [
              { text: "🏠 Menu Utama", callback_data: "menu_refresh" }
            ]
          ]
        }
      });
    }

    // 7. Menu Hapus Akun
    if (data === "menu_delete_user") {
      conversationState[id] = {
        action: 'DELETE_USER',
        step: 'AWAIT_USERNAME',
        data: {}
      };

      await bot.answerCallbackQuery(query.id);
      return bot.sendMessage(
        id,
        `🗑️ *HAPUS AKUN PENGGUNA*\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `Silakan ketik *Username* akun yang ingin dihapus:\n\n` +
        `_(Ketik /cancel untuk membatalkan)_`,
        { parse_mode: "Markdown" }
      );
    }

    // 8. Konfirmasi Hapus Akun
    if (data.startsWith("confirm_delete:")) {
      const targetUsername = data.split(":")[1];
      const db = loadDatabase();
      const index = db.findIndex(u => u.username.toLowerCase() === targetUsername.toLowerCase());

      if (index === -1) {
        resetState(id);
        await bot.answerCallbackQuery(query.id, { text: "User tidak ditemukan." });
        return bot.sendMessage(id, `❌ Akun \`${targetUsername}\` tidak ditemukan.`);
      }

      const deleted = db.splice(index, 1)[0];
      saveDatabase(db);
      saveUserLog(deleted.username, "DELETE_USER", `Deleted via Telegram Bot by ID ${id}`);

      // Hapus sesi user di folder Darkness jika ada
      try {
        const userFolder = path.join(SESSION_PATH, deleted.username);
        if (fs.existsSync(userFolder)) {
          fs.rmSync(userFolder, { recursive: true, force: true });
        }
      } catch (_) {}

      resetState(id);
      await bot.answerCallbackQuery(query.id, { text: "Akun berhasil dihapus!" });
      return bot.sendMessage(
        id,
        `🗑️ *AKUN BERHASIL DIHAPUS!*\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `Akun \`${deleted.username}\` dan seluruh file sesinya telah dihapus dari sistem.`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [[{ text: "🏠 Menu Utama", callback_data: "menu_refresh" }]]
          }
        }
      );
    }

    // 9. Quick Actions dari Notifikasi APK (Hapus Akun / Pembuat)
    if (data.startsWith("quick_del_user:")) {
      const targetUsername = data.split(":")[1];
      const db = loadDatabase();
      const index = db.findIndex(u => u.username.toLowerCase() === targetUsername.toLowerCase());

      if (index === -1) {
        await bot.answerCallbackQuery(query.id, { text: `User '${targetUsername}' tidak ditemukan / sudah dihapus.` });
        return bot.sendMessage(id, `ℹ️ Akun \`${targetUsername}\` tidak ditemukan atau sudah dihapus sebelumnya.`, { parse_mode: "Markdown" });
      }

      const deleted = db.splice(index, 1)[0];
      saveDatabase(db);
      saveUserLog(deleted.username, "DELETE_USER", `Deleted via Telegram Bot (APK Notification Action) by ID ${id}`);

      try {
        const userFolder = path.join(SESSION_PATH, deleted.username);
        if (fs.existsSync(userFolder)) {
          fs.rmSync(userFolder, { recursive: true, force: true });
        }
      } catch (_) {}

      await bot.answerCallbackQuery(query.id, { text: `Akun '${targetUsername}' berhasil dihapus!` });
      return bot.sendMessage(
        id,
        `🗑️ *AKUN BERHASIL DIHAPUS DARI SERVER!*\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `• 👤 *Username* : \`${deleted.username}\`\n` +
        `• 👑 *Role*     : \`${deleted.role || 'member'}\`\n` +
        `• ⏳ *Expired*  : \`${deleted.expiredDate}\`\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `Seluruh file sesi WhatsApp akun ini juga telah dibersihkan.`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [[{ text: "🏠 Menu Utama", callback_data: "menu_refresh" }]]
          }
        }
      );
    }

    // 10. Quick Extend dari Notifikasi APK
    if (data.startsWith("quick_extend_user:")) {
      const targetUsername = data.split(":")[1];
      const db = loadDatabase();
      const user = db.find(u => u.username.toLowerCase() === targetUsername.toLowerCase());

      if (!user) {
        await bot.answerCallbackQuery(query.id, { text: "User tidak ditemukan." });
        return bot.sendMessage(id, `❌ User \`${targetUsername}\` tidak ditemukan.`);
      }

      conversationState[id] = {
        action: 'SET_EXPIRE',
        step: 'AWAIT_DURATION',
        data: {
          username: user.username,
          currentExpire: user.expiredDate
        }
      };

      const durOptions = {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "🗓️ +1 Bulan (30 Hari)", callback_data: "extend_dur:30" },
              { text: "🗓️ +2 Bulan (60 Hari)", callback_data: "extend_dur:60" }
            ],
            [
              { text: "🗓️ +6 Bulan (180 Hari)", callback_data: "extend_dur:180" },
              { text: "🗓️ +1 Tahun (365 Hari)", callback_data: "extend_dur:365" }
            ],
            [
              { text: "♾️ Set Permanen", callback_data: "extend_dur:perm" }
            ],
            [
              { text: "❌ Batalkan", callback_data: "cancel_action" }
            ]
          ]
        }
      };

      await bot.answerCallbackQuery(query.id);
      return bot.sendMessage(
        id,
        `⏳ *PERPANJANG MASA AKTIF AKUN*\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `• 👤 *Username*        : \`${user.username}\`\n` +
        `• 👑 *Role*            : \`${user.role || 'member'}\`\n` +
        `• ⏳ *Expired Saat Ini*: \`${user.expiredDate}\`\n\n` +
        `Pilih durasi perpanjangan di bawah:`,
        durOptions
      );
    }

    // 11. Tombol Batalkan Aksi
    if (data === "cancel_action") {
      resetState(id);
      await bot.answerCallbackQuery(query.id, { text: "Dibatalkan." });
      return bot.sendMessage(id, "✅ *Proses berhasil dibatalkan.*\nKetik /start untuk melihat menu utama.", { parse_mode: "Markdown" });
    }

    // 12. Refresh Dashboard Menu Utama
    if (data === "menu_refresh") {
      resetState(id);
      const db = loadDatabase();
      const totalUsers = db.length;
      const totalOwners = db.filter(u => u.role === 'owner').length;
      const totalModerators = db.filter(u => u.role === 'moderator').length;
      const totalPartners = db.filter(u => u.role === 'partner').length;
      const totalAdmins = db.filter(u => u.role === 'admin').length;
      const totalResellerss = db.filter(u => u.role === 'reseller').length;
      const totalVIPs = db.filter(u => u.role === 'vip').length;
      const totalMembers = db.filter(u => u.role === 'member' || !u.role).length;

      const firstName = query.from.first_name || 'Admin';

      const caption =
        `⚡ *X-GTR4SH SYSTEM MANAGER* ⚡\n` +
        `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
        `👋 *Selamat Datang, ${firstName}!*\n` +
        `👑 *Role:* \`SUPER OWNER / ROOT\`\n` +
        `🆔 *Telegram ID:* \`${id}\`\n\n` +
        `📊 *Statistik Database Akun:*\n` +
        `• Total Pengguna : \`${totalUsers}\` Akun\n` +
        `• Owner Pool     : \`${totalOwners}\` Akun\n` +
        `• Moderator Pool     : \`${totalModerators}\` Akun\n` +
        `• Partner Pool     : \`${totalPartners}\` Akun\n` +
        `• Admin Pool     : \`${totalAdmins}\` Akun\n` +
        `• Reseller Pool     : \`${totalResellers}\` Akun\n` +
        `• VIP Users      : \`${totalVIPs}\` Akun\n` +
        `• Member Users   : \`${totalMembers}\` Akun\n` +
        `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
        `Silakan pilih menu manajemen di bawah ini:`;

      const options = {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "➕ Buat Akun Baru", callback_data: "menu_create_account" },
              { text: "⏳ Perpanjang Akun", callback_data: "menu_set_expire" }
            ],
            [
              { text: "📋 Daftar Seluruh Akun", callback_data: "menu_list_user" },
              { text: "🗑️ Hapus Akun", callback_data: "menu_delete_user" }
            ],
            [
              { text: "🔄 Refresh Dashboard", callback_data: "menu_refresh" }
            ]
          ]
        }
      };

      await bot.answerCallbackQuery(query.id);
      return bot.sendMessage(id, caption, options);
    }
  });
}

module.exports = {
  registerBotCallbacks,
  resetState
};

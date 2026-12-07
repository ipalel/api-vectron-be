const { isBotOwner } = require('../config/bot.config');
const { loadDatabase } = require('../services/database.service');

function registerBotCommands(bot) {
  // Command /start
  bot.onText(/^\/?start$/, (msg) => {
    const id = msg.from.id;
    const isOwner = isBotOwner(id);

    if (!isOwner) {
      return bot.sendMessage(
        id,
        "⛔ *AKSES DITOLAK*\n\n" +
        "━━━━━━━━━━━━━━━━━━━━━━\n" +
        "⚠️ *Maaf, ID Telegram Anda tidak terdaftar sebagai Owner bot ini.*\n" +
        `🆔 *Telegram ID:* \`${id}\`\n\n` +
        "Silakan hubungi administrator untuk meminta hak akses.",
        { parse_mode: "Markdown" }
      );
    }

    const db = loadDatabase();
    const totalUsers = db.length;
    const totalOwners = db.filter(u => u.role === 'owner').length;
    const totalVIPs = db.filter(u => u.role === 'vip').length;
    const totalMembers = db.filter(u => u.role === 'member' || !u.role).length;

    const firstName = msg.from.first_name || 'Admin';

    const caption =
      `⚡ *X-GTR4SH SYSTEM MANAGER* ⚡\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `👋 *Selamat Datang, ${firstName}!*\n` +
      `👑 *Role:* \`SUPER OWNER / ROOT\`\n` +
      `🆔 *Telegram ID:* \`${id}\`\n\n` +
      `📊 *Statistik Database Akun:*\n` +
      `• Total Pengguna : \`${totalUsers}\` Akun\n` +
      `• Owner Pool     : \`${totalOwners}\` Akun\n` +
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

    bot.sendMessage(id, caption, options);
  });

  // Command /cancel untuk membatalkan flow input kapan saja
  bot.onText(/^\/?cancel$/, (msg) => {
    const id = msg.from.id;
    const { resetState } = require('./bot.callbacks');
    if (resetState(id)) {
      bot.sendMessage(id, "✅ *Operasi input berhasil dibatalkan.*\nKetik /start untuk kembali ke menu utama.", { parse_mode: "Markdown" });
    } else {
      bot.sendMessage(id, "ℹ️ *Tidak ada proses yang sedang berlangsung.*\nKetik /start untuk melihat menu.", { parse_mode: "Markdown" });
    }
  });
}

module.exports = { registerBotCommands };


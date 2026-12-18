const path = require("path");

const ROOT_DIR = path.resolve(__dirname, "../../");
const DB_DIR = path.join(ROOT_DIR, "database");

module.exports = {
  PORT: Number(process.env.PORT || process.env.SERVER_PORT) || 3000,
  ROOT_DIR,
  DB_DIR,

  // Database & Storage Paths
  USERS_FILE: path.join(DB_DIR, "users.json"),
  SESSIONS_FILE: path.join(DB_DIR, "sessions.json"),
  DEVICES_FILE: path.join(DB_DIR, "devices.json"),
  RAT_SESSIONS_FILE: path.join(DB_DIR, "rat_sessions.json"),
  BOT_CONFIG_FILE: path.join(DB_DIR, "bot_config.json"),
  LOG_FILE: path.join(DB_DIR, "user_logs.txt"),
  USER_LOGS_DIR: path.join(DB_DIR, "logs"),
  CHATS_FILE: path.join(DB_DIR, "chats.json"),
  SESSION_PATH: path.join(ROOT_DIR, "Darkness"),
  TEMPLATE_CLIENT_FILE: path.join(ROOT_DIR, "templates", "template-client.apk"),
  BUILDER_HISTORY_FILE: path.join(DB_DIR, "builder_history.json"),

  // Bugs List Definition (Single Simple Function)
  // AKTIF: hanya FORCE CLOSE. Payload lain sengaja diarsipkan (dikomentari)
  // di bawah supaya bisa dipulihkan kapan saja tanpa kehilangan konfigurasi.
  BUGS: [
    { bug_id: "force_close_v1", bug_name: "FORCE CLOSE V1", target_type: "number" },
    { bug_id: "force_close", bug_name: "FORCE CLOSE V2" },
    { bug_id: "dellay", bug_name: "DELLAY" },
    { bug_id: "ban_grub", bug_name: "BAN GRUB", target_type: "group" },

    // =====================================================================
    // ARSIP PAYLOAD — buka komentar untuk mengaktifkan kembali.
    // =====================================================================
    // { bug_id: "crsh", bug_name: "CRASH HOME" },
    // { bug_id: "invis", bug_name: "BLANK ANDROID" },
    // { bug_id: "bannido", bug_name: "BANNED GROUP V2", target_type: "group" },
    // { bug_id: "ban_group", bug_name: "BANNED GROUP", target_type: "group" },
    // { bug_id: "freeze", bug_name: "FREEZE HOME" },
    // { bug_id: "delay", bug_name: "DELAY HARD" },
    // { bug_id: "crash", bug_name: "CRASH NO CLICK" },
    // { bug_id: "blank", bug_name: "CRASH INVISIBLE" },
    // { bug_id: "andro", bug_name: "BLANK ANDROID V2" },
  ],

  // ── DDoS Server (ddosapi) ────────────────────────────────────────────
  DDOS_SERVER_URL: process.env.DDOS_SERVER_URL || "http://98.142.250.53:3001",
  DDOS_SERVER_TOKEN:
    process.env.DDOS_SERVER_TOKEN || "zero_zone_ddos_secret_2026",

  DDOS: [
    {
      ddos_id: "s-gbps",
      ddos_name: "SYN High GBPS (L4)",
      best: true,
      desc: "Paling recommended — SYN flood + payload besar, work di semua website",
    },
    {
      ddos_id: "s-pps",
      ddos_name: "SYN Traffic Flood (L4)",
      desc: "SYN flood tanpa payload, cepat dan stabil",
    },
    {
      ddos_id: "a-gbps",
      ddos_name: "ACK High GBPS (L4)",
      desc: "ACK flood dengan payload besar",
    },
    {
      ddos_id: "a-pps",
      ddos_name: "ACK Traffic Flood (L4)",
      desc: "ACK flood murni",
    },
    {
      ddos_id: "icmp",
      ddos_name: "ICMP Flood (L4)",
      desc: "Ping flood, makan CPU target",
    },
    {
      ddos_id: "udp",
      ddos_name: "UDP Flood HIGH RISK (L4)",
      desc: "UDP flood port random, boros bandwidth target",
    },
    {
      ddos_id: "tcp-flood",
      ddos_name: "TCP Connection Flood (L4)",
      desc: "Buka ribuan koneksi TCP, makan connection table",
    },
    {
      ddos_id: "udp-flood",
      ddos_name: "UDP Raw Flood (L4)",
      desc: "UDP flood payload besar 1400 bytes",
    },
    {
      ddos_id: "http-get",
      ddos_name: "HTTP GET Flood (L7)",
      desc: "GET request massal concurrency 150",
    },
    {
      ddos_id: "http-post",
      ddos_name: "HTTP POST Flood (L7)",
      desc: "POST request dengan body random",
    },
    {
      ddos_id: "http-slow",
      ddos_name: "Slowloris (L7)",
      desc: "Partial HTTP headers, exhaust connection pool",
    },
    {
      ddos_id: "http-head",
      ddos_name: "HTTP HEAD Flood (L7)",
      desc: "HEAD request, ringan di attacker",
    },
    {
      ddos_id: "cf-bypass",
      ddos_name: "CF Bypass GET (L7+)",
      desc: "Random headers + X-Forwarded-For + CF-Connecting-IP",
    },
    {
      ddos_id: "cf-post",
      ddos_name: "CF Bypass POST (L7+)",
      desc: "POST dengan CF bypass headers",
    },
    {
      ddos_id: "origin-flood",
      ddos_name: "Origin IP Direct Flood (L4)",
      desc: "Langsung flood IP origin target",
    },
  ],
};

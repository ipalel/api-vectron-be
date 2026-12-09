const { WebSocketServer, WebSocket } = require('ws');
const url = require('url');
const { CHATS_FILE } = require('../config/constants');
const { activeKeys, loadDatabase } = require('./database.service');
const { readJsonSafe, writeJsonSafe } = require('../utils/fileManager');
const logger = require('../utils/logger');

const MAX_CHAT_HISTORY = 100;
let wss = null;
let cachedChats = null;
let saveDebounceTimer = null;

// Mengambil pesan dari RAM cache (Load disk hanya 1x saat pertama kali)
function getCachedChats() {
  if (cachedChats === null) {
    cachedChats = readJsonSafe(CHATS_FILE, []);
    if (cachedChats.length > MAX_CHAT_HISTORY) {
      cachedChats = cachedChats.slice(-MAX_CHAT_HISTORY);
    }
  }
  return cachedChats;
}

// Menulis ke disk secara debounced (1 detik) untuk mencegah bottleneck SSD di VPS
function scheduleSaveChats() {
  if (saveDebounceTimer) return;
  saveDebounceTimer = setTimeout(() => {
    saveDebounceTimer = null;
    if (cachedChats) {
      writeJsonSafe(CHATS_FILE, cachedChats);
    }
  }, 1000);
}

function broadcast(data) {
  if (!wss) return;
  const payload = JSON.stringify(data);
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(payload);
      } catch (err) {
        logger.error('WS', `Broadcast error: ${err.message}`);
      }
    }
  });
}

function initWebSocketServer(server) {
  // JANGAN pakai opsi { server, path: '/ws' }.
  // Sejak ws v8, WebSocketServer yang dibuat dengan { server } memasang listener
  // 'upgrade' sendiri dan MENOLAK (HTTP 400 Bad Request) SEMUA upgrade yang
  // path-nya bukan '/ws' — termasuk '/socket.io' milik Socket.io. Akibatnya
  // transport websocket panel selalu gagal (banner "SERVER TERPUTUS"), padahal
  // polling HTTP tetap 200 sehingga bug ini sulit terlihat.
  // Jadi routing upgrade dilakukan manual: hanya '/ws' yang diambil di sini,
  // sisanya dibiarkan ke listener upgrade milik Socket.io.
  wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (_) {
      pathname = (req.url || '').split('?')[0] || '/';
    }
    if (pathname !== '/ws') return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  // Inisialisasi cache obrolan di memori RAM
  getCachedChats();

  // Heartbeat interval 30 detik untuk membersihkan ghost/dead sockets
  const interval = setInterval(() => {
    if (!wss) return;
    wss.clients.forEach(ws => {
      if (ws.isAlive === false) {
        return ws.terminate();
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch (_) {}
    });
  }, 30000);

  wss.on('close', () => {
    clearInterval(interval);
  });

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.lastMessageTime = 0;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const parsedUrl = url.parse(req.url, true);
    const key = parsedUrl.query?.key;

    let sessionUser = null;
    if (key && activeKeys[key]) {
      sessionUser = activeKeys[key];
    }

    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    logger.info('WS', `Client connected (${clientIp}) - User: ${sessionUser ? sessionUser.username : 'unauthenticated'}`);

    // Kirim 100 riwayat chat instan dari RAM (Zero Disk I/O)
    const chats = getCachedChats();
    ws.send(JSON.stringify({
      type: 'init',
      messages: chats
    }));

    ws.on('message', (messageBuffer) => {
      try {
        const rawString = messageBuffer.toString();
        const data = JSON.parse(rawString);

        // Heartbeat ping dari client
        if (data.type === 'ping') {
          ws.isAlive = true;
          ws.send(JSON.stringify({ type: 'pong' }));
          return;
        }

        const clientKey = data.key || key;
        if (!clientKey || !activeKeys[clientKey]) {
          ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized session key' }));
          return;
        }

        const session = activeKeys[clientKey];
        const db = loadDatabase();
        const user = db.find(u => u.username.toLowerCase() === session.username.toLowerCase());
        const exactUsername = user ? user.username : session.username;
        const exactRole = user ? (user.role || 'member') : (session.role || 'member');

        // Handler: Kirim Pesan
        if (data.type === 'send') {
          // Proteksi anti-flood / rate-limit per socket (minimal 350ms antar pesan)
          const now = Date.now();
          if (now - ws.lastMessageTime < 350) {
            ws.send(JSON.stringify({ type: 'error', message: 'Terlalu cepat mengirim pesan. Harap tunggu sesaat.' }));
            return;
          }
          ws.lastMessageTime = now;

          const text = (data.text || '').trim();
          if (!text) return;

          const chats = getCachedChats();
          let replyTo = null;

          if (data.replyId) {
            const parentMsg = chats.find(m => String(m.id) === String(data.replyId));
            if (parentMsg) {
              replyTo = {
                id: parentMsg.id,
                username: parentMsg.username,
                role: parentMsg.role,
                text: parentMsg.text.length > 80 ? `${parentMsg.text.substring(0, 80)}...` : parentMsg.text
              };
            } else if (data.replyUsername && data.replyText) {
              replyTo = {
                id: String(data.replyId),
                username: data.replyUsername,
                role: data.replyRole || 'member',
                text: data.replyText.length > 80 ? `${data.replyText.substring(0, 80)}...` : data.replyText
              };
            }
          } else if (data.replyUsername && data.replyText) {
            replyTo = {
              id: `reply_${Date.now()}`,
              username: data.replyUsername,
              role: data.replyRole || 'member',
              text: data.replyText.length > 80 ? `${data.replyText.substring(0, 80)}...` : data.replyText
            };
          }

          const newMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            username: exactUsername,
            role: exactRole,
            text,
            timestamp: new Date().toISOString(),
            replyTo
          };

          chats.push(newMessage);
          if (chats.length > MAX_CHAT_HISTORY) {
            chats.shift();
          }

          scheduleSaveChats();

          logger.info('WS_CHAT', `[${exactRole.toUpperCase()}] ${exactUsername}: "${newMessage.text.substring(0, 30)}"`);

          // Broadcast instan ke semua client
          broadcast({
            type: 'new_message',
            message: newMessage
          });
        }

        // Handler: Hapus Pesan
        else if (data.type === 'delete') {
          const messageId = data.messageId;
          if (!messageId) return;

          const chats = getCachedChats();
          const index = chats.findIndex(m => String(m.id) === String(messageId));
          if (index === -1) return;

          const targetMsg = chats[index];
          const isOwner = (session.role || '').toLowerCase() === 'owner';
          const isAuthor = targetMsg.username.toLowerCase() === session.username.toLowerCase();

          if (isOwner || isAuthor) {
            chats.splice(index, 1);
            scheduleSaveChats();

            broadcast({
              type: 'message_deleted',
              messageId
            });
          }
        }

        // Handler: Bersihkan Chat (Hanya Owner)
        else if (data.type === 'clear') {
          const isOwner = (session.role || '').toLowerCase() === 'owner';
          if (isOwner) {
            cachedChats = [];
            scheduleSaveChats();
            broadcast({
              type: 'chats_cleared'
            });
            logger.info('WS_CHAT', `Chat history cleared by owner '${exactUsername}'`);
          }
        }
      } catch (err) {
        logger.error('WS', `Message parse error: ${err.message}`);
      }
    });

    ws.on('close', () => {
      logger.info('WS', `Client disconnected (${clientIp})`);
    });

    ws.on('error', (err) => {
      logger.error('WS', `Client socket error: ${err.message}`);
    });
  });

  logger.info('SERVER', 'WebSocket server initialized on path /ws (In-Memory Chat Active)');
  return wss;
}

function broadcastChatMessage(newMessage) {
  const chats = getCachedChats();
  chats.push(newMessage);
  if (chats.length > MAX_CHAT_HISTORY) {
    chats.shift();
  }
  scheduleSaveChats();

  broadcast({
    type: 'new_message',
    message: newMessage
  });
}

function broadcastMessageDeleted(messageId) {
  const chats = getCachedChats();
  const index = chats.findIndex(m => String(m.id) === String(messageId));
  if (index !== -1) {
    chats.splice(index, 1);
    scheduleSaveChats();
  }

  broadcast({
    type: 'message_deleted',
    messageId
  });
}

module.exports = {
  initWebSocketServer,
  broadcastChatMessage,
  broadcastMessageDeleted,
};

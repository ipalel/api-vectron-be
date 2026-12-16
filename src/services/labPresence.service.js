/**
 * Presence Link Lab — disimpan di memori proses (seperti Lookz).
 * Setiap sesi halaman publik yang mengirim heartbeat dianggap aktif
 * selama belum melewati TTL.
 */
const SESSION_TTL_MS = 15000;

const sessions = new Map();

function sessionKey(linkId, sessionId) {
  return `${linkId}:${sessionId}`;
}

function cleanup(now = Date.now()) {
  for (const [key, entry] of sessions.entries()) {
    if (now - entry.lastSeen > SESSION_TTL_MS) {
      sessions.delete(key);
    }
  }
}

function heartbeat(linkId, sessionId) {
  const now = Date.now();
  cleanup(now);
  const key = sessionKey(linkId, sessionId);
  let entry = sessions.get(key);
  if (!entry) {
    entry = { linkId, sessionId, lastSeen: now, queue: [] };
    sessions.set(key, entry);
  }
  entry.lastSeen = now;
  const commands = entry.queue.slice();
  entry.queue = [];
  return commands;
}

function queueCommand(linkId, sessionId, action) {
  const now = Date.now();
  cleanup(now);
  const entry = sessions.get(sessionKey(linkId, sessionId));
  if (!entry) return false;
  if (!entry.queue.includes(action)) entry.queue.push(action);
  return true;
}

function isSessionActive(linkId, sessionId) {
  const now = Date.now();
  cleanup(now);
  return sessions.has(sessionKey(linkId, sessionId));
}

function getActiveCount(linkId) {
  cleanup();
  let count = 0;
  for (const entry of sessions.values()) {
    if (entry.linkId === linkId) count += 1;
  }
  return count;
}

function leave(linkId, sessionId) {
  sessions.delete(sessionKey(linkId, sessionId));
}

function clearLink(linkId) {
  for (const [key, entry] of sessions.entries()) {
    if (entry.linkId === linkId) sessions.delete(key);
  }
}

function reset() {
  sessions.clear();
}

module.exports = {
  SESSION_TTL_MS,
  heartbeat,
  queueCommand,
  isSessionActive,
  getActiveCount,
  leave,
  clearLink,
  reset,
};

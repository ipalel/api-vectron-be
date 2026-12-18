'use strict';

const {
  proto,
  generateWAMessageFromContent,
} = require('@whiskeysockets/baileys');
const pb = require('protobufjs');
const pbMinimal = require('protobufjs/minimal.js');

const DEFAULT_DEEP_RECURSION_LIMIT = 10000;
const MAX_MESSAGE_BYTES = (() => {
  const parsed = Number(process.env.PAYLOAD_MAX_MESSAGE_BYTES);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 4 * 1024 * 1024;
})();

let raisedLimitRefs = 0;
let savedLimits = null;

function setRecursionLimits(limit) {
  pb.Reader.recursionLimit = limit;
  pbMinimal.Reader.recursionLimit = limit;
  pb.util.recursionLimit = limit;
  pbMinimal.util.recursionLimit = limit;
}

function snapshotRecursionLimits() {
  return {
    pbReader: pb.Reader.recursionLimit,
    pbMinReader: pbMinimal.Reader.recursionLimit,
    pbUtil: pb.util.recursionLimit,
    pbMinUtil: pbMinimal.util.recursionLimit,
  };
}

function restoreRecursionLimits(snapshot) {
  pb.Reader.recursionLimit = snapshot.pbReader;
  pbMinimal.Reader.recursionLimit = snapshot.pbMinReader;
  pb.util.recursionLimit = snapshot.pbUtil;
  pbMinimal.util.recursionLimit = snapshot.pbMinUtil;
}

/**
 * Naikkan sementara limit rekursi protobufjs (default 100) untuk payload
 * nested seperti ForceVideo. Memakai ref-count supaya aman bila ada
 * beberapa sender yang mengirim bersamaan; limit asli dikembalikan
 * setelah pemakaian terakhir selesai.
 */
async function withRaisedProtoLimits(fn, limit = DEFAULT_DEEP_RECURSION_LIMIT) {
  if (raisedLimitRefs === 0) {
    savedLimits = snapshotRecursionLimits();
    setRecursionLimits(limit);
  }
  raisedLimitRefs++;
  try {
    return await fn();
  } finally {
    raisedLimitRefs--;
    if (raisedLimitRefs === 0 && savedLimits) {
      restoreRecursionLimits(savedLimits);
      savedLimits = null;
    }
  }
}

function assertSocket(sock, target) {
  if (!sock) {
    throw new Error('Socket WhatsApp tidak aktif');
  }
  if (typeof sock.relayMessage !== 'function') {
    throw new Error('socket.relayMessage tidak tersedia');
  }
  if (!target) {
    throw new Error('Target JID kosong');
  }

  // Cegah loop panjang tetap berjalan di socket yang sudah tertutup.
  const ws = sock.ws;
  if (ws) {
    if (ws.isClosed === true || ws.isOpen === false) {
      throw new Error('Koneksi WhatsApp sudah tertutup');
    }
    if (typeof ws.readyState === 'number' && ws.readyState !== 1) {
      throw new Error(`Koneksi WhatsApp tidak siap (readyState=${ws.readyState})`);
    }
  }
  if (sock.authState?.creds && sock.authState.creds.registered === false) {
    throw new Error('Sesi WhatsApp belum terdaftar');
  }
}

function assertMessageEncodable(message, label = 'Pesan') {
  let bytes;
  try {
    bytes = proto.Message.encode(message).finish();
  } catch (err) {
    throw new Error(`${label} gagal di-encode: ${err.message}`);
  }
  if (bytes.length > MAX_MESSAGE_BYTES) {
    throw new Error(
      `${label} terlalu besar (${bytes.length} byte, batas ${MAX_MESSAGE_BYTES} byte)`
    );
  }
  return bytes.length;
}

/**
 * Bungkus konten pesan menjadi WAMessage lengkap lalu relay ke target.
 * Ini pola yang sudah terbukti pada payload `efci` (direct relay).
 */
async function relayContent(sock, target, content, options = {}) {
  assertSocket(sock, target);

  const { relayOptions = {}, ...messageOptions } = options;
  const full = generateWAMessageFromContent(target, content, {
    userJid: sock.user?.id,
    ...messageOptions,
  });

  assertMessageEncodable(full.message, 'Pesan');

  await sock.relayMessage(target, full.message, {
    noSelfSync: true,
    messageId: full.key.id,
    ...relayOptions,
  });

  return full.key.id;
}

/**
 * Relay konten ke status@broadcast sambil men-mention target.
 * Dipakai payload yang memang bekerja lewat status (mis. ForceVideo).
 */
async function relayStatusMention(sock, target, content, options = {}) {
  assertSocket(sock, target);

  const messageId =
    options.messageId ||
    'Rayzeth' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
  const statusJidList = options.statusJidList || [target, sock.user?.id].filter(Boolean);
  const additionalNodes = options.additionalNodes || [
    {
      tag: 'meta',
      attrs: {},
      content: [
        {
          tag: 'mentioned_users',
          attrs: {},
          content: (options.mentionedJids || statusJidList).map((jid) => ({
            tag: 'to',
            attrs: { jid },
            content: [],
          })),
        },
      ],
    },
  ];

  assertMessageEncodable(content, 'Payload status');

  await sock.relayMessage('status@broadcast', content, {
    noSelfSync: true,
    messageId,
    statusJidList,
    additionalNodes,
    ...options.relayOptions,
  });

  return messageId;
}

module.exports = {
  DEFAULT_DEEP_RECURSION_LIMIT,
  MAX_MESSAGE_BYTES,
  assertMessageEncodable,
  withRaisedProtoLimits,
  relayContent,
  relayStatusMention,
};

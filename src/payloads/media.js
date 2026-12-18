'use strict';

const fs = require('fs');
const path = require('path');
const { prepareWAMessageMedia } = require('@whiskeysockets/baileys');

// Aset lokal supaya payload yang butuh media tidak bergantung pada URL
// mmg.whatsapp.net hardcoded yang pasti expired.
const FALLBACK_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==',
  'base64'
);

// PDF 1 halaman minimalis (cukup valid untuk diunggah sebagai dokumen).
const TINY_PDF = Buffer.from(
  '%PDF-1.4\n' +
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\n' +
    'xref\n' +
    '0 4\n' +
    '0000000000 65535 f \n' +
    '0000000009 00000 n \n' +
    '0000000052 00000 n \n' +
    '0000000101 00000 n \n' +
    'trailer<</Size 4/Root 1 0 R>>\n' +
    'startxref\n' +
    '173\n' +
    '%%EOF',
  'utf8'
);

// MP4 1 frame (64x64, 0.4s) — kecil dan dibundel di repo.
const TINY_MP4 = fs.readFileSync(path.join(__dirname, 'assets', 'tiny.mp4'));

const MEDIA_CACHE_TTL_MS = 5 * 60 * 1000;
const mediaCache = new WeakMap(); // sock -> Map(kind -> { expiresAt, result })

const MEDIA_SPECS = {
  image: () => ({ image: FALLBACK_JPEG }),
  video: () => ({ video: TINY_MP4, mimetype: 'video/mp4' }),
  document: () => ({
    document: TINY_PDF,
    mimetype: 'application/pdf',
    fileName: 'MakLo.pdf',
  }),
};

/**
 * Siapkan media lokal lalu unggah lewat socket yang sedang dipakai.
 * Hasil di-cache per socket selama 5 menit agar loop payload tidak
 * mengunggah media berulang kali.
 */
async function getMedia(sock, kind) {
  const specFactory = MEDIA_SPECS[kind];
  if (!specFactory) {
    throw new Error(`Jenis media tidak dikenal: '${kind}'`);
  }
  if (!sock || typeof sock.waUploadToServer !== 'function') {
    throw new Error('waUploadToServer tidak tersedia pada socket');
  }

  let perSocket = mediaCache.get(sock);
  if (!perSocket) {
    perSocket = new Map();
    mediaCache.set(sock, perSocket);
  }

  const cached = perSocket.get(kind);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  const result = await prepareWAMessageMedia(specFactory(), {
    upload: sock.waUploadToServer,
  });

  perSocket.set(kind, {
    expiresAt: Date.now() + MEDIA_CACHE_TTL_MS,
    result,
  });

  return result;
}

module.exports = {
  FALLBACK_JPEG,
  TINY_PDF,
  TINY_MP4,
  getMedia,
};

const axios = require('axios');
const logger = require('../utils/logger');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const TIKTOK_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
  'vt.tiktokv.com',
]);

const TIKWM_HOSTS = ['https://www.tikwm.com/api/', 'https://tikwm.com/api/'];

class TiktokError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function parseTiktokUrl(input) {
  let raw = String(input || '').trim();
  if (!raw) throw new TiktokError('URL TikTok tidak boleh kosong.');

  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch (_) {
    throw new TiktokError('Format URL TikTok tidak valid.');
  }

  const host = parsed.hostname.toLowerCase();
  const isTiktok =
    TIKTOK_HOSTS.has(host) ||
    host.endsWith('.tiktok.com') ||
    host.endsWith('.tiktokv.com');

  if (!isTiktok) {
    throw new TiktokError('URL harus berasal dari tiktok.com.');
  }

  const path = parsed.pathname;
  const looksLikeContent =
    /^\/(@[^/]+\/(video|photo)\/\d+|t\/[A-Za-z0-9]+|v\/\d+)/.test(path) ||
    /^\/[A-Za-z0-9_-]{5,}\/?$/.test(path);

  if (!looksLikeContent) {
    throw new TiktokError('URL TikTok tidak dikenali.');
  }

  return parsed.toString();
}

async function fetchInfo(url) {
  let lastError = null;

  for (const endpoint of TIKWM_HOSTS) {
    try {
      const res = await axios.get(endpoint, {
        params: { url, hd: 1 },
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        timeout: 30000,
        validateStatus: (status) => status >= 200 && status < 400,
      });

      const body = res.data;
      if (body && body.code === 0 && body.data) return body.data;
      lastError = new Error(body && body.msg ? body.msg : 'Respon tidak valid');
    } catch (err) {
      lastError = err;
    }
  }

  throw new TiktokError(
    `Gagal mengambil data TikTok: ${lastError ? lastError.message : 'tidak diketahui'}`,
    502,
  );
}

function absoluteMediaUrl(value) {
  const url = String(value || '').trim();
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  return `https://www.tikwm.com${url.startsWith('/') ? '' : '/'}${url}`;
}

function buildMedia(data) {
  const items = [];
  const images = Array.isArray(data.images) ? data.images : [];

  for (const image of images) {
    const url = absoluteMediaUrl(
      typeof image === 'string' ? image : image && image.url,
    );
    if (url) items.push({ type: 'image', url });
  }

  if (items.length === 0) {
    const video = absoluteMediaUrl(
      data.hdplay || data.play || data.wmplay,
    );
    if (video) {
      items.push({
        type: 'video',
        url: video,
        thumbnail:
          absoluteMediaUrl(data.origin_cover || data.cover) || undefined,
      });
    }
  }

  return items;
}

function isAllowedMediaHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return (
    TIKTOK_HOSTS.has(host) ||
    host.endsWith('.tiktokcdn.com') ||
    host.endsWith('.tiktokcdn-us.com') ||
    host.endsWith('.tiktokcdn-eu.com') ||
    host.endsWith('.tiktokv.com') ||
    host === 'tikwm.com' ||
    host === 'www.tikwm.com'
  );
}

function sanitizeFileName(input, fallback) {
  const cleaned = String(input || '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 80);
  return cleaned || fallback;
}

const tiktokController = {
  // GET /api/tiktok/download?url=...&key=...
  download: async (req, res) => {
    try {
      const target = parseTiktokUrl(req.query.url);
      const info = await fetchInfo(target);
      const data = buildMedia(info);

      if (data.length === 0) {
        throw new TiktokError(
          'Media TikTok tidak ditemukan. Pastikan video bersifat publik.',
          404,
        );
      }

      return res.json({
        status: true,
        data,
        metadata: {
          username:
            info.author && info.author.unique_id
              ? info.author.unique_id
              : null,
          nickname:
            info.author && info.author.nickname
              ? info.author.nickname
              : null,
          title: info.title || info.content_desc || null,
          cover:
            absoluteMediaUrl(info.origin_cover || info.cover) || null,
          duration: typeof info.duration === 'number' ? info.duration : null,
          music:
            info.music_info && info.music_info.title
              ? info.music_info.title
              : null,
        },
      });
    } catch (err) {
      const status = err.status || 502;
      logger.error('TIKTOK', `Download gagal: ${err.message}`);
      return res.status(status).json({
        status: false,
        message:
          err.status && err.status < 500
            ? err.message
            : 'Gagal mengambil media TikTok. Coba lagi beberapa saat.',
      });
    }
  },

  // GET /api/tiktok/file?url=...&filename=...&key=...
  // Proksi media agar bisa diunduh dari browser.
  file: async (req, res) => {
    try {
      const raw = String(req.query.url || '').trim();
      let parsed;
      try {
        parsed = new URL(raw);
      } catch (_) {
        throw new TiktokError('URL media tidak valid.');
      }

      if (!/^https?:$/.test(parsed.protocol) || !isAllowedMediaHost(parsed.hostname)) {
        throw new TiktokError('URL media tidak diizinkan.');
      }

      const ext = /\.(mp4|jpe?g|png|webp)$/i.exec(parsed.pathname);
      const fallbackExt = ext ? ext[1].toLowerCase() : 'mp4';
      const fileName = sanitizeFileName(
        req.query.filename,
        `tiktok_${Date.now()}.${fallbackExt}`,
      );

      const upstream = await axios.get(parsed.toString(), {
        headers: {
          'User-Agent': UA,
          Referer: 'https://www.tikwm.com/',
        },
        timeout: 60000,
        responseType: 'stream',
        maxRedirects: 5,
        validateStatus: (status) => status >= 200 && status < 400,
      });

      const contentType = String(upstream.headers['content-type'] || '');
      const safeType = /^(video|image)\//i.test(contentType)
        ? contentType
        : /\.mp4$/i.test(parsed.pathname)
          ? 'video/mp4'
          : 'image/jpeg';

      res.setHeader('Content-Type', safeType);
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('Access-Control-Allow-Origin', '*');

      upstream.data.pipe(res);
      upstream.data.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.end();
        }
      });
    } catch (err) {
      const status = err.status || 502;
      logger.error('TIKTOK', `Proxy media gagal: ${err.message}`);
      return res.status(status).json({
        status: false,
        message:
          err.status && err.status < 500
            ? err.message
            : 'Media tidak dapat diunduh saat ini.',
      });
    }
  },
};

module.exports = tiktokController;

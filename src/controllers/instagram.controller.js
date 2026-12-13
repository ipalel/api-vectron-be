const axios = require('axios');
const logger = require('../utils/logger');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const IG_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
  'instagr.am',
  'www.instagr.am',
]);

const SHARE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 ' +
  'Mobile/15E148 Safari/604.1';

class InstagramError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function buildTarget(type, code) {
  const normalized = type.toLowerCase() === 'reels'
    ? 'reel'
    : type.toLowerCase();
  return {
    code,
    canonicalUrl: `https://www.instagram.com/${normalized}/${code}/`,
  };
}

async function resolveShareUrl(raw) {
  try {
    const res = await axios.get(raw, {
      headers: {
        'User-Agent': SHARE_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      timeout: 20000,
      maxRedirects: 0,
      validateStatus: (status) => status >= 200 && status < 400,
    });

    const location = res.headers && res.headers.location;
    if (location) {
      const absolute = new URL(location, raw).toString();
      const match = absolute.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
      if (match) return buildTarget(match[1], match[2]);
    }
  } catch (err) {
    if (err.response && err.response.headers && err.response.headers.location) {
      const absolute = new URL(err.response.headers.location, raw).toString();
      const match = absolute.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
      if (match) return buildTarget(match[1], match[2]);
    }
  }

  throw new InstagramError(
    'Link share tidak dapat dibuka. Pastikan post/reel masih publik, ' +
      'atau buka post lalu salin URL dari address bar.',
    422,
  );
}

async function parseInstagramUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new InstagramError('URL Instagram tidak boleh kosong.');

  let parsed;
  try {
    parsed = new URL(raw);
  } catch (_) {
    throw new InstagramError('Format URL Instagram tidak valid.');
  }

  if (!IG_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new InstagramError('URL harus berasal dari instagram.com.');
  }

  const match = parsed.pathname.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  if (!match) {
    if (parsed.pathname.startsWith('/share/')) {
      return resolveShareUrl(raw);
    }
    throw new InstagramError(
      'URL tidak dikenali. Gunakan link post, reel, atau IGTV Instagram.',
    );
  }

  return buildTarget(match[1], match[2]);
}

function findMediaNode(html, code) {
  const blocks = [
    ...String(html).matchAll(
      /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g,
    ),
  ];

  for (const block of blocks) {
    let data;
    try {
      data = JSON.parse(block[1]);
    } catch (_) {
      continue;
    }

    const stack = [data];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;

      if (!Array.isArray(node)) {
        const nodeCode = typeof node.code === 'string' ? node.code : '';
        const hasMedia =
          node.image_versions2 || node.video_versions || node.carousel_media;
        if (nodeCode.toLowerCase() === code.toLowerCase() && hasMedia) {
          return node;
        }
      }

      for (const key of Object.keys(node)) {
        const value = node[key];
        if (value && typeof value === 'object') stack.push(value);
      }
    }
  }

  return null;
}

async function fetchHtml(url) {
  const headers = {
    'User-Agent': UA,
    'Accept-Language': 'en-US,en;q=0.9',
  };

  // Coba langsung ke Instagram lebih dulu.
  try {
    const res = await axios.get(url, {
      headers,
      timeout: 20000,
      responseType: 'text',
      maxRedirects: 5,
      validateStatus: (status) => status >= 200 && status < 400,
    });
    if (typeof res.data === 'string' && res.data.length > 0) {
      const code = (url.match(/\/(p|reel|tv)\/([A-Za-z0-9_-]+)/i) || [])[2];
      if (code && findMediaNode(res.data, code)) return res.data;
    }
  } catch (_) {
    // Lanjut ke reader sebagai fallback.
  }

  // Fallback: Jina Reader merender halaman dari jaringan mereka.
  const readerUrl = `https://r.jina.ai/${url}`;
  const res = await axios.get(readerUrl, {
    headers: {
      ...headers,
      Accept: 'text/html',
      'X-Return-Format': 'html',
    },
    timeout: 40000,
    responseType: 'text',
    maxRedirects: 5,
    validateStatus: (status) => status >= 200 && status < 400,
  });

  return res.data;
}

function pickImage(media) {
  const candidates = media && media.image_versions2
    ? media.image_versions2.candidates
    : null;
  if (Array.isArray(candidates) && candidates.length > 0) {
    return candidates[0].url || null;
  }
  if (media && typeof media.display_uri === 'string') return media.display_uri;
  return null;
}

function pickVideo(versions) {
  if (!Array.isArray(versions) || versions.length === 0) return null;
  return versions[0].url || null;
}

function toMediaItem(media) {
  if (!media || typeof media !== 'object') return null;

  const videoUrl = pickVideo(media.video_versions);
  if (videoUrl) {
    return {
      type: 'video',
      url: videoUrl,
      thumbnail: pickImage(media),
    };
  }

  const imageUrl = pickImage(media);
  if (imageUrl) {
    return { type: 'image', url: imageUrl };
  }

  return null;
}

function normalizeMedia(node) {
  const list =
    Array.isArray(node.carousel_media) && node.carousel_media.length > 0
      ? node.carousel_media
      : [node];

  return list.map(toMediaItem).filter(Boolean);
}

const instagramController = {
  // GET /api/instagram/download?url=...&key=...
  download: async (req, res) => {
    try {
      const target = await parseInstagramUrl(req.query.url);
      const html = await fetchHtml(target.canonicalUrl);
      const node = findMediaNode(html, target.code);

      if (!node) {
        throw new InstagramError(
          'Media tidak ditemukan. Pastikan post/reel bersifat publik dan URL masih valid.',
          404,
        );
      }

      const data = normalizeMedia(node);
      if (data.length === 0) {
        throw new InstagramError('Media tidak dapat diekstrak dari post ini.', 422);
      }

      return res.json({
        status: true,
        data,
        metadata: {
          username: node.user && node.user.username ? node.user.username : null,
          caption: node.caption && node.caption.text ? node.caption.text : null,
        },
      });
    } catch (err) {
      const status = err.status || 502;
      logger.error('INSTAGRAM', `Download gagal: ${err.message}`);
      return res.status(status).json({
        status: false,
        message:
          err.status && err.status < 500
            ? err.message
            : 'Gagal mengambil media Instagram. Coba lagi beberapa saat.',
      });
    }
  },
};

module.exports = instagramController;

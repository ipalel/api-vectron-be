const axios = require('axios');
const { domainToASCII, domainToUnicode } = require('url');
const logger = require('../utils/logger');

const MAX_DOMAIN_LENGTH = 253;

/**
 * Bersihkan input domain (boleh berupa URL) dan validasi label-labelnya.
 * Mengembalikan domain huruf kecil tanpa protokol/path, atau null bila tidak valid.
 */
function normalizeDomain(raw) {
  let domain = String(raw || '').trim().toLowerCase();
  if (!domain) return null;

  // Terima input berupa URL penuh.
  domain = domain.replace(/^[a-z]+:\/\//, '');
  domain = domain.split('/')[0].split('?')[0].split('#')[0];
  domain = domain.split('@').pop();
  domain = domain.split(':')[0]; // buang port
  domain = domain.replace(/\.+$/, '');

  if (!domain || domain.length > MAX_DOMAIN_LENGTH) return null;

  const labels = domain.split('.');
  if (labels.length < 2) return null;

  for (const label of labels) {
    if (!label || label.length > 63) return null;
    if (label.startsWith('-') || label.endsWith('-')) return null;
    if (!/^[a-z0-9\u00a1-\uffff-]+$/i.test(label)) return null;
  }

  // TLD minimal harus punya huruf (menolak "1.2" dsb.).
  if (!/[a-z\u00a1-\uffff]/i.test(labels[labels.length - 1])) return null;

  return domain;
}

async function resolveDoh(name, type) {
  const providers = [
    {
      url: `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
      headers: {},
    },
    {
      url: `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
      headers: { accept: 'application/dns-json' },
    },
  ];

  let lastError = null;
  for (const provider of providers) {
    try {
      const res = await axios.get(provider.url, {
        headers: provider.headers,
        timeout: 8000,
      });
      if (res.data && typeof res.data.Status === 'number') {
        return res.data;
      }
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('DNS lookup gagal');
}

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : value;
}

function normalizeSubdomain(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^\*\./, '')
    .replace(/\.+$/, '');
}

async function fetchFromSubdomainCenter(domain) {
  const res = await axios.get('https://api.subdomain.center/', {
    params: { domain },
    timeout: 25000,
  });
  if (!Array.isArray(res.data)) throw new Error('Respons subdomain.center tidak valid');
  return res.data.map(String);
}

async function fetchFromHackertarget(domain) {
  const res = await axios.get('https://api.hackertarget.com/hostsearch/', {
    params: { q: domain },
    timeout: 15000,
    responseType: 'text',
    transformResponse: [(data) => data],
  });
  const text = String(res.data || '').trim();
  if (!text) return [];
  // API membalas pesan error dalam bentuk teks biasa.
  if (/error|exceeded|invalid|no records/i.test(text) && !text.includes(',')) {
    throw new Error(`Hackertarget: ${text.slice(0, 120)}`);
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.split(',')[0])
    .filter(Boolean);
}

async function fetchFromCrtSh(domain) {
  const res = await axios.get('https://crt.sh/', {
    params: { q: `%.${domain}`, output: 'json' },
    timeout: 25000,
    responseType: 'text',
    transformResponse: [(data) => data],
  });
  const body = String(res.data || '').trim();
  if (!body || !body.startsWith('[')) {
    throw new Error('Respons crt.sh tidak valid');
  }
  const rows = JSON.parse(body);
  const names = [];
  for (const row of rows) {
    String(row && row.name_value ? row.name_value : '')
      .split(/\r?\n/)
      .forEach((name) => names.push(name));
  }
  return names;
}

const domainController = {
  // GET /api/domain/dns?domain=...&key=...
  // Bentuk respons disamakan dengan API lama agar parsing di app tetap sama.
  dns: async (req, res) => {
    const unicodeInput = normalizeDomain(req.query.domain);
    if (!unicodeInput) {
      return res.status(400).json({
        status: false,
        message: 'Domain tidak valid.',
      });
    }

    const ascii = domainToASCII(unicodeInput);
    if (!ascii) {
      return res.status(400).json({
        status: false,
        message: 'Domain tidak valid.',
      });
    }

    try {
      const [nsResp, soaResp, aResp] = await Promise.all([
        resolveDoh(ascii, 'NS').catch(() => null),
        resolveDoh(ascii, 'SOA').catch(() => null),
        resolveDoh(ascii, 'A').catch(() => null),
      ]);

      if (!nsResp && !soaResp && !aResp) {
        return res.status(502).json({
          status: false,
          message: 'Gagal mengambil data DNS.',
        });
      }

      const nsAnswer = (nsResp && Array.isArray(nsResp.Answer) ? nsResp.Answer : [])
        .filter((a) => a && a.type === 2 && typeof a.data === 'string')
        .map((a) => ({ record: { target: a.data } }));

      let soaAnswer = null;
      const soaData = (soaResp && Array.isArray(soaResp.Answer) ? soaResp.Answer : [])
        .find((a) => a && a.type === 6 && typeof a.data === 'string');
      if (soaData) {
        const parts = soaData.data.trim().split(/\s+/);
        if (parts.length >= 7) {
          soaAnswer = [
            {
              record: {
                host: parts[0],
                admin: parts[1],
                serial: toNumber(parts[2]),
                refresh: toNumber(parts[3]),
                retry: toNumber(parts[4]),
                expire: toNumber(parts[5]),
                minimum: toNumber(parts[6]),
              },
            },
          ];
        }
      }

      const aAnswer = (aResp && Array.isArray(aResp.Answer) ? aResp.Answer : [])
        .filter((a) => a && a.type === 1 && typeof a.data === 'string')
        .map((a) => ({ record: { data: a.data } }));

      const data = {
        unicodeDomain: domainToUnicode(ascii) || unicodeInput,
        punycodeDomain: ascii,
        records: {
          ns: { response: { answer: nsAnswer.length ? nsAnswer : null } },
          soa: { response: { answer: soaAnswer } },
          a: {
            query: {
              server: {
                ip: '8.8.8.8',
              },
            },
            response: { answer: aAnswer.length ? aAnswer : null },
          },
        },
      };

      return res.json({ status: true, data });
    } catch (err) {
      logger.error('DOMAIN', `DNS gagal untuk ${ascii}: ${err.message}`);
      return res.status(502).json({
        status: false,
        message: 'Gagal mengambil data DNS.',
      });
    }
  },

  // GET /api/domain/subdomains?domain=...&key=...
  // Sumber: subdomain.center -> Hackertarget -> crt.sh (fallback berurutan).
  subdomains: async (req, res) => {
    const unicodeInput = normalizeDomain(req.query.domain);
    const ascii = unicodeInput ? domainToASCII(unicodeInput) : null;
    if (!unicodeInput || !ascii) {
      return res.status(400).json({
        status: false,
        message: 'Domain tidak valid.',
      });
    }

    const providers = [
      ['subdomain.center', fetchFromSubdomainCenter],
      ['hackertarget', fetchFromHackertarget],
      ['crt.sh', fetchFromCrtSh],
    ];

    let anySucceeded = false;
    let collected = [];

    for (const [name, provider] of providers) {
      try {
        const raw = await provider(ascii);
        anySucceeded = true;

        const cleaned = new Set();
        for (const item of raw) {
          const host = normalizeSubdomain(item);
          if (!host) continue;
          if (host === ascii) continue;
          if (!host.endsWith(`.${ascii}`)) continue;
          cleaned.add(host);
        }

        if (cleaned.size > 0) {
          collected = Array.from(cleaned);
          break;
        }
      } catch (err) {
        logger.warn('DOMAIN', `Subdomain ${name} gagal untuk ${ascii}: ${err.message}`);
      }
    }

    if (!anySucceeded) {
      return res.status(502).json({
        status: false,
        message: 'Gagal mengambil data subdomain.',
      });
    }

    collected.sort();
    return res.json({ status: true, data: collected });
  },
};

module.exports = domainController;

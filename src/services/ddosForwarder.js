const axios = require('axios');
const { DDOS_SERVER_URL, DDOS_SERVER_TOKEN } = require('../config/constants');

function getHeaders() {
  return {
    Authorization: `Bearer ${DDOS_SERVER_TOKEN}`,
    'Content-Type': 'application/json',
  };
}

/**
 * Engine ddosapi membaca API key dari field `key` (query untuk GET, body
 * untuk POST), bukan dari header Authorization. Request dari aplikasi juga
 * membawa `key` milik session user; kalau diteruskan apa adanya, engine akan
 * menganggap session key itu sebagai API key dan membalas
 * "401 Invalid API key" / "API key is required".
 *
 * Karena itu key milik client dibuang lalu diganti dengan token server.
 */
function withEngineKey(payload) {
  const data = { ...(payload || {}) };
  delete data.key;
  data.key = DDOS_SERVER_TOKEN;
  return data;
}

/**
 * Proxy GET request ke ddosapi
 */
const ENGINE_PATHS = {
  '/api/ddos/vps/list': '/api/vps/list',
  '/api/ddos/vps/start': '/api/vps/start',
  '/api/ddos/vps/stop': '/api/vps/stop',
  '/api/ddos/url/start': '/api/vps/url/start',
  '/api/ddos/url/stop': '/api/vps/url/stop',
  '/api/ddos/combo/start': '/api/vps/combo/start',
  '/api/ddos/combo/stop': '/api/vps/combo/stop',
  '/api/ddos/find-origin': '/api/vps/find-origin',
  '/api/ddos/status': '/api/vps/status',
  '/api/ddos/panel/start': '/api/vps/panel/start',
  '/api/ddos/panel/stop': '/api/vps/panel/stop',
};

function resolveEnginePath(endpoint) {
  if (Object.prototype.hasOwnProperty.call(ENGINE_PATHS, endpoint)) {
    return ENGINE_PATHS[endpoint];
  }
  return endpoint.replace('/api/ddos', '/api/vps');
}

/**
 * Proxy GET request ke ddosapi
 */
async function forwardGet(endpoint, params) {
  try {
    const res = await axios.get(`${DDOS_SERVER_URL}${resolveEnginePath(endpoint)}`, {
      headers: getHeaders(),
      params: withEngineKey(params),
      timeout: 15000,
    });
    return { status: res.status, data: res.data };
  } catch (err) {
    if (err.response) {
      return { status: err.response.status, data: err.response.data };
    }
    throw err;
  }
}

/**
 * Proxy POST request ke ddosapi
 */
async function forwardPost(endpoint, body) {
  try {
    const res = await axios.post(`${DDOS_SERVER_URL}${resolveEnginePath(endpoint)}`, withEngineKey(body), {
      headers: getHeaders(),
      timeout: 15000,
    });
    return { status: res.status, data: res.data };
  } catch (err) {
    if (err.response) {
      return { status: err.response.status, data: err.response.data };
    }
    throw err;
  }
}

module.exports = { forwardGet, forwardPost };

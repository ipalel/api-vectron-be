const axios = require('axios');
const { DDOS_SERVER_URL, DDOS_SERVER_TOKEN } = require('../config/constants');

function getHeaders() {
  return {
    Authorization: `Bearer ${DDOS_SERVER_TOKEN}`,
    'Content-Type': 'application/json',
  };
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
      params,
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
    const res = await axios.post(`${DDOS_SERVER_URL}${resolveEnginePath(endpoint)}`, body, {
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

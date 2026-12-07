const express = require('express');
const router = express.Router();
const { forwardGet, forwardPost } = require('../services/ddosForwarder');
const { activeKeys } = require('../middlewares/authMiddleware');
const { addActivityLog } = require('../services/activityLogService');

// Helper to extract username from optional key (for logging)
function getUserFromKey(req) {
  const key = req.body?.key || req.query?.key;
  if (key && activeKeys[key]) return activeKeys[key].username;
  return null;
}

// ── PANEL ──
router.post('/panel/start', async (req, res) => {
  try {
    const result = await forwardPost('/api/ddos/panel/start', req.body);
    const user = getUserFromKey(req);
    if (user) addActivityLog(user, 'DDoS Panel', { ...req.body, mode: 'panel' });
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

router.post('/panel/stop', async (req, res) => {
  try {
    const result = await forwardPost('/api/ddos/panel/stop', req.body);
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

router.get('/panel/status', async (req, res) => {
  try {
    const result = await forwardGet('/api/ddos/panel/status', req.query);
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

// ── VPS ──
router.post('/vps/start', async (req, res) => {
  try {
    const result = await forwardPost('/api/ddos/vps/start', req.body);
    const user = getUserFromKey(req);
    if (user) addActivityLog(user, 'DDoS VPS', { ...req.body, mode: 'vps' });
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

router.post('/vps/stop', async (req, res) => {
  try {
    const result = await forwardPost('/api/ddos/vps/stop', req.body);
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

router.get('/vps/status', async (req, res) => {
  try {
    const result = await forwardGet('/api/ddos/vps/status', req.query);
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

router.get('/vps/list', async (req, res) => {
  try {
    const result = await forwardGet('/api/ddos/vps/list', req.query);
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

// ── URL ──
router.post('/url/start', async (req, res) => {
  try {
    const result = await forwardPost('/api/ddos/url/start', req.body);
    const user = getUserFromKey(req);
    if (user) addActivityLog(user, 'DDoS URL', { ...req.body, mode: 'url' });
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

router.post('/url/stop', async (req, res) => {
  try {
    const result = await forwardPost('/api/ddos/url/stop', req.body);
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

// ── COMBO ──
router.post('/combo/start', async (req, res) => {
  try {
    const result = await forwardPost('/api/ddos/combo/start', req.body);
    const user = getUserFromKey(req);
    if (user) addActivityLog(user, 'DDoS Combo', { ...req.body, mode: 'combo' });
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

router.post('/combo/stop', async (req, res) => {
  try {
    const result = await forwardPost('/api/ddos/combo/stop', req.body);
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

// ── FIND ORIGIN ──
router.post('/find-origin', async (req, res) => {
  try {
    const result = await forwardPost('/api/ddos/find-origin', req.body);
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

// ── GLOBAL STATUS ──
router.get('/status', async (req, res) => {
  try {
    const result = await forwardGet('/api/ddos/status', req.query);
    return res.status(result.status).json(result.data);
  } catch (err) {
    return res.status(502).json({ success: false, message: 'ddosapi unreachable: ' + err.message });
  }
});

module.exports = router;

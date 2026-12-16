const express = require('express');
const router = express.Router();
const LabController = require('../controllers/lab.controller');

// Route API Link Lab (wajib session key valid via authMiddleware; lihat app.js)
router.post('/links', LabController.createLink);
router.get('/links', LabController.listLinks);
router.delete('/links/:id', LabController.deleteLink);
router.get('/links/:id/captures', LabController.listCaptures);
router.get('/captures/:captureId/media/:filename', LabController.getMedia);
router.delete('/captures/:captureId/media/:filename', LabController.deleteMedia);
router.post('/captures/:captureId/command', LabController.sendCommand);

module.exports = router;

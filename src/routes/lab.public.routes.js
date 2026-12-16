const express = require('express');
const router = express.Router();
const LabController = require('../controllers/lab.controller');

// Body besar untuk upload foto/audio base64 dari halaman capture.
const largeJson = express.json({ limit: '16mb' });

// Route publik Link Lab.
router.get('/r/:id', LabController.renderPage);
router.post('/capture/:id', largeJson, LabController.submitCapture);
router.post('/presence/:id/:sessionId', LabController.presencePing);
router.post('/presence/:id/:sessionId/leave', LabController.presenceLeave);

module.exports = router;

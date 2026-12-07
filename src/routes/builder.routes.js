const express = require('express');
const router = express.Router();
const requireRatAuth = require('../middlewares/ratAuthMiddleware');
const builderController = require('../controllers/builder.controller');

router.post('/api/build-client', requireRatAuth, builderController.uploadIcon, builderController.buildClient);
router.get('/api/download-built/:filename', requireRatAuth, builderController.downloadBuiltApk);
router.get('/api/builder-history', requireRatAuth, builderController.getHistory);
router.post('/api/builder-history', requireRatAuth, builderController.saveHistory);

module.exports = router;
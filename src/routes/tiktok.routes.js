const express = require('express');
const router = express.Router();
const authMiddleware = require('../middlewares/authMiddleware');
const tiktokController = require('../controllers/tiktok.controller');

router.get('/download', authMiddleware, tiktokController.download);
router.get('/file', authMiddleware, tiktokController.file);

module.exports = router;

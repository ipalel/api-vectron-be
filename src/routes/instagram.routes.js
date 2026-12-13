const express = require('express');
const router = express.Router();
const authMiddleware = require('../middlewares/authMiddleware');
const instagramController = require('../controllers/instagram.controller');

router.get('/download', authMiddleware, instagramController.download);
router.get('/file', authMiddleware, instagramController.file);

module.exports = router;

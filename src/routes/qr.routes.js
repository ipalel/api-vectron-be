const express = require('express');
const router = express.Router();
const authMiddleware = require('../middlewares/authMiddleware');
const qrController = require('../controllers/qr.controller');

router.get('/', authMiddleware, qrController.generate);

module.exports = router;

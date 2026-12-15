const express = require('express');
const router = express.Router();
const authMiddleware = require('../middlewares/authMiddleware');
const domainController = require('../controllers/domain.controller');

router.get('/dns', authMiddleware, domainController.dns);
router.get('/subdomains', authMiddleware, domainController.subdomains);

module.exports = router;

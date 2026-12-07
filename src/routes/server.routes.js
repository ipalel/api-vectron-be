const express = require('express');
const router = express.Router();
const serverController = require('../controllers/server.controller');

router.get('/ping', serverController.ping);

module.exports = router;

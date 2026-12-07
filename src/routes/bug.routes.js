const express = require('express');
const router = express.Router();
const bugController = require('../controllers/bug.controller');

router.get('/sendBug', bugController.sendBug);

module.exports = router;

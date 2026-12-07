const express = require('express');
const router = express.Router();
const senderController = require('../controllers/sender.controller');

router.get('/getSenderStats', senderController.getSenderStats);
router.get('/mySender', senderController.mySender);
router.get('/getPairing', senderController.getPairing);
router.get('/deleteSender', senderController.deleteSender);
router.post('/deleteSender', senderController.deleteSender);

module.exports = router;

const express = require('express');
const router = express.Router();
const chatController = require('../controllers/chat.controller');

// Chat Routes
router.get('/chatMessages', chatController.getMessages);
router.post('/chatMessages', chatController.getMessages);

router.get('/sendChatMessage', chatController.sendMessage);
router.post('/sendChatMessage', chatController.sendMessage);

router.get('/deleteChatMessage', chatController.deleteMessage);
router.post('/deleteChatMessage', chatController.deleteMessage);

router.get('/clearChatMessages', chatController.clearMessages);
router.post('/clearChatMessages', chatController.clearMessages);

module.exports = router;

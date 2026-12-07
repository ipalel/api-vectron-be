const express = require('express');
const router = express.Router();

const authRoutes = require('./auth.routes');
const userRoutes = require('./user.routes');
const serverRoutes = require('./server.routes');
const senderRoutes = require('./sender.routes');
const bugRoutes = require('./bug.routes');
const activityRoutes = require('./activity.routes');
const chatRoutes = require('./chat.routes');

router.use('/', authRoutes);
router.use('/', userRoutes);
router.use('/', serverRoutes);
router.use('/', senderRoutes);
router.use('/', bugRoutes);
router.use('/', activityRoutes);
router.use('/', chatRoutes);

module.exports = router;

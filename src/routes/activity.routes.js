const express = require('express');
const router = express.Router();
const activityController = require('../controllers/activity.controller');

router.get('/getMyActivity', activityController.getMyActivity);

module.exports = router;

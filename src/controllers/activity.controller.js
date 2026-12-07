const { activeKeys, getUserLogs } = require('../services/database.service');
const logger = require('../utils/logger');

const activityController = {
  // GET /getMyActivity
  getMyActivity: (req, res) => {
    const { key } = req.query;
    const keyInfo = activeKeys[key];
    if (!keyInfo) return res.status(401).json({ valid: false, message: "Invalid session key" });

    try {
      const logs = getUserLogs(keyInfo.username);
      logs.sort((a, b) => b.timestamp - a.timestamp);
      return res.json({ valid: true, activities: logs });
    } catch (err) {
      logger.error('ACTIVITY', `Failed to fetch activity logs for '${keyInfo.username}': ${err.message}`);
      return res.status(500).json({ valid: false, message: "Gagal mengambil log" });
    }
  }
};

module.exports = activityController;

const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');

router.get('/validate', authController.validate);
router.post('/validate', authController.validate);
router.get('/myInfo', authController.myInfo);
router.post('/myInfo', authController.myInfo);
router.get('/logout', authController.logout);
router.post('/logout', authController.logout);
router.get('/changepass', authController.changePass);
router.post('/changepass', authController.changePass);

module.exports = router;

const express = require('express');
const router = express.Router();
const userController = require('../controllers/user.controller');

router.get('/listUsers', userController.listUsers);
router.get('/userAdd', userController.userAdd);
router.post('/userAdd', userController.userAdd);
router.get('/editUser', userController.editUser);
router.post('/editUser', userController.editUser);
router.get('/deleteUser', userController.deleteUser);
router.post('/deleteUser', userController.deleteUser);

module.exports = router;

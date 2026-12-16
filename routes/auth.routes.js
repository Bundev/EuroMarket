
const express = require('express');
const router = express.Router();

const authController = require('../controllers/auth.controller');
const protection = require('../services/authSecurity').getAuthSecurity();
const csrf = require('../middleware/contactCsrf');

router.get('/register', authController.registerPage);
router.post('/register', csrf, protection.register, authController.register);

const security=require('../controllers/accountSecurity.controller');
router.get(['/password-recovery','/password-reset','/login/second-factor'],security.form);
router.post('/password-recovery',csrf,security.sendReset);
router.post('/password-reset',csrf,security.reset);
router.post('/login/second-factor',csrf,security.secondFactor);
router.get('/login', authController.loginPage);
router.post('/login', csrf, protection.login, authController.login);

router.post('/logout', csrf, authController.logout);

module.exports = router;

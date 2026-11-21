const router = require('express').Router();
const protection = require('../services/authSecurity').getAuthSecurity();
// Budgets are checked before session storage and pageContext DB queries.
const csrf = require('./contactCsrf');
const locale = require('./locale');
const bindLocale = (req, res, next) => {
    locale.bind(req, res);
    next();
};
router.post('/login', bindLocale, csrf, protection.login);
router.post('/register', bindLocale, csrf, protection.register);
module.exports = router;

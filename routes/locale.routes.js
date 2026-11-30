const router = require('express').Router();
const csrf = require('../middleware/contactCsrf');
const { valid, prefix, safeReturn } = require('../services/i18n');
const db = require('../config/db');
const { remember, adminPath } = require('../middleware/locale');

router.post('/locale', csrf, async (req,res) => {
    const { language, return_to } = req.body || {};
    const target = safeReturn(return_to);
    const isAdmin = adminPath(target);
    if (!valid(language) || !req.marketSettings[isAdmin?'admin':'public'].includes(language)) return res.sendStatus(400);
    if (isAdmin) {
        if (req.session.user?.role !== 'admin') return res.sendStatus(403);
        req.session.adminLocale = language;
        remember(req,res,language,true);
        return res.redirect(303,target);
    }
    if (req.session.user) await db.execute('UPDATE users SET preferred_locale=? WHERE id=? AND status=\'active\'', [language,req.session.user.id]);
    req.session.locale = language;
    delete req.session.localeOverride;
    remember(req,res,language);
    res.redirect(303,prefix(language,target));
});

module.exports = router;

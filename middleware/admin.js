const { translate } = require('../services/i18n');
const logError = require('../services/logError');
const db = require('../config/db');

async function checkAdmin(req, res, next, includeCounters) {
    res.set('Cache-Control', 'no-store');
    if (!req.session.user) return res.redirect('/login');
    try {
        const [rows] = await db.execute(
            "SELECT id, name FROM users WHERE id = ? AND role = 'admin' AND status = 'active'",
            [req.session.user.id]
        );
        if (!rows.length) return res.status(403).send(res.locals.tr?.('forbidden') || 'Доступ запрещён.');
        if(process.env.ADMIN_TOTP_REQUIRED==='1'&&(!req.session.securityMfa||!await require('../services/accountSecurity').enabled()))
            return res.status(403).send(res.locals.tr?.('securityAdminMfa')||translate('ru','securityAdminMfa'));
        res.locals.admin = rows[0];
        if (includeCounters && req.method === 'GET') {
            res.locals.adminCounts = await require('../models/admin.model').counters();
        }
        next();
    } catch (error) {
        logError('Ошибка проверки администратора:', error);
        res.status(503).send((res.locals?.tr?.('tryLater') ?? translate('ru', 'tryLater')));
    }
}
const requireAdmin = (req,res,next) => checkAdmin(req,res,next,true);
requireAdmin.withoutCounters = (req,res,next) => checkAdmin(req,res,next,false);

module.exports = requireAdmin;

const router = require('express').Router();
const requireAuth = require('../middleware/auth');
const csrf = require('../middleware/contactCsrf');
const { createPhoneLimiter } = require('../middleware/phoneRateLimit');
const controller = require('../controllers/referral.controller');
const attribution = require('../services/registrationAttribution');

router.get('/referrals', requireAuth, controller.page);
router.post('/referrals/code', requireAuth, csrf,
    createPhoneLimiter({ limit: 10, keyFor: req => String(req.session.user.id) }), controller.issue);

router.post('/api/registration-attribution', csrf, createPhoneLimiter({
    limit: 60, windowMs: 60000, keyFor: req => req.ip || req.socket.remoteAddress
}), (req, res, next) => {
    const origin = req.get('Origin');
    if (req.get('Sec-Fetch-Site') === 'cross-site') return res.sendStatus(403);
    if (origin && origin !== res.locals.publicOrigin && origin !== req.protocol + '://' + req.get('Host')) {
        return res.sendStatus(403);
    }
    if (process.env.NODE_ENV === 'test' && process.env.ANALYTICS_TEST_TRACKING !== '1') return res.sendStatus(204);
    return attribution.consent(req, res).catch(next);
});

module.exports = router;

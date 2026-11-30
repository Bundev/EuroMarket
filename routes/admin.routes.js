const { translate } = require('../services/i18n');
const logError = require('../services/logError');
const router = require('express').Router();
const controller = require('../controllers/admin.controller');
const backups = require('../controllers/databaseBackup.controller');
const reviews = require('../controllers/review.controller');
const listingModeration = require('../controllers/listingModeration.controller');
const disputes = require('../controllers/dispute.controller');
const trust = require('../controllers/sellerTrust.controller');
const reports = require('../controllers/adminReports.controller');
const marketSettings = require('../controllers/marketSettings.controller');
const delivery = require('../controllers/deliveryCarrier.controller');
const categories = require('../controllers/adminCategory.controller');
const translations = require('../controllers/translation.controller');
const requireAdmin = require('../middleware/admin');
const requireAuth = require('../middleware/auth');
const csrf = require('../middleware/contactCsrf');
const { createPhoneLimiter } = require('../middleware/phoneRateLimit');
const handle = fn => async (req, res, next) => {
    try { await fn(req, res, next); }
    catch (error) {
        if ([400, 403, 404, 409].includes(error.status)) {
            const label = res.locals.tr?.(error.message);
            return res.status(error.status).send(label && label !== error.message ? label : res.locals.uiText?.(error.message) ?? error.message);
        }
        if (['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT','ER_CHECKREAD'].includes(error.code)) {
            return res.status(409).send(res.locals.tr?.('dataChangedReviewAgain') ?? 'Данные изменились. Обновите страницу и повторите проверку.');
        }
        logError('Ошибка модерации:', error);
        res.status(500).send((res.locals?.tr?.('reloadAndRetry') ?? translate('ru', 'reloadAndRetry')));
    }
};
router.use('/admin', (req, res, next) => req.method === 'POST' ? csrf(req, res, next) : next(), requireAdmin);
router.get('/admin', handle(controller.page));
router.get('/admin/backups',backups.handle(backups.page));
router.use('/admin/backups',backups.permitted);
router.get('/admin/backups/:id/status',backups.handle(backups.status));
router.post('/admin/backups/start',backups.handle(backups.start));
router.post('/admin/backups/schedule',backups.handle(backups.schedule));
router.post('/admin/backups/:id/check',backups.handle(backups.check));
for(const [operation,handler] of [['download',backups.download],['delete',backups.remove]]){
    router.post('/admin/backups/:id/'+operation,createPhoneLimiter({limit:8,keyFor:req=>String(req.session.user.id)}),backups.handle(handler));
}
router.get('/admin/market-settings', handle(marketSettings.page));
router.post('/admin/market-settings/countries/:id', handle(marketSettings.country));
router.post('/admin/market-settings/languages', handle(marketSettings.languages));
router.get('/admin/translations', handle(translations.page));
router.post('/admin/translations', handle(translations.save));
router.get('/admin/categories', handle(categories.list));
router.get(['/admin/categories/new','/admin/categories/:id'], handle(categories.editor));
router.post(['/admin/categories','/admin/categories/:id'], handle(categories.save));
router.get('/admin/delivery', handle(delivery.index));
router.get(['/admin/delivery/new','/admin/delivery/:id'], handle(delivery.editor));
router.post(['/admin/delivery','/admin/delivery/:id'], createPhoneLimiter({ limit: 30, keyFor: req => String(req.session.user.id) }), handle(delivery.save));
router.get('/admin/users/:id', handle(controller.user));
router.post('/admin/users/:id/role', createPhoneLimiter({ limit: 20, keyFor: req => String(req.session.user.id) }), handle(controller.changeRole));
router.get('/admin/moderation', handle(listingModeration.queue));
router.get('/admin/moderation/:id', handle(listingModeration.detail));
router.post('/admin/moderation/bulk', handle(listingModeration.bulk));
router.post('/admin/moderation/:id', handle(listingModeration.decide));
router.get('/admin/reviews', handle(reviews.adminPage));
router.get('/admin/reviews/:id/reports', (req, res) => res.redirect(302, '/admin/reports/reviews/' + encodeURIComponent(req.params.id)));
router.get('/admin/reviews/:id', handle(reviews.adminDetail));
router.get('/admin/reports', handle(reports.queue('listing')));
router.get('/admin/reports/reviews', handle(reports.queue('review')));
router.get('/admin/reports/reviews/:id/:author', handle(reports.detail('review')));
router.get('/admin/reports/reviews/:id', handle(reviews.adminComplaints));
router.post('/admin/reports/reviews/:id', handle(reviews.adminChange));
router.get('/admin/reports/:id', handle(reports.detail('listing')));
router.post('/admin/reviews/:id', handle(reviews.adminChange));
router.get('/admin/disputes', handle(disputes.queue));
router.get('/admin/seller-reports', handle(reports.queue('seller')));
router.get('/admin/seller-reports/:id', handle(reports.detail('seller')));
router.post('/admin/seller-reports/:id', handle(trust.decide));
router.post('/admin/disputes/:id', createPhoneLimiter({ limit: 30, keyFor: req => String(req.session.user.id) }), handle(disputes.decide));
for (const section of ['users', 'listings', 'reports', 'logs']) {
    if (section !== 'reports') router.get('/admin/' + section, (req, res, next) => {
        req.params.section = section;
        return handle(controller.page)(req, res, next);
    });
    if (section !== 'logs') {
        router.post('/admin/' + section + '/:id', (req, res, next) => {
            req.params.section = section;
            return handle(controller.change)(req, res, next);
        });
    }
}
router.post('/listings/:id/report', csrf, requireAuth, createPhoneLimiter({ limit: 5, windowMs: 60000, keyFor: req => String(req.session.user.id) }), handle(controller.report));
module.exports = router;

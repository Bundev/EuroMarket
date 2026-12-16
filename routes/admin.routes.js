const { translate } = require('../services/i18n');
const logError = require('../services/logError');
const router = require('express').Router();
const controller = require('../controllers/admin.controller');
const backups = require('../controllers/databaseBackup.controller');
const backupDrive = require('../controllers/backupDrive.controller');
const databaseMigrations = require('../controllers/databaseMigrations.controller');
const listingImport = require('../controllers/listingImport.controller');
const reviews = require('../controllers/review.controller');
const listingModeration = require('../controllers/listingModeration.controller');
const disputes = require('../controllers/dispute.controller');
const trust = require('../controllers/sellerTrust.controller');
const reports = require('../controllers/adminReports.controller');
const marketSettings = require('../controllers/marketSettings.controller');
const seoAdmin = require('../controllers/seoAdmin.controller');
const siteSettings = require('../controllers/siteSettings.controller');
const homeSlider = require('../controllers/homeSlider.controller');
const commercial = require('../controllers/siteCommercialAdmin.controller');
const referralAdmin = require('../controllers/referralAdmin.controller');
const delivery = require('../controllers/deliveryCarrier.controller');
const categories = require('../controllers/adminCategory.controller');
const translations = require('../controllers/translation.controller');
const requireAdmin = require('../middleware/admin');
const antiFraud=require('../controllers/antiFraud.controller');
const listingProtection=require('../controllers/antiFraudListings.admin');
const requireAuth = require('../middleware/auth');
const csrf = require('../middleware/contactCsrf');
const { createPhoneLimiter } = require('../middleware/phoneRateLimit');
const handle = fn => async (req, res, next) => {
    try { await fn(req, res, next); }
    catch (error) {
        if (error.code==='ER_AVIZO_POOL_BUSY') return next(error);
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
router.get('/admin/system/migrations/progress', requireAdmin.withoutCounters, handle(databaseMigrations.progress));
router.use('/admin', (req, res, next) => req.method === 'POST' ? csrf(req, res, next) : next(), requireAdmin);
router.get('/admin', handle(controller.page));
for (const kind of ['advertising','partners']) {
    const withKind = fn => handle((req,res)=>{req.params.kind=kind;return fn(req,res);});
    router.get('/admin/'+kind,withKind(commercial.section));
    router.get('/admin/'+kind+'/requests/:id',withKind(commercial.section));
    router.post('/admin/'+kind+'/requests/:id',withKind(commercial.advance));
}
router.post('/admin/advertising/placement',handle(commercial.savePlacement));
router.post('/admin/advertising/campaign',handle(commercial.campaign));
router.get('/admin/advertising/export/:format',handle(commercial.report));
router.get('/admin/information-pages',handle(commercial.cms));
router.get('/admin/information-pages/preview',handle(commercial.cmsPreview));
router.post('/admin/information-pages',handle(commercial.cmsSave));
router.post('/admin/site-info/image',createPhoneLimiter({limit:10,keyFor:req=>req.session.user.id}),handle(commercial.saveImage));
router.get('/admin/system', (req,res)=>res.redirect('/admin/system/migrations'));
router.get('/admin/system/performance', (req,res)=>{
    res.set('Cache-Control','private, no-store');
    res.render('admin/performance',{data:require('../services/performanceMetrics').report(req.query.period)});
});
const email = require('../controllers/emailVerification.controller');
router.get('/admin/system/email', (req, res) => email.adminPage(req, res));
router.post('/admin/system/email/reminders', email.saveReminders);
router.post('/admin/system/email/:operation', email.adminOperation);
router.post('/admin/users/:id/email/resend', email.adminResend);
router.get('/admin/system/site-settings', handle(siteSettings.page));
router.get('/admin/system/home-slider',handle(homeSlider.page));
router.post('/admin/system/home-slider/slide',createPhoneLimiter({limit:18,keyFor:req=>req.session.user.id}),homeSlider.saveResponse);
router.post('/admin/system/home-slider/action',handle(homeSlider.action));
router.post('/admin/system/home-slider/order',handle(homeSlider.reorder));
router.post('/admin/system/home-slider/settings',handle(homeSlider.configure));
router.post('/admin/system/site-settings', createPhoneLimiter({ limit: 10, keyFor: req => 'branding:' + req.session.user.id }), handle(siteSettings.save));
router.post('/admin/system/site-settings/reset', handle(siteSettings.restore));
router.post('/admin/system/site-settings/history/:id', handle(siteSettings.restore));
router.get('/admin/system/migrations', handle(databaseMigrations.page));
router.post('/admin/system/migrations', createPhoneLimiter({limit:5,keyFor:req=>String(req.session.user.id)}),handle(databaseMigrations.apply));
router.get('/admin/visits/online',handle(require('../controllers/siteVisitAdmin.controller').online));
router.get('/admin/seller-conversion/:format',handle(require('../controllers/sellerConversion.controller').exportReport));
router.get('/admin/catalog-analytics/market', handle(require('../controllers/marketDemand.controller').page));
router.get('/admin/catalog-analytics/:report/:format', handle(require('../controllers/catalogAnalytics.controller').exportReport));
router.get(['/admin/visits/export.csv','/admin/visits/export.xlsx'],handle(require('../controllers/siteVisitAdmin.controller').exportReport));
router.get(['/admin/registrations/export.csv','/admin/registrations/export.xlsx'],handle(referralAdmin.exportRegistrations));
router.get('/admin/referrals', handle(referralAdmin.page));
router.get(['/admin/referrals/export.csv','/admin/referrals/export.xlsx'], handle(referralAdmin.exportProgram));
const referralLimiter = createPhoneLimiter({ limit: 60, keyFor: req => String(req.session.user.id) });
router.post('/admin/referrals/settings', referralLimiter, handle(referralAdmin.settings));
router.post('/admin/referrals/text', referralLimiter, handle(referralAdmin.text));
router.post('/admin/referrals/codes/:id', referralLimiter, handle(referralAdmin.toggle));
router.post('/admin/referrals/invitations/:id', referralLimiter, handle(referralAdmin.review));
router.get('/admin/listing-import',handle(listingImport.adminPage));
router.post('/admin/listing-import',handle(listingImport.adminSave));
router.post('/admin/listing-import/prices',handle(listingImport.adminSavePrices));
router.post('/admin/listing-import/photos',handle(listingImport.adminSavePhotos));
router.use('/admin/backups',backups.permitted);
router.get('/admin/backups',backups.handle(backups.page));
const driveLimiter=createPhoneLimiter({limit:12,keyFor:req=>String(req.session.user.id)});
router.post('/admin/backups/drive/oauth',driveLimiter,backups.handle(backupDrive.connect));
router.get('/admin/backups/drive/oauth/callback',backups.handle(backupDrive.callback));
router.get('/admin/backups/drive/folders',backups.handle(backupDrive.folders));
router.post('/admin/backups/drive/settings/:action',driveLimiter,backups.handle(backupDrive.settings));
router.get('/admin/backups/drive/:id/status',backups.handle(backupDrive.status));
router.post('/admin/backups/drive/:id/:action',driveLimiter,backups.handle(backupDrive.operation));
router.get('/admin/backups/:id/status',backups.handle(backups.status));
router.post('/admin/backups/start',backups.handle(backups.start));
router.post('/admin/backups/schedule',backups.handle(backups.schedule));
const backupLimiter = createPhoneLimiter({limit:8,keyFor:req=>String(req.session.user.id)});
router.post('/admin/backups/:id/retry',backupLimiter,backups.handle(backups.start));
router.get('/admin/backups/recovery/:id/status',backups.handle(backups.recoveryStatus));
router.post('/admin/backups/recovery/upload',backupLimiter,backups.handle(backups.uploadRecovery));
router.post('/admin/backups/recovery/:id',backupLimiter,backups.handle(backups.startRecovery));
router.post('/admin/backups/:id/check',backups.handle(backups.check));
for(const [operation,handler] of [['download',backups.download],['delete',backups.remove]]){
    router.post('/admin/backups/:id/'+operation,createPhoneLimiter({limit:8,keyFor:req=>String(req.session.user.id)}),backups.handle(handler));
}
router.get('/admin/market-settings', handle(marketSettings.page));
router.get('/admin/seo', handle(seoAdmin.page));
router.post('/admin/seo/global', handle(seoAdmin.saveGlobal));
router.post('/admin/seo/page', handle(seoAdmin.savePage));
router.post('/admin/seo/regions', handle(seoAdmin.regionPolicy));
router.post('/admin/seo/template', handle(seoAdmin.saveTemplate));
router.post('/admin/seo/redirect', handle(seoAdmin.saveRedirect));
router.post('/admin/seo/robots', handle(seoAdmin.robots));
router.post('/admin/seo/sitemap', handle(seoAdmin.refreshSitemap));
router.get('/admin/security/anti-fraud',handle(antiFraud.page));
router.get('/admin/security/anti-fraud/events/:id',handle(antiFraud.page));
router.post('/admin/security/anti-fraud/events/:id',handle(antiFraud.decide));
router.post('/admin/security/anti-fraud/events/:id/message',handle(require('../controllers/chatSecurity.admin').showEvidence));
router.post('/admin/security/anti-fraud/settings',handle(antiFraud.settings));
router.post('/admin/security/anti-fraud/users/:id/revoke-sessions',handle(require('../controllers/accountSecurity.controller').adminRevoke));
router.post('/admin/security/anti-fraud/listing-settings',handle(listingProtection.saveSettings));
router.post('/admin/security/anti-fraud/listings/:id/recheck',handle(listingProtection.recheck));
router.post('/admin/seo/console/sitemap', handle(seoAdmin.submitSitemap));
router.post('/admin/seo/console/job', handle(seoAdmin.engineJob));
router.post('/admin/seo/console/settings', handle(seoAdmin.changeEngine));
router.post('/admin/seo/console/connection', handle(seoAdmin.saveConnection));
router.post('/admin/seo/console/google/authorize', handle(seoAdmin.startGoogle));
router.get('/admin/seo/console/google/callback', handle(seoAdmin.finishGoogle));
router.post('/admin/seo/audit', handle(seoAdmin.audit));
router.post('/admin/seo/audit/schedule', handle(seoAdmin.auditSchedule));
router.post('/admin/seo/audit/:id/control', handle(seoAdmin.auditControl));
router.get('/admin/seo/audit/:id/status', handle(seoAdmin.auditStatus));
router.get('/admin/seo/audit.csv', handle(seoAdmin.auditCsv));
router.post('/admin/seo/history/:id/restore', handle(seoAdmin.restore));
router.post('/admin/market-settings/countries/:id', handle(marketSettings.country));
router.post('/admin/market-settings/languages', handle(marketSettings.languages));
router.get('/admin/translations', handle(translations.page));
router.post('/admin/translations', handle(translations.save));
router.post('/admin/translations/automatic', handle(translations.automatic));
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

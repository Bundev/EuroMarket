'use strict';

require('dotenv').config({ quiet: true, debug: false });
const { once } = require('node:events');
const readEnvironment = require('./config/environment');
const logError = require('./services/logError');

async function start() {
    const settings = readEnvironment();
    const backupsAvailable = require('./config/windowsBackups')();
    const trustedProxies = require('./config/trustedProxy');
    const db = require('./config/db');
    const imports = require('./services/listingImport');
    const priceUpdates = require('./services/listingPriceUpdate');
    const photoBatches = require('./services/listingPhotoBatch');
    let sessionMiddleware, server, app;

    try {
        // In production these tables must already exist. The server never runs migrations.
        if (settings.production) {
            await db.query('SELECT session_id, expires, data FROM sessions LIMIT 0');
            await db.query('SELECT key_hash, state_json, expires_at FROM auth_rate_limits LIMIT 0');
            await db.query('SELECT id, reserved_listing_id, purchase_request_key FROM deals LIMIT 0');
            await db.query('SELECT deal_id, event_type, occurred_at FROM deal_events LIMIT 0');
            await db.query('SELECT id, open_deal_id, version FROM deal_disputes LIMIT 0');
            await db.query('SELECT dispute_id, action FROM deal_dispute_entries LIMIT 0');
            await db.query('SELECT dispute_id, position, image_data FROM deal_dispute_images LIMIT 0');
            await db.query('SELECT deal_id, rating, hidden_at FROM reviews LIMIT 0');
            await db.query('SELECT deal_id, resolved_at FROM review_reports LIMIT 0');
            await db.query('SELECT review_version, review_submitted_at, review_reason FROM listings LIMIT 0');
            await db.query('SELECT notify_followed_sellers FROM users LIMIT 0');
            await db.query('SELECT save_listing_history FROM users LIMIT 0');
            await db.query('SELECT id, user_id, listing_id FROM recently_viewed LIMIT 0');
            await db.query('SELECT subscription_announcement_pending FROM listings LIMIT 0');
            await db.query('SELECT id, seller_id, follower_id FROM seller_follows LIMIT 0');
            await db.query('SELECT id, user_id, criteria_key, notify FROM saved_searches LIMIT 0');
            await db.query('SELECT listing_id, review_version, last_follow_id, max_follow_id, last_search_id, max_search_id, finished_at FROM seller_publication_jobs LIMIT 0');
            await db.query('SELECT published_at,expires_at,expired_at,bumped_at,approved_version FROM listings LIMIT 0');
            await db.query('SELECT user_id,request_key,fingerprint,result FROM listing_lifecycle_requests LIMIT 0');
            await db.query('SELECT preferred_locale FROM users LIMIT 0');
            await db.query('SELECT listing_id,visitor_id,event_type,occurred_at FROM listing_analytics_events LIMIT 0');
            await db.query('SELECT category_id,locale FROM category_translations LIMIT 0');
            await db.query('SELECT listing_id,locale,status FROM listing_translations LIMIT 0');
            const [[notificationType]] = await db.query(
                "SELECT COLUMN_TYPE AS type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='notifications' AND COLUMN_NAME='type'"
            );
            if (!["'review'", "'deal'"].every(type => notificationType?.type.includes(type))) {
                throw Object.assign(new Error('Notification migrations required'), { code: 'ERR_MIGRATION_REQUIRED' });
            }
        }
        await imports.enableIfInstalled();
        await priceUpdates.detect();
        await photoBatches.detect();
        sessionMiddleware = require('./config/session');
        await sessionMiddleware.store.onReady();
        app = require('./config/app')({ settings, trustedProxies, sessionMiddleware,
            liveViews:process.env.npm_lifecycle_event==='dev' });
        server = app.listen(settings.port, settings.host);
        await once(server, 'listening');
    } catch (error) {
        await Promise.allSettled([sessionMiddleware?.store.close(), db.end()]);
        throw error;
    }

    console.log('EuroMarket принимает соединения на порту ' + settings.port);
    const stopPublications = require('./services/publicationWorker').start();
    const stopSiteVisits = require('./services/siteVisits').start();
    const stopReferrals = require('./models/referral.model').start();
    const stopListingTranslations = require('./services/listingTranslationQueue').start();
    const stopRegionalSeo = require('./services/regionalSeo').start();
    const stopSeoAudit = require('./services/seoAuditAutomation').start(app,settings.publicOrigin);
    const stopAntiFraud = require('./services/antiFraud').start();
    const stopAccountSecurity = require('./services/accountSecurity').start();
    const stopSearchEngines = require('./services/searchEngineIntegrations').start(settings.publicOrigin);
    const stopBackups = backupsAvailable ? require('./services/databaseBackupScheduler')() : () => {};
    const driveBackups=require('./services/databaseBackupDrive');
    if(backupsAvailable)driveBackups.start(error=>logError('DRIVE_BACKUP_WORKER',error));
    const monitorTask=require('./services/performanceMetrics').task;
    const importWork=monitorTask('imports',imports.processOne);
    const priceWork=monitorTask('prices',priceUpdates.processOne);
    const photoWork=monitorTask('photos',photoBatches.processOne);
    let activeImport;
    const importTimer = imports.usable()?setInterval(()=>{
        if(!activeImport) activeImport=importWork().catch(error=>logError('LISTING_IMPORT',error)).finally(()=>{activeImport=null;});
    },2000).unref():null;
    let activePriceUpdate;
    const priceTimer=priceUpdates.available()?setInterval(()=>{
        if(!activePriceUpdate)activePriceUpdate=priceWork().catch(error=>logError('PRICE_UPDATE',error)).finally(()=>{activePriceUpdate=null;});
    },2000).unref():null;
    let activeEmailMaintenance;
    const emailTimer = setInterval(() => {
        if (!activeEmailMaintenance) activeEmailMaintenance = require('./services/emailVerification').prune()
            .catch(error => logError('EMAIL_MAINTENANCE', error)).finally(() => { activeEmailMaintenance = null; });
    }, 600000).unref();
    let activePhotoBatch;
    const photoTimer=photoBatches.available()?setInterval(()=>{
        if(!activePhotoBatch)activePhotoBatch=photoWork().catch(error=>logError('PHOTO_BATCH',error)).finally(()=>{activePhotoBatch=null;});
    },2000).unref():null;

    let stopping = false;
    async function shutdown(signal, exitCode = 0) {
        if (stopping) return;
        stopping = true;
        app.locals.draining = true;
        stopBackups();
        clearInterval(importTimer);
        clearInterval(priceTimer);
        clearInterval(photoTimer);
        clearInterval(emailTimer);
        console.log('Остановка EuroMarket (' + signal + ')');
        const deadline = setTimeout(() => {
            logError('Истекло время остановки EuroMarket');
            server.closeAllConnections();
            process.exit(1);
        }, 30000);
        deadline.unref();
        const drained = await Promise.allSettled([require('./services/httpLifecycle').closeHttp(server), stopPublications(), stopSiteVisits(), stopReferrals(), stopSeoAudit(), stopAntiFraud(), stopAccountSecurity(), stopSearchEngines(), stopRegionalSeo(), stopListingTranslations(), driveBackups.stop(), require('./services/databaseBackup').shutdown(), activeImport, activePriceUpdate, activePhotoBatch, activeEmailMaintenance]);
        const closed = await Promise.allSettled([sessionMiddleware.store.close(), db.end(), require('./services/databaseMigrations').close()]);
        clearTimeout(deadline);
        if ([...drained,...closed].some(result => result.status === 'rejected')) {
            logError('Ошибка закрытия соединений EuroMarket');
            process.exitCode = 1;
        } else {
            process.exitCode = exitCode;
        }
        if (process.connected) process.disconnect();
    }

    process.once('SIGINT', () => { void shutdown('SIGINT'); });
    process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
    server.on('error', error => {
        logError('Ошибка HTTP-сервера', error);
        void shutdown('HTTP', 1);
    });
    // Windows services can forward shutdown over IPC when hosted by a Node supervisor.
    if (process.send) {
        process.on('message', message => { if (message === 'shutdown') void shutdown('IPC'); });
        process.once('disconnect', () => { void shutdown('IPC disconnect'); });
    }
}

start().catch(error => {
    if (error.code === 'INVALID_ENVIRONMENT') console.error('Проверьте переменные окружения: ' + error.message);
    else logError('Не удалось запустить EuroMarket', error);
    process.exitCode = 1;
});

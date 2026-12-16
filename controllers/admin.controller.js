const crypto = require('crypto');
const model = require('../models/admin.model');
const categoryModel = require('../models/category.model');
const reasons = require('../config/reportReasons');
const runOverviewReport = require('../services/overviewAdmission');
const {read:overviewSnapshot} = require('../services/overviewSnapshots');
const { flash } = require('../middleware/toasts');
const cardCategories = require('../services/cardCategories');
const registration = require('../services/registrationSources');
const referralReport = require('../models/referralReport.model');
const { reasons: blockReasons, durations } = require('../models/accountRestriction.model');

function id(value) {
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n <= 4294967295 ? n : null;
}
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
function invalid(res) { return res.status(400).send((res.locals.tr?.('checkRequestParameters') ?? 'Проверьте параметры запроса.')); }

async function page(req, res) {
    const section = req.params.section || 'dashboard';
    const page = id(req.query.page) || 1;
    const query = new URLSearchParams();
    let data;
    if (section === 'dashboard') {
        const visits = require('../models/siteVisitReport.model');
        const period = visits.parsePeriod({period:req.query.period,from:req.query.from,to:req.query.to});
        if (!period) return res.status(400).send(res.locals.tr('analyticsInvalidPeriod'));
        const catalogModel = require('../models/catalogReport.model');
        const catalogScope = catalogModel.filters(req.query);
        const catalogController = require('./catalogAnalytics.controller');
        const zeroModel = require('../models/catalogZeroResults.model');
        const zeroScope = zeroModel.filters(req.query);
        const searchModel = require('../models/catalogSearchQueries.model');
        const searchScope = searchModel.filters(req.query);
        const sellerModel=require('../models/sellerConversion.model');
        const sellerScope=sellerModel.filters(req.query);
        const keys=Object.keys(req.query);
        const includeSeller=req.query.seller_open==='1'||keys.some(key=>key.startsWith('seller_'));
        const zeroOpen=req.query.zero_open==='1'||keys.some(key=>key!=='zero_open' && key.startsWith('zero_'));
        const catalogPeriod=catalogController.periodParams(period);
        if(req.query.overview_block!==undefined) {
            const block=req.query.overview_block;
            if(!['seller-conversion','catalog-zero-results'].includes(block))return res.sendStatus(404);
            res.set('Cache-Control','private, no-store');
            const zero=block==='catalog-zero-results';
            const report=await runOverviewReport(()=>zero ? catalogController.presentZero(period,zeroScope,res.locals) :
                require('./sellerConversion.controller').present(period,sellerScope,res.locals));
            const date=new Intl.DateTimeFormat(res.locals.contentLocale.language,{dateStyle:'medium',timeZone:'UTC'});
            return res.render('admin/'+block,{
                period,catalogPeriod,catalogParams:catalogModel.parameters(catalogScope),
                searchParams:searchModel.parameters(searchScope),zeroParams:zeroModel.parameters(report?.scope && zero ? report.scope : zeroScope),
                sellerParams:sellerModel.parameters(sellerScope),zeroOpen:zero,zeroStats:zero?report:null,
                sellerOpen:!zero,sellerStats:zero?null:report,
                day:value=>date.format(new Date(value)),numberOrDash:value=>value==null?'\u2014':res.locals.number(value)
            });
        }
        const [data,visitStats,registrationStats,catalogStats,zeroStats,searchStats,sellerStats] = await Promise.all([
            require('../models/adminOverview.model').overview(period), visits.report(period,{snapshot:true}),
            overviewSnapshot('registrations:'+period.start+':'+period.end,()=>referralReport.registrations(period)).then(snapshot=>snapshot.value),
            catalogController.present(period,catalogScope,res.locals), zeroOpen ? runOverviewReport(()=>catalogController.presentZero(period,zeroScope,res.locals)) : null,
            catalogController.presentSearches(period,searchScope,res.locals),
            includeSeller ? runOverviewReport(()=>require('./sellerConversion.controller').present(period,sellerScope,res.locals)) : null
        ]);
        const [commercialTotals, emailStats] = await Promise.all([
            require('../models/siteCommercial.model').totals(), require('../services/emailAccess').stats()
        ]);
        const localized = await require('../models/translations.model').localizeCategories(data.categories,res.locals.contentLocale.language);
        return res.render('admin/overview',{period,...data,categories:localized,commercialTotals,emailStats,visitStats,registrationStats,sourceLabels:registration.sourceLabels,
            zeroStats,zeroOpen, zeroParams:zeroModel.parameters(zeroStats?.scope || zeroScope),
            sellerStats, sellerOpen:includeSeller,sellerParams:includeSeller?sellerModel.parameters(sellerScope):new URLSearchParams(),
            searchStats, searchParams:searchModel.parameters(searchStats?.scope || searchScope),
            catalogStats, catalogParams:catalogModel.parameters(catalogStats?.scope || catalogScope), catalogPeriod});
    }
    if (section === 'users') {
        const search = text(req.query.search, 100);
        const { role = '', status = '', registered = '', sort = 'newest', source = '', campaign = '', ref = '', email_status: emailStatus = '' } = req.query;
        if (!['', 'verified', 'unverified'].includes(emailStatus)) return invalid(res);
        if (!['', 'admin', 'user'].includes(role) || !['', 'active', 'blocked'].includes(status) || !['newest', 'name'].includes(sort) ||
            (registered !== '' && (typeof registered !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(registered) ||
                new Date(registered).toJSON()?.slice(0, 10) !== registered))) return invalid(res);
        if (![source, campaign, ref].every(value => typeof value === 'string') ||
            (source && !Object.hasOwn(registration.sourceLabels, source)) || (campaign && !registration.tag(campaign)) ||
            (ref && !registration.code(ref))) return invalid(res);
        const filters = { search, role, status, registered, sort, source, campaign: registration.tag(campaign), ref: registration.code(ref), email_status: emailStatus };
        for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
        data = { ...await model.users({ ...filters, userId: id(search) }, page), filters, sourceLabels: registration.sourceLabels };
    } else if (section === 'listings') {
        const status = text(req.query.status, 20), country = req.query.country || '', category = req.query.category || '';
        if ((status && !['draft','active','sold','archived','pending_review','rejected'].includes(status)) || (country && !id(country)) || (category && !id(category))) return invalid(res);
        if (req.query.user !== undefined && !id(req.query.user)) return invalid(res);
        const filters = { status, country, category, search: text(req.query.search, 100), ...(req.query.user ? { user: req.query.user } : {}) };
        for (const [key, value] of Object.entries(filters)) query.set(key, value);
        const tree = await categoryModel.getAllCategories({ includeInactive: true });
        data = { ...await model.listings(filters, page), filters, categories: tree.filter(item => item.is_active),
            cardCategory: await cardCategories(tree) };
    } else if (section === 'reports') {
        const status = text(req.query.status, 20);
        if (status && !['open','accepted','rejected'].includes(status)) return invalid(res);
        query.set('status', status);
        data = { ...await model.reports(status, page), status, reasons };
    } else {
        const userId = id(req.query.user);
        if (req.query.user !== undefined && !userId) return invalid(res);
        if (userId) query.set('user', userId);
        data = { ...await model.logs(page, userId), auditLabels:{...require('../models/referral.model').auditLabels,
            ...require('./databaseMigrations.controller').eventLabels,
            email_reminder_settings:'emailReminderSettings',email_admin_resend:'emailAdminResend',email_smtp_test:'emailSmtpTest',email_smtp_connection:'emailSmtpCheck',
            site_branding_save:'brandSettingsTitle',site_branding_restore:'brandRestore',site_branding_reset:'brandReset'} };
    }
    res.render('admin/panel', {
        section, data, requestKey: () => crypto.randomUUID(),
        pageUrl: number => { const params = new URLSearchParams(query); params.set('page', number); return '/admin/' + section + '?' + params; }
    });
}

async function user(req, res) {
    const userId = id(req.params.id), row = userId && await model.user(userId);
    if (!row) return res.status(404).send((res.locals.tr?.('adminUserNotFound') ?? 'Пользователь не найден.'));
    const attribution = await referralReport.userAttribution(userId);
    res.render('admin/user', { profile: row, requestKey: crypto.randomUUID(), blockReasons, durations,
        securityReady:await require('../services/accountSecurity').enabled(),
        attribution, sourceLabels: registration.sourceLabels, tagLabels: registration.tagLabels });
}

async function change(req, res) {
    const target = id(req.params.id), reason = req.body?.reason, key = req.body?.request_key;
    if (!target || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500 ||
        typeof key !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(key)) return invalid(res);
    const actor = Number(res.locals.admin.id);
    if (req.params.section === 'users') {
        if (!['active','blocked'].includes(req.body.status)) return invalid(res);
        const { code = 'other', duration = 'permanent', internal = '' } = req.body;
        if (typeof code !== 'string' || !Object.hasOwn(blockReasons, code) || typeof duration !== 'string' || !Object.hasOwn(durations, duration) ||
            typeof internal !== 'string' || internal.length > 1000) return invalid(res);
        await model.setUserStatus(actor, target, req.body.status, reason.trim(), key.toLowerCase(), { code, duration, internal: internal.trim() });
        flash(req, 'success', req.body.status === 'blocked' ? 'Пользователь заблокирован.' : 'Пользователь разблокирован.');
        return res.redirect(303, '/admin/users/' + target);
    }
    if (req.params.section === 'listings') {
        if (!['block','unblock'].includes(req.body.mode)) return invalid(res);
        await model.moderateListing(actor, target, req.body.mode, reason.trim(), key.toLowerCase());
        flash(req, 'success', req.body.mode === 'block' ? 'Объявление снято с публикации.' : 'Ограничение публикации снято.');
    } else {
        if (!['accepted','rejected'].includes(req.body.status)) return invalid(res);
        await model.decideReport(actor, target, req.body.status, reason.trim(), key.toLowerCase());
        flash(req, 'success', 'Жалоба обработана.');
    }
    res.redirect(303, '/admin/' + req.params.section);
}

async function report(req, res) {
    const listing = id(req.params.id), reason = req.body?.reason, comment = req.body?.comment ?? '';
    if (!listing || typeof reason !== 'string' || !Object.hasOwn(reasons, reason) || typeof comment !== 'string' || comment.trim().length > 1000) return invalid(res);
    const created = await model.createReport(req.session.user.id, listing, reason, comment.trim());
    if (!created) return res.status(404).send((res.locals.tr?.('listingReportUnavailable') ?? "Объявление недоступно или принадлежит вам."));
    require('../services/antiFraud').observe('report',{object:listing,key:created});
    flash(req, 'success', 'Жалоба передана на рассмотрение.');
    res.redirect(303, '/listings/' + listing);
}

async function changeRole(req, res) {
    const target = id(req.params.id);
    const actor = Number(res.locals.admin.id);
    const { role, expected_role: expectedRole, reason, request_key: key, password } = req.body || {};
    if (!target || !['user','admin'].includes(role) || !['user','admin'].includes(expectedRole) || role === expectedRole ||
        typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500 ||
        typeof key !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)) return invalid(res);
    if (target === actor) return res.status(403).send(res.locals.tr('adminRoleSelf'));
    let verifiedHash;
    if (role === 'admin') {
        const [[row]] = await require('../config/db').execute("SELECT password_hash FROM users WHERE id=? AND role='admin' AND status='active'", [actor]);
        if (!row || typeof password !== 'string' || !password || password.length > 1024 ||
            !await require('../models/user.model').verifyPassword(password, row.password_hash)) {
            return res.status(403).send(res.locals.tr('adminRolePasswordInvalid'));
        }
        verifiedHash = row.password_hash;
    }
    await model.setUserRole(actor, target, { role, expectedRole, reason: reason.trim(), key: key.toLowerCase(), verifiedHash });
    return res.redirect(303, '/admin/users');
}

module.exports = { page, user, change, changeRole, report };

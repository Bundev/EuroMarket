const { randomUUID } = require('node:crypto');
const referrals = require('../models/referral.model');
const reports = require('../models/referralReport.model');
const operations = require('../models/referralAdmin.model');
const sources = require('../services/registrationSources');
const { parsePeriod } = require('../models/siteVisitReport.model');
const { keys: languages } = require('../services/i18n');
const analyticsExport = require('../services/analyticsExport');

const tabs = {
    overview: 'overview',
    invitations: 'referralInvitations',
    codes: 'referralCodes',
    settings: 'referralSettings',
    log: 'referralAudit'
};
const sorts = {
    newest: 'newest', code: 'referralCode', clicks: 'referralClicks',
    registrations: 'referralRegistrations', confirmed: 'referralConfirmed'
};
const flagLabels = { burst: 'referralFlagBurst', repeat_browser: 'referralFlagRepeat' };

function invalid() {
    referrals.fail('checkRequestParameters', 400);
}

function integer(value, minimum, maximum) {
    if (typeof value !== 'string' || !/^\d{1,10}$/.test(value)) invalid();
    const number = Number(value);
    if (number < minimum || number > maximum) invalid();
    return number;
}

function string(value, length) {
    if (typeof value !== 'string' || value.length > length) invalid();
    return value.trim();
}

function key(value) {
    if (typeof value !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) invalid();
    return value.toLowerCase();
}

function selection(query) {
    const period = parsePeriod({ period: query.period, from: query.from, to: query.to });
    if (!period) referrals.fail('analyticsInvalidPeriod', 400);
    const { q = '', code = '', code_status = '', invite_status = '', sort = 'newest' } = query;
    if ((code && !sources.code(code)) || !['', 'active', 'inactive'].includes(code_status) ||
        !['', 'flagged', ...Object.keys(referrals.statusLabels)].includes(invite_status) || !Object.hasOwn(sorts, sort)) invalid();
    const filters = { q: string(q, 100), code: sources.code(code), codeStatus: code_status, inviteStatus: invite_status, sort };
    const params = new URLSearchParams({ period: period.choice });
    if (period.choice === 'custom') {
        params.set('from', period.start);
        params.set('to', period.last);
    }
    for (const [name, value] of Object.entries({ q: filters.q, code: filters.code, code_status, invite_status, sort })) {
        if (value && value !== 'newest') params.set(name, value);
    }
    return { period, filters, params };
}

async function requireSchema() {
    if (!await referrals.installed()) referrals.fail('referralMigrationRequired');
}

async function page(req, res) {
    const tab = req.query.tab ?? 'overview';
    if (typeof tab !== 'string' || !Object.hasOwn(tabs, tab)) invalid();
    const { period, filters, params } = selection(req.query);
    const requestedPage = req.query.page === undefined ? 1 : integer(req.query.page, 1, 9999999);
    const config = await referrals.settings();
    const textLocale = req.query.text_locale ?? res.locals.contentLocale.language;
    if (!languages.includes(textLocale)) invalid();
    let data;
    if (config) {
        if (tab === 'overview') data = await reports.programStats(period, filters);
        if (tab === 'invitations') data = await reports.invitations(period, filters, requestedPage);
        if (tab === 'codes') data = await reports.codes(period, filters, requestedPage);
        if (tab === 'log') data = await reports.audit(requestedPage);
        if (tab === 'settings') data = await operations.programText(textLocale);
    }
    function pageUrl(name, number) {
        const query = new URLSearchParams(params);
        query.set('tab', name);
        if (number > 1) query.set('page', number);
        return '/admin/referrals?' + query;
    }
    res.render('admin/referrals', {
        tab, tabs, config, data, period, filters, sorts, pageUrl, textLocale, languages,
        exportQuery: params.toString(), requestKey: randomUUID, auditLabels: referrals.auditLabels,
        statuses: referrals.statusLabels, flagLabels, phoneAvailable: Boolean(require('../services/phoneSms').configuration())
    });
}

async function settings(req, res) {
    await requireSchema();
    const body = req.body || {};
    const revision = integer(body.revision, 1, 4294967295);
    const updates = {
        attribution_days: integer(body.attribution_days, 1, 90),
        referral_days: integer(body.referral_days, 1, 90),
        minimum_age_days: integer(body.minimum_age_days, 0, 90),
        invitation_limit: integer(body.invitation_limit, 0, 100000),
    };
    for (const field of ['enabled', 'require_phone', 'require_listing', 'require_deal']) {
        if (body[field] !== undefined && body[field] !== '1') invalid();
        updates[field] = body[field] === '1' ? 1 : 0;
    }
    if (!updates.minimum_age_days && !updates.require_phone && !updates.require_listing && !updates.require_deal) {
        referrals.fail('referralRequireCondition', 400);
    }
    await operations.saveSettings(Number(res.locals.admin.id), revision, updates, key(body.request_key));
    res.redirect(303, '/admin/referrals?tab=settings');
}

async function text(req, res) {
    await requireSchema();
    const { locale, description, rules, revision, request_key } = req.body || {};
    if (!languages.includes(locale)) invalid();
    await operations.saveText(Number(res.locals.admin.id), integer(revision, 1, 4294967295), locale,
        string(description, 600), string(rules, 2400), key(request_key));
    res.redirect(303, '/admin/referrals?tab=settings&text_locale=' + locale);
}

function returnUrl(body, tab) {
    const { params } = selection(body);
    params.set('tab', tab);
    if (body.page !== undefined) params.set('page', integer(body.page, 1, 9999999));
    return '/admin/referrals?' + params;
}

async function toggle(req, res) {
    await requireSchema();
    if (!['enable', 'disable'].includes(req.body?.mode)) invalid();
    const target = returnUrl(req.body, 'codes');
    await operations.toggleCode(Number(res.locals.admin.id), integer(req.params.id, 1, 4294967295),
        req.body.mode === 'enable', key(req.body.request_key));
    res.redirect(303, target);
}

async function review(req, res) {
    await requireSchema();
    const { decision, reason, request_key } = req.body || {};
    if (!['clear', 'confirm', 'reject'].includes(decision) || !string(reason, 500)) invalid();
    const target = returnUrl(req.body, 'invitations');
    await operations.review(Number(res.locals.admin.id), integer(req.params.id, 1, 4294967295),
        decision, reason.trim(), key(request_key));
    res.redirect(303, target);
}

const format = req => req.path.endsWith('.xlsx') ? 'xlsx' : 'csv';

async function exportRegistrations(req, res) {
    const { period } = selection(req.query);
    const source = req.query.source || '';
    const campaign = req.query.campaign || '';
    const ref = req.query.ref || '';
    if (![source, campaign, ref].every(value => typeof value === 'string') ||
        (source && !Object.hasOwn(sources.sourceLabels, source)) || (campaign && !sources.tag(campaign)) ||
        (ref && !sources.code(ref))) invalid();
    const data = await reports.registrations(period, { source, campaign: sources.tag(campaign), ref: sources.code(ref) });
    const tr = res.locals.tr;
    const output = [
        [tr('analyticsPeriod'), period.start, period.last],
        [tr('registrationTotal'), data.total],
        [tr('analyticsPrevious'), data.previous],
        [tr('referralRegistrations'), data.invites],
        [tr('registrationCampaigns'), data.campaigns],
        [tr('registrationConversion'), data.conversion && data.conversion.converted / data.conversion.total],
        [],
        [tr('registrationSource'), tr('registrationTotal')],
        ...data.sources.map(row => [tr(sources.sourceLabels[row.source] || sources.sourceLabels.unknown), row.total]),
        [],
        [tr('registrationCampaign'), tr('registrationTotal')],
        ...data.campaignRows.map(row => [row.campaign, row.total]),
        [],
        [tr('registrationDate'), tr('registrationTotal')],
        ...data.series.map(row => [row.day, row.registrations])
    ];
    return analyticsExport.send(res, format(req), 'euromarket-registrations-' + period.start + '-' + period.last, 'Registrations', output);
}

async function exportProgram(req, res) {
    await requireSchema();
    const { period, filters } = selection(req.query);
    const data = await reports.programStats(period, filters);
    const tr = res.locals.tr;
    const output = [
        [tr('analyticsPeriod'), period.start, period.last],
        [tr('referralParticipants'), data.participants],
        [tr('referralClicks'), data.clicks],
        [tr('referralRegistrations'), data.registrations],
        [tr('referralConfirmed'), data.confirmed],
        [tr('referralConversion'), data.clicks ? data.converted / data.clicks : null],
        [],
        [tr('status'), tr('referralInvitations')],
        ...Object.entries(data.byStatus).map(([status, count]) => [tr(referrals.statusLabels[status]), count]),
        [],
        [tr('registrationDate'), tr('referralRegistrations'), tr('referralConfirmed')],
        ...data.series.map(row => [row.day, row.registrations, row.confirmed])
    ];
    return analyticsExport.send(res, format(req), 'euromarket-referrals-' + period.start + '-' + period.last, 'Referrals', output);
}

module.exports = { page, settings, text, toggle, review, exportRegistrations, exportProgram };

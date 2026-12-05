const { createHash, createHmac, randomBytes } = require('node:crypto');
const db = require('../config/db');
const transaction = require('../config/transaction');
const referrals = require('../models/referral.model');
const visits = require('./siteVisits');
const { publicPath } = require('./i18n');
const logError = require('./logError');
const { code, tagsFrom, touch, decode } = require('./registrationSources');

const seen = new Map();
const sources = new Map();
const previews = new Map();
const minute = 60000;
const throttleKey = randomBytes(32);

function allowedTraffic(req, hash, signal) {
    const now = Date.now();
    if (seen.size >= 10000) for (const [key, at] of seen) if (at < now - minute) seen.delete(key);
    if (sources.size >= 10000) for (const [key, state] of sources) if (state.until <= now) sources.delete(key);
    if (seen.size >= 12000 || sources.size >= 12000) return false;
    const key = hash ? createHash('sha256').update(hash).update('\n' + signal).digest('base64url') : null;
    if (key && (seen.get(key) || 0) > now - 10000) return false;
    // This quota only limits measurement. It never rejects a page view or registration.
    const network = createHmac('sha256', throttleKey).update(req.ip || req.socket.remoteAddress || '').digest('base64url');
    let state = sources.get(network);
    if (!state || state.until <= now) state = { count: 0, until: now + minute };
    if (state.count >= 120) return false;
    state.count++;
    sources.set(network, state);
    if (key) seen.set(key, now);
    return true;
}

function ownHosts(req, res) {
    return [new URL(res.locals.publicOrigin).hostname, req.hostname].map(value => value?.toLowerCase());
}

function publicLanding(path) {
    return path === '/register' || visits.permittedPath(path) || publicPath(path);
}

function consentPath(path) {
    if (typeof path !== 'string' || path.length > 240 || path.startsWith('//')) return false;
    return publicLanding(path.replace(/^\/[a-z]{2}(?=\/|$)/, '') || '/');
}

async function preview(req, code) {
    if (!(await referrals.settings())?.enabled) return null;
    const now = Date.now();
    const saved = previews.get(code);
    if (saved && saved.until > now) return saved.pending;
    if (!allowedTraffic(req, null, 'display:' + code)) return null;
    if (previews.size >= 1000) {
        for (const [key, entry] of previews) if (entry.until <= now) previews.delete(key);
    }
    if (previews.size >= 1500) return null;
    const pending = referrals.activeCode(code);
    previews.set(code, { pending, until: now + 10000 });
    return pending;
}

async function capture(hash, tags, referer, hosts, invitedBy) {
    return transaction(async connection => {
        const config = await referrals.readSettings(connection, ' LOCK IN SHARE MODE');
        if (!config) return undefined;
        await connection.execute(
            `INSERT INTO registration_touches (visitor_hash,captured_at) VALUES (?,UTC_TIMESTAMP(3))
             ON DUPLICATE KEY UPDATE visitor_hash=VALUES(visitor_hash)`, [hash]
        );
        const invitation = config.enabled && invitedBy ? await referrals.activeCode(invitedBy, connection) : null;
        const candidate = touch(tags, referer, hosts, invitation);
        if (!candidate) return invitation;
        const clickId = invitation ? await referrals.click(connection, invitation.id, hash) : null;
        const [[row]] = await connection.execute(
            `SELECT first_touch,first_at>=UTC_TIMESTAMP(3)-INTERVAL ? DAY AS first_valid
             FROM registration_touches WHERE visitor_hash=? FOR UPDATE`, [config.attribution_days, hash]
        );
        const first = decode(row.first_touch);
        const saveFirst = !row.first_valid || !first || (first.source === 'unknown' && candidate.source !== 'unknown');
        const saveLast = candidate.source !== 'direct' && candidate.source !== 'unknown';
        const assignments = ['captured_at=UTC_TIMESTAMP(3)'];
        const params = [];
        if (saveFirst) {
            assignments.push('first_touch=?', 'first_at=UTC_TIMESTAMP(3)');
            params.push(JSON.stringify(candidate));
        }
        if (saveLast) {
            assignments.push('last_touch=?', 'last_at=UTC_TIMESTAMP(3)');
            params.push(JSON.stringify(candidate));
        }
        if (clickId) {
            assignments.push('referral_click_id=?', 'referral_at=UTC_TIMESTAMP(3)');
            params.push(clickId);
        }
        await connection.execute('UPDATE registration_touches SET ' + assignments.join(',') + ' WHERE visitor_hash=?', [...params, hash]);
        return invitation;
    });
}

async function middleware(req, res, next) {
    if (req.method !== 'GET' || req.session?.user || req.session?.restrictedUserId ||
        !publicLanding(req.path) || req.path.length > 240 || visits.isBot(req.get('User-Agent')) ||
        /prefetch|prerender/i.test(req.get('Sec-Purpose') || req.get('Purpose') || '')) return next();
    const invitedBy = code(req.query.ref);
    const hash = visits.identity(req);
    if (!hash && !invitedBy) return next();
    const tags = tagsFrom(req.query);
    const referer = req.get('Referer');
    const hosts = ownHosts(req, res);
    const normalized = touch(tags, referer, hosts, false);
    if (!invitedBy && !normalized) return next();

    try {
        if (!await referrals.installed()) return next();
        const canTrack = hash && (process.env.NODE_ENV !== 'test' || process.env.ANALYTICS_TEST_TRACKING === '1');
        const identity = JSON.stringify([normalized, invitedBy]);
        if (canTrack && allowedTraffic(req, hash, identity)) {
            const invitation = await capture(hash, tags, referer, hosts, invitedBy);
            res.locals.referralLandingCode = invitation?.code;
        } else if (invitedBy) {
            const invitation = await preview(req, invitedBy);
            res.locals.referralLandingCode = invitation?.code;
        }
        if (res.locals.referralLandingCode) res.set('Cache-Control', 'private, no-store');
    } catch (error) { logError('REGISTRATION_ATTRIBUTION_ENTRY', error); }
    next();
}

async function consent(req, res) {
    const hash = visits.identity(req);
    if (!hash) return res.sendStatus(204);
    if (req.body?.withdraw === true) {
        await require('./sellerConversion').withdraw(hash);
        if(await referrals.installed())await db.execute('DELETE FROM registration_touches WHERE visitor_hash=?', [hash]);
        return res.sendStatus(204);
    }
    if (!await referrals.installed())return res.sendStatus(204);
    if (req.session.user || req.session.restrictedUserId || !consentPath(req.body?.path) || visits.isBot(req.get('User-Agent'))) {
        return res.sendStatus(204);
    }
    const tags = tagsFrom(req.body);
    const invitedBy = code(req.body.ref);
    const hosts = ownHosts(req, res);
    const referer = req.body.referer;
    const normalized = touch(tags, referer, hosts, false);
    if ((normalized || invitedBy) && allowedTraffic(req, hash, JSON.stringify([normalized, invitedBy]))) {
        await capture(hash, tags, referer, hosts, invitedBy);
    }
    return res.sendStatus(204);
}

async function registrationHook(req) {
    if (req.session?.user || req.session?.restrictedUserId) return undefined;
    const hash = visits.identity(req);
    const entered = req.body?.referral_code;
    const explicitCode = code(entered);
    const manual = typeof entered === 'string' && entered.trim() !== '';
    if ((!hash && !explicitCode) || !await referrals.installed()) return undefined;
    const canLinkVisit = hash && await visits.enabled().catch(() => false);
    return async (connection, userId) => {
        const config = await referrals.readSettings(connection, ' LOCK IN SHARE MODE');
        if (!config) return;
        const [[journey]] = hash ? await connection.execute(
            `SELECT
                IF(first_at>=UTC_TIMESTAMP(3)-INTERVAL ? DAY,first_touch,NULL) AS first,
                IF(last_at>=UTC_TIMESTAMP(3)-INTERVAL ? DAY,last_touch,NULL) AS last,
                IF(referral_at>=UTC_TIMESTAMP(3)-INTERVAL ? DAY,referral_click_id,NULL) AS click_id
             FROM registration_touches WHERE visitor_hash=?`,
            [config.attribution_days, config.attribution_days, config.referral_days, hash]
        ) : [[]];
        const savedClick = !manual || explicitCode ? journey?.click_id : null;
        const invitation = await referrals.enroll(connection, userId, config, { explicitCode, clickId: savedClick, hash });
        const last = decode(journey?.last);
        const first = decode(journey?.first) || last || (invitation ? { source: 'referral', tags: {} } : null);
        const [[visit]] = canLinkVisit ? await connection.execute(
            `SELECT id FROM site_visits WHERE visitor_hash=? AND last_seen>=UTC_TIMESTAMP(3)-INTERVAL 30 MINUTE
             AND started_at<=UTC_TIMESTAMP(3) ORDER BY last_seen DESC,id DESC LIMIT 1`, [hash]
        ) : [[]];
        if (first || visit) {
            const campaign = last?.tags?.utm_campaign || first?.tags?.utm_campaign || null;
            await connection.execute(
                `INSERT INTO registration_attributions (user_id,first_source,first_touch,last_touch,campaign,visit_id)
                 VALUES (?,?,?,?,?,?)`,
                [userId, first?.source || 'unknown', first && JSON.stringify(first), last && JSON.stringify(last), campaign, visit?.id || null]
            );
        }
        if (journey) await connection.execute('DELETE FROM registration_touches WHERE visitor_hash=?', [hash]);
    };
}

module.exports = { middleware, consent, registrationHook };

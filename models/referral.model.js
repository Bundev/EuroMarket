const { randomBytes } = require('node:crypto');
const db = require('../config/db');
const transaction = require('../config/transaction');
const { translate } = require('../services/i18n');
const { sellerEmails } = require('../services/demoListings');
const { insertEvent } = require('./notification.model');
const logError = require('../services/logError');

const statusLabels = {
    registered: 'referralRegistered',
    pending: 'referralPending',
    confirmed: 'referralStatusConfirmed',
    rejected: 'referralRejected'
};
const auditLabels = {
    referral_settings: 'referralSettings',
    referral_program_text: 'referralProgramText',
    referral_code_on: 'referralEnableCode',
    referral_code_off: 'referralDisableCode',
    referral_review_clear: 'referralClearFlag',
    referral_review_confirm: 'referralConfirm',
    referral_review_reject: 'referralReject'
};
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const placeholders = sellerEmails.map(() => '?').join(',');
const includedTables = [
    'referral_settings', 'referral_program_texts', 'referral_codes', 'referral_clicks', 'referral_click_totals',
    'registration_touches', 'registration_attributions', 'referral_invitations'
];

let availability;
let cachedSettings;
async function installed() {
    if (availability && availability.expires > Date.now()) return availability.pending;
    const pending = db.execute(
        `SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
         AND TABLE_NAME IN (${includedTables.map(() => '?').join(',')})`, includedTables
    ).then(([[row]]) => Number(row.n) === includedTables.length).catch(error => {
        logError('REFERRAL_SCHEMA', error);
        return false;
    });
    availability = { pending, expires: Date.now() + 30000 };
    return pending;
}

function invalidate() {
    cachedSettings = null;
}

async function readSettings(connection = db, lock = '') {
    const [[settings]] = await connection.query('SELECT * FROM referral_settings WHERE id=1' + lock);
    return settings;
}

async function settings() {
    if (!await installed()) return null;
    if (cachedSettings && cachedSettings.expires > Date.now()) return cachedSettings.pending;
    const pending = readSettings();
    cachedSettings = { pending, expires: Date.now() + 15000 };
    return pending;
}

function fail(message, status = 409) {
    throw Object.assign(new Error(message), { status });
}

const eligibleOwner = `u.role='user' AND u.status='active' AND u.email NOT IN (${placeholders})`;
async function activeCode(value, connection = db) {
    const [[row]] = await connection.execute(
        `SELECT c.id,c.code FROM referral_codes c JOIN users u ON u.id=c.owner_id
         WHERE c.code=? AND c.is_active=1 AND ${eligibleOwner}` +
        (connection === db ? '' : ' LOCK IN SHARE MODE'), [value, ...sellerEmails]
    );
    return row;
}

async function profileCode(ownerId, connection = db) {
    const [[row]] = await connection.execute('SELECT id,code,is_active FROM referral_codes WHERE owner_id=?', [ownerId]);
    return row;
}

async function eligible(userId, connection = db) {
    const [[row]] = await connection.execute(
        `SELECT u.id FROM users u WHERE u.id=? AND ${eligibleOwner}`, [userId, ...sellerEmails]
    );
    return Boolean(row);
}

async function issueCode(ownerId) {
    return transaction(async connection => {
        const config = await readSettings(connection, ' LOCK IN SHARE MODE');
        if (!config?.enabled) fail('referralProgramPaused');
        const [[owner]] = await connection.execute(
            `SELECT u.id FROM users u WHERE u.id=? AND ${eligibleOwner} FOR UPDATE`, [ownerId, ...sellerEmails]
        );
        if (!owner) fail('forbidden', 403);
        let existing = await profileCode(ownerId, connection);
        if (existing) return existing;
        for (let attempt = 0; attempt < 6; attempt++) {
            const token = 'EM' + Array.from(randomBytes(10), value => alphabet[value & 31]).join('');
            const [result] = await connection.execute(
                'INSERT IGNORE INTO referral_codes (owner_id,code,created_at) VALUES (?,?,UTC_TIMESTAMP(3))',
                [ownerId, token]
            );
            if (result.affectedRows) return { id: result.insertId, code: token, is_active: 1 };
        }
        fail('tryLater');
    });
}

async function click(connection, codeId, hash) {
    const [added] = await connection.execute(
        'INSERT IGNORE INTO referral_clicks (code_id,visitor_hash,clicked_day,clicked_at) VALUES (?,?,UTC_DATE(),UTC_TIMESTAMP(3))',
        [codeId, hash]
    );
    if (added.affectedRows) {
        await connection.execute(
            `INSERT INTO referral_click_totals (code_id,day,clicks) VALUES (?,UTC_DATE(),1)
             ON DUPLICATE KEY UPDATE clicks=clicks+1`, [codeId]
        );
        return added.insertId;
    }
    const [[row]] = await connection.execute(
        'SELECT id FROM referral_clicks WHERE code_id=? AND visitor_hash=? AND clicked_day=UTC_DATE()',
        [codeId, hash]
    );
    return row?.id || null;
}

function notify(connection, ownerId, name, inviteeId) {
    const label = name === 'confirmed' ? 'referralNoticeConfirmed' : 'referralNoticeRegistered';
    return insertEvent(connection, ownerId, 'referral:' + name + ':' + inviteeId, translate('ru', label), '/referrals', 'listing_status');
}

async function enroll(connection, userId, config, { explicitCode, clickId, hash }) {
    if (!config.enabled || (!explicitCode && !clickId)) return null;
    const [[clicked]] = clickId && hash ? await connection.execute(
        'SELECT id,code_id FROM referral_clicks WHERE id=? AND visitor_hash=?', [clickId, hash]
    ) : [[]];
    const [[code]] = await connection.execute(
        `SELECT id,owner_id,code,is_active,invitations_used,
            burst_since>=UTC_TIMESTAMP(3)-INTERVAL 1 HOUR AS is_recent,burst_count
         FROM referral_codes WHERE ${explicitCode ? 'code=?' : 'id=?'} FOR UPDATE`,
        [explicitCode || clicked?.code_id || null]
    );
    if (!code?.is_active || !code.owner_id || Number(code.owner_id) === Number(userId)) return null;
    const [[owner]] = await connection.execute(
        `SELECT u.id FROM users u WHERE u.id=? AND ${eligibleOwner} LOCK IN SHARE MODE`,
        [code.owner_id, ...sellerEmails]
    );
    if (!owner) return null;
    const [[invitee]] = await connection.execute("SELECT id FROM users WHERE id=? AND status='active' AND role='user'", [userId]);
    if (!invitee) return null;
    const [[existing]] = await connection.execute(
        'SELECT invitee_id FROM referral_invitations WHERE invitee_id=?', [userId]
    );
    if (existing) return null;
    // The code row is locked so concurrent signups cannot overrun the lifetime limit.
    if (config.invitation_limit && Number(code.invitations_used) >= config.invitation_limit) return null;
    const [[browser]] = hash ? await connection.execute(
        `SELECT 1 AS found FROM referral_clicks c JOIN referral_invitations i ON i.click_id=c.id
         WHERE c.visitor_hash=? AND c.clicked_day>=UTC_DATE()-INTERVAL 90 DAY LIMIT 1`, [hash]
    ) : [[]];
    const flag = browser ? 'repeat_browser' : code.is_recent && code.burst_count >= 4 ? 'burst' : null;
    const match = clicked && Number(clicked.code_id) === Number(code.id) ? clicked : null;
    // DATE values returned by mysql2 are local Date objects. Copy the day in SQL to keep it in UTC.
    try {
        await connection.execute(
            `INSERT INTO referral_invitations (invitee_id,inviter_id,code_id,click_id,click_day,status,review_flag,created_at,review_after)
             VALUES (?,?,?,?,(SELECT clicked_day FROM referral_clicks WHERE id=?),?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`,
            [userId, code.owner_id, code.id, match?.id || null, match?.id || null, flag ? 'pending' : 'registered', flag]
        );
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') return null;
        throw error;
    }
    await connection.execute(
        `UPDATE referral_codes SET invitations_used=invitations_used+1,
         burst_since=IF(?,burst_since,UTC_TIMESTAMP(3)),burst_count=IF(?,burst_count+1,1) WHERE id=?`,
        [Boolean(code.is_recent), Boolean(code.is_recent), code.id]
    );
    await notify(connection, code.owner_id, 'registered', userId);
    return code;
}

async function canConfirm(connection, invitation, config) {
    const [accounts] = await connection.execute(
        `SELECT id,status,role,phone_verified_at IS NOT NULL AS has_phone,
            UNIX_TIMESTAMP()-UNIX_TIMESTAMP(created_at) AS age_seconds
         FROM users WHERE id IN (?,?) ORDER BY id LOCK IN SHARE MODE`,
        [invitation.inviter_id, invitation.invitee_id]
    );
    if (accounts.length !== 2 || accounts.some(row => row.status !== 'active' || row.role !== 'user')) return false;
    const user = accounts.find(row => String(row.id) === String(invitation.invitee_id));
    if (Number(user.age_seconds) < config.minimum_age_days * 86400 || (config.require_phone && !user.has_phone)) return false;
    if (config.require_listing) {
        const [[approved]] = await connection.execute(
            'SELECT 1 AS found FROM listings WHERE user_id=? AND approved_version IS NOT NULL AND published_at IS NOT NULL LIMIT 1', [user.id]
        );
        if (!approved) return false;
    }
    if (config.require_deal) {
        const [[completed]] = await connection.execute(
            `(SELECT 1 AS found FROM deals WHERE buyer_id=? AND status='completed' AND completed_at IS NOT NULL LIMIT 1)
             UNION ALL (SELECT 1 FROM deals WHERE seller_id=? AND status='completed' AND completed_at IS NOT NULL LIMIT 1)
             LIMIT 1`, [user.id, user.id]
        );
        if (!completed) return false;
    }
    return true;
}

async function confirm(connection, invitation) {
    await connection.execute(
        "UPDATE referral_invitations SET status='confirmed',review_flag=NULL,decided_at=UTC_TIMESTAMP(3) WHERE invitee_id=?",
        [invitation.invitee_id]
    );
    await notify(connection, invitation.inviter_id, 'confirmed', invitation.invitee_id);
}

async function evaluate(inviteeId) {
    return transaction(async connection => {
        const config = await readSettings(connection, ' LOCK IN SHARE MODE');
        if (!config?.enabled) return;
        const [[invitation]] = await connection.execute(
            `SELECT * FROM referral_invitations WHERE invitee_id=? AND status IN ('registered','pending')
             AND review_flag IS NULL AND review_after<=UTC_TIMESTAMP(3) FOR UPDATE`, [inviteeId]
        );
        if (!invitation) return;
        if (await canConfirm(connection, invitation, config)) return confirm(connection, invitation);
        await connection.execute(
            "UPDATE referral_invitations SET status='pending',review_after=UTC_TIMESTAMP(3)+INTERVAL 1 HOUR WHERE invitee_id=?",
            [inviteeId]
        );
    });
}

async function processBatch() {
    if (!(await settings())?.enabled) return;
    const [rows] = await db.query(
        `SELECT invitee_id FROM referral_invitations WHERE status IN ('registered','pending') AND review_flag IS NULL
         AND review_after<=UTC_TIMESTAMP(3) ORDER BY review_after,invitee_id LIMIT 60`
    );
    for (const row of rows) {
        try { await evaluate(row.invitee_id); }
        catch (error) { logError('REFERRAL_CONFIRM', error); }
    }
}

async function purge() {
    if (!await installed()) return;
    const config = await readSettings();
    if (!config) return;
    await db.execute(
        'DELETE FROM registration_touches WHERE captured_at<UTC_TIMESTAMP(3)-INTERVAL ? DAY ORDER BY captured_at LIMIT 1000',
        [Math.max(config.attribution_days, config.referral_days)]
    );
    for (const [at, field, days] of [
        ['first_at', 'first_touch', config.attribution_days], ['last_at', 'last_touch', config.attribution_days],
        ['referral_at', 'referral_click_id', config.referral_days]
    ]) {
        await db.execute(
            `UPDATE registration_touches SET ${at}=NULL,${field}=NULL WHERE ${at}<UTC_TIMESTAMP(3)-INTERVAL ? DAY
             ORDER BY ${at} LIMIT 1000`, [days]
        );
    }
    await db.query('DELETE FROM referral_clicks WHERE clicked_day<UTC_DATE()-INTERVAL 90 DAY ORDER BY clicked_day,id LIMIT 1000');
}

function start() {
    let stopped = false;
    let active;
    let cleanupAt = 0;
    function tick() {
        if (stopped || active) return;
        active = (async () => {
            if (Date.now() >= cleanupAt) {
                await purge();
                cleanupAt = Date.now() + 3600000;
            }
            await processBatch();
        })().catch(error => logError('REFERRAL_WORKER', error)).finally(() => { active = null; });
    }
    const timer = setInterval(tick, 60000);
    timer.unref();
    tick();
    return async () => {
        stopped = true;
        clearInterval(timer);
        await active;
    };
}

module.exports = {
    installed, readSettings, settings, invalidate, fail, statusLabels, auditLabels, activeCode, profileCode, eligible,
    issueCode, click, enroll, canConfirm, confirm, processBatch, purge, start
};

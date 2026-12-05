const db = require('../config/db');
const admin = require('./admin.model');
const referrals = require('./referral.model');

const editable = ['enabled', 'attribution_days', 'referral_days', 'minimum_age_days', 'require_phone',
    'require_listing', 'require_deal', 'invitation_limit'];

async function lockSettings(connection, revision) {
    const settings = await referrals.readSettings(connection, ' FOR UPDATE');
    if (!settings || settings.revision !== revision) referrals.fail('dataChangedReviewAgain');
    return settings;
}

async function saveSettings(actor, revision, updates, key) {
    await admin.mutate(actor, 'referral_settings', 1, 'referralSettings', key, async connection => {
        const settings = await lockSettings(connection, revision);
        if (updates.require_phone && !settings.require_phone && !require('../services/phoneSms').configuration()) {
            referrals.fail('referralPhoneUnavailable', 400);
        }
        const before = Object.fromEntries(editable.map(field => [field, settings[field]]));
        await connection.execute(
            `UPDATE referral_settings SET ${editable.map(field => field + '=?').join(',')},revision=revision+1 WHERE id=1`,
            editable.map(field => updates[field])
        );
        if (editable.some(field => field.startsWith('require_') && before[field] !== updates[field]) ||
            before.minimum_age_days !== updates.minimum_age_days || (!before.enabled && updates.enabled)) {
            await connection.query(
                "UPDATE referral_invitations SET review_after=UTC_TIMESTAMP(3) WHERE status IN ('registered','pending') AND review_flag IS NULL"
            );
        }
        return { before, after: updates };
    });
    referrals.invalidate();
}

async function saveText(actor, revision, locale, description, rules, key) {
    await admin.mutate(actor, 'referral_program_text', 1, 'referralProgramText', key, async connection => {
        await lockSettings(connection, revision);
        const [[previous]] = await connection.execute('SELECT description,rules FROM referral_program_texts WHERE locale=? FOR UPDATE', [locale]);
        await connection.execute(
            `INSERT INTO referral_program_texts(locale,description,rules) VALUES (?,?,?)
             ON DUPLICATE KEY UPDATE description=VALUES(description),rules=VALUES(rules)`, [locale, description, rules]
        );
        await connection.query('UPDATE referral_settings SET revision=revision+1 WHERE id=1');
        return { before: { locale, ...previous }, after: { locale, description, rules } };
    });
    referrals.invalidate();
}

async function toggleCode(actor, codeId, active, key) {
    const action = active ? 'referral_code_on' : 'referral_code_off';
    const label = referrals.auditLabels[action];
    await admin.mutate(actor, action, codeId, label, key, async connection => {
        const [[row]] = await connection.execute('SELECT owner_id,code,is_active FROM referral_codes WHERE id=? FOR UPDATE', [codeId]);
        if (!row) referrals.fail('referralCodeMissing', 404);
        if (active && (!row.owner_id || !await referrals.eligible(row.owner_id, connection))) referrals.fail('referralOwnerIneligible');
        if (Boolean(row.is_active) === active) referrals.fail('dataChangedReviewAgain');
        await connection.execute('UPDATE referral_codes SET is_active=? WHERE id=?', [active, codeId]);
        return { before: { code: row.code, active: Boolean(row.is_active) }, after: { code: row.code, active } };
    });
}

async function review(actor, inviteeId, decision, reason, key) {
    await admin.mutate(actor, 'referral_review_' + decision, inviteeId, reason, key, async connection => {
        const config = await referrals.readSettings(connection, ' LOCK IN SHARE MODE');
        const [[invitation]] = await connection.execute('SELECT * FROM referral_invitations WHERE invitee_id=? FOR UPDATE', [inviteeId]);
        if (!invitation) referrals.fail('noRecords', 404);
        if (!['registered', 'pending'].includes(invitation.status)) referrals.fail('dataChangedReviewAgain');
        const before = { status: invitation.status, flag: invitation.review_flag };
        if (decision === 'confirm') {
            if (!config?.enabled || !await referrals.canConfirm(connection, invitation, config)) {
                referrals.fail('referralConditionsNotMet');
            }
            await referrals.confirm(connection, invitation);
            return { before, after: { status: 'confirmed', flag: null } };
        }
        if (decision === 'clear') {
            if (!invitation.review_flag) referrals.fail('dataChangedReviewAgain');
            await connection.execute(
                "UPDATE referral_invitations SET status='pending',review_flag=NULL,review_after=UTC_TIMESTAMP(3) WHERE invitee_id=?",
                [inviteeId]
            );
            return { before, after: { status: 'pending', flag: null } };
        }
        await connection.execute(
            "UPDATE referral_invitations SET status='rejected',review_flag=NULL,decided_at=UTC_TIMESTAMP(3) WHERE invitee_id=?",
            [inviteeId]
        );
        return { before, after: { status: 'rejected', flag: null } };
    });
}

async function programText(locale) {
    const [[row]] = await db.execute('SELECT description,rules FROM referral_program_texts WHERE locale=?', [locale]);
    return row || {};
}

module.exports = { saveSettings, saveText, toggleCode, review, programText };

const { createHmac, randomBytes, randomInt, timingSafeEqual } = require('node:crypto');
const db = require('../config/db');
const transaction = require('../config/transaction');
const { MariaDbStore } = require('./authRateStore');
const { verifyPassword } = require('../models/user.model');
const { rollout } = require('./emailAccess');
const mail = require('./siteMail');

const rates = new MariaDbStore(db);
const fault = (key, status = 400, retryAfter) => Object.assign(new Error(key), { key, status, retryAfter });
const secret = () => process.env.EMAIL_VERIFICATION_SECRET || process.env.SESSION_SECRET;
const hmac = (namespace, value) => createHmac('sha256', secret()).update(namespace).update(value).digest();
const digest = (id, nonce, code) => hmac('email-code:', JSON.stringify([id, nonce.toString('hex'), code]));
const address = value => typeof value === 'string' && mail.address(value.trim()) ? value.trim().toLowerCase() : null;

async function budget(rules, connection) {
    const entries = rules.map(([scope, value, limit]) =>
        [hmac('email-limit:', JSON.stringify([scope, value])).toString('hex'), limit]);
    const update = (states, now) => {
        let retry = 0;
        for (const [key, limit] of entries) {
            const state = states.get(key);
            if (state.count >= limit) retry = Math.max(retry, Math.ceil((state.expiresAt - now) / 1000));
        }
        if (!retry) {
            for (const [key] of entries) {
                const state = states.get(key);
                state.count = (state.count || 0) + 1;
                state.expiresAt ||= now + 3600000;
            }
        }
        return retry;
    };
    const keys = entries.map(([key]) => key);
    const retry = await (connection ? rates.runLocked(connection, keys, update) : rates.run(keys, update));
    if (retry) throw fault('emailRateLimited', 429, retry);
}

async function account(connection, id, lock = false) {
    const [[user]] = await connection.execute(
        "SELECT id,email,password_hash,preferred_locale,DATE_FORMAT(email_verified_at,'%Y-%m-%dT%H:%i:%sZ') AS email_verified_at FROM users WHERE id=? AND status='active'" + (lock ? ' FOR UPDATE' : ''), [id]
    );
    return user;
}

async function challenge(connection, id) {
    const [[row]] = await connection.execute(`SELECT *, expires_at > UTC_TIMESTAMP(3) AS unexpired,
        sent_at >= UTC_TIMESTAMP(3)-INTERVAL 1 HOUR AS recent,
        GREATEST(0, CEIL(TIMESTAMPDIFF(MICROSECOND,UTC_TIMESTAMP(3), sent_at+INTERVAL 60 SECOND)/1000000)) AS retry
        FROM email_verification_codes WHERE user_id=?`, [id]);
    return row;
}

async function status(id) {
    const policy = await rollout();
    if (!policy) return null;
    const user = await account(db, id);
    if (!user) throw fault('accountUnavailable', 403);
    const row = await challenge(db, id);
    const pending = row?.current_email === user.email && row.state !== 'used' && row.recent ? row : null;
    return {
        email: user.email, verifiedAt: user.email_verified_at,
        graceUntil: !user.email_verified_at && policy.in_grace && id <= policy.legacy_max_id ? policy.grace_until : null,
        target: pending?.destination !== user.email ? pending?.destination : null,
        canConfirm: Boolean(pending?.state === 'sent' && pending.unexpired && pending.attempts < 5),
        retry: Number(row?.retry || 0)
    };
}

async function issue({ id, ip, purpose = 'current', nextEmail, password, context, preferRecipientLanguage, mock, verifyFactor }) {
    if (!await rollout()) throw fault('emailFeatureUnavailable', 503);
    const user = await account(db, id);
    if (!user) throw fault('emailRequestUnavailable', 400);
    let destination;
    if (purpose === 'change') {
        destination = address(nextEmail);
        if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 72 || !destination || destination === user.email) {
            throw fault('emailInvalidChange');
        }
        await budget([['password-user', id, 8], ['password-ip', ip, 30]]);
        if (!await verifyPassword(password, user.password_hash)) throw fault('emailInvalidChange');
    }

    const issued = await transaction(async connection => {
        const current = await account(connection, id, true);
        if (!current || current.email !== user.email || current.password_hash !== user.password_hash) throw fault('emailRequestUnavailable');
        const previous = await challenge(connection, id);
        if(verifyFactor)await verifyFactor(connection);
        if (previous?.retry > 0) throw fault('emailRateLimited', 429, Number(previous.retry));
        const pendingChange = previous?.recent && previous.state !== 'used' &&
            previous.current_email === current.email && previous.destination !== current.email;
        if (purpose === 'resend' && pendingChange) destination = previous.destination;
        if (purpose === 'current' && pendingChange) throw fault('emailRequestUnavailable');
        destination ||= address(current.email);
        if (!destination || (current.email_verified_at && destination === current.email)) throw fault('emailRequestUnavailable');
        await budget([['send-user', id, 5], ['send-email', destination, 5], ['send-ip', ip, 20]], connection);
        const nonce = randomBytes(16);
        let code;
        do { code = String(randomInt(1000000)).padStart(6, '0'); }
        while (previous && timingSafeEqual(previous.digest, digest(id, previous.nonce, code)));
        await connection.execute(`INSERT INTO email_verification_codes
            (user_id,current_email,destination,nonce,digest,sent_at,expires_at,state)
            VALUES (?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)+INTERVAL 15 MINUTE,'sending')
            ON DUPLICATE KEY UPDATE current_email=VALUES(current_email),destination=VALUES(destination),nonce=VALUES(nonce),
                digest=VALUES(digest),attempts=0,sent_at=VALUES(sent_at),expires_at=VALUES(expires_at),state='sending'`,
        [id, current.email, destination, nonce, digest(id, nonce, code)]);
        return { nonce, code, destination };
    });

    try {
        const language = preferRecipientLanguage && require('./i18n').valid(user.preferred_locale) ? user.preferred_locale : context.language;
        const message = mail.render({ ...context, language, to: issued.destination, code: issued.code });
        await mail.send({ ...message, brandName: context.brand.name }, mock);
    } catch (error) {
        await db.execute("UPDATE email_verification_codes SET state='failed' WHERE user_id=? AND nonce=? AND state='sending'", [id, issued.nonce]);
        await mail.recordError('verification', error);
        throw fault('emailDeliveryFailed', 503);
    }
    await db.execute("UPDATE email_verification_codes SET state='sent' WHERE user_id=? AND nonce=? AND state='sending'", [id, issued.nonce]);
}

async function confirm({ id, ip, code }) {
    if (!await rollout()) throw fault('emailFeatureUnavailable', 503);
    await budget([['confirm-user', id, 30], ['confirm-ip', ip, 100]]);
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw fault('emailCodeInvalid');
    const security=require('./accountSecurity');
    const managed=await security.enabled();
    const confirmed = await transaction(async connection => {
        const user = await account(connection, id, true);
        if (!user) return false;
        const row = await challenge(connection, id);
        if (!row || row.state !== 'sent' || !row.unexpired || row.attempts >= 5 || row.current_email !== user.email) return false;
        if (!timingSafeEqual(row.digest, digest(id, row.nonce, code))) {
            await connection.execute('UPDATE email_verification_codes SET attempts=attempts+1 WHERE user_id=?', [id]);
            return false;
        }
        await connection.execute("UPDATE email_verification_codes SET state='used' WHERE user_id=?", [id]);
        try {
            await connection.execute('UPDATE users SET email=?,email_verified_at=UTC_TIMESTAMP(3) WHERE id=?', [row.destination, id]);
        } catch (error) {
            if (error.code === 'ER_DUP_ENTRY') return false;
            throw error;
        }
        await require('./emailReminders').close(connection, id);
        const changed=row.destination!==user.email;
        if(managed&&changed){
            await connection.execute('DELETE FROM account_password_resets WHERE user_id=?',[id]);
            await security.history(connection,await security.lockUser(connection,id),'email_changed');
        }
        return {changed};
    });
    if (!confirmed) throw fault('emailCodeInvalid');
    if(confirmed.changed)require('./antiFraud').observe('contact',{account:id});
}

async function prune() {
    if (!await rollout()) return;
    await db.query('DELETE FROM email_verification_codes WHERE expires_at<UTC_TIMESTAMP(3)-INTERVAL 1 DAY LIMIT 1000');
    await db.query('DELETE FROM email_delivery_errors WHERE created_at<CURRENT_TIMESTAMP(3)-INTERVAL 30 DAY LIMIT 1000');
    await rates.prune();
}

module.exports = { address, issue, confirm, status, fault, budget, prune };

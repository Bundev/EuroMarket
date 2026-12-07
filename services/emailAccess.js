const db = require('../config/db');

async function rollout(connection = db) {
    try {
        const [[result]] = await connection.query(
            "SELECT legacy_max_id, DATE_FORMAT(grace_until,'%Y-%m-%dT%H:%i:%sZ') AS grace_until, grace_until > UTC_TIMESTAMP(3) AS in_grace FROM email_verification_rollout WHERE id=1"
        );
        return result || null;
    } catch (error) {
        if (error.code === 'ER_NO_SUCH_TABLE') return null;
        throw error;
    }
}

async function allowed(userId, connection = db, { lock = false } = {}) {
    const policy = await rollout(connection);
    if (!policy) return true;
    const [[user]] = await connection.execute(
        'SELECT email_verified_at FROM users WHERE id=? AND status=\'active\'' + (lock ? ' FOR UPDATE' : ''), [userId]
    );
    return Boolean(user && (user.email_verified_at || (policy.in_grace && userId <= policy.legacy_max_id)));
}

async function requireVerified(userId, connection) {
    if (!await allowed(userId, connection, { lock: Boolean(connection) })) {
        throw Object.assign(new Error('emailVerificationRequired'), { code: 'EMAIL_VERIFICATION_REQUIRED', key: 'emailVerificationRequired', status: 403 });
    }
}

async function stats() {
    if (!await rollout()) return null;
    const [[row]] = await db.query('SELECT COUNT(*) AS total, COUNT(email_verified_at) AS verified FROM users');
    return { total: Number(row.total), verified: Number(row.verified) };
}

module.exports = { rollout, allowed, requireVerified, stats };

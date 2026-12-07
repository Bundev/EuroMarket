const db = require('../config/db');
const transaction = require('../config/transaction');
const { insertEvent } = require('../models/notification.model');
const { translate } = require('./i18n');

const path = '/profile/email';
const eventPrefix = 'email-reminder:';
const batchSize = 100;

async function optional(work) {
    try { return await work(); }
    catch (error) {
        if (error.code === 'ER_NO_SUCH_TABLE') return null;
        throw error;
    }
}

async function settings(connection = db, lock = '') {
    return optional(async () => {
        const [[row]] = await connection.query('SELECT * FROM email_reminder_settings WHERE id=1' + lock);
        return row || null;
    });
}

async function activeUnverified(connection, id) {
    const [[row]] = await connection.execute("SELECT id FROM users WHERE id=? AND status='active' AND email_verified_at IS NULL FOR UPDATE", [id]);
    return Boolean(row);
}

async function deliver(connection, id, stage, deliveries) {
    await insertEvent(connection, id, eventPrefix + (deliveries + 1), translate('ru', 'emailReminderNotice'), path, 'listing_status');
    await connection.execute(
        'UPDATE email_reminder_state SET stage=?,deliveries=deliveries+1,last_sent_at=UTC_TIMESTAMP(3) WHERE user_id=?', [stage, id]
    );
}

async function register(connection, id) {
    const policy = await settings(connection, ' LOCK IN SHARE MODE');
    if (!policy) return;
    const [result] = await connection.execute(
        'INSERT IGNORE INTO email_reminder_state(user_id,anchor_at) VALUES (?,UTC_TIMESTAMP(3))', [id]
    );
    if (result.affectedRows && policy.notifications_enabled) await deliver(connection, id, 1, 0);
}

async function processUser(id) {
    return transaction(async connection => {
        if (!await activeUnverified(connection, id)) return false;
        const policy = await settings(connection, ' LOCK IN SHARE MODE');
        if (!policy?.notifications_enabled) return false;
        const [[state]] = await connection.execute(
            `SELECT stage,deliveries,TIMESTAMPDIFF(SECOND,anchor_at,UTC_TIMESTAMP(3)) AS age,
                TIMESTAMPDIFF(SECOND,last_sent_at,UTC_TIMESTAMP(3)) AS since_last
             FROM email_reminder_state WHERE user_id=? FOR UPDATE`, [id]
        );
        if (!state || (state.since_last !== null && state.since_last < 3600)) return false;
        const deadlines = [0, policy.first_hours * 3600, policy.second_hours * 3600, policy.third_hours * 3600];
        if (state.stage < 4 && state.age < deadlines[state.stage]) return false;
        if (state.stage === 4 && state.since_last < policy.repeat_hours * 3600) return false;
        // A delayed job emits one reminder and skips past any other overdue milestones.
        const stage = state.stage === 4 ? 4 : deadlines.findLastIndex(deadline => deadline <= state.age) + 1;
        await deliver(connection, id, stage, state.deliveries);
        return true;
    });
}

async function processBatch() {
    const policy = await settings();
    if (!policy?.notifications_enabled) return false;
    const [rows] = await db.execute(`SELECT r.user_id FROM email_reminder_state r
        JOIN users u ON u.id=r.user_id AND u.status='active' AND u.email_verified_at IS NULL
        WHERE (r.last_sent_at IS NULL OR r.last_sent_at<=UTC_TIMESTAMP(3)-INTERVAL 1 HOUR)
          AND (r.stage=0 OR (r.stage=1 AND r.anchor_at<=UTC_TIMESTAMP(3)-INTERVAL ? HOUR)
            OR (r.stage=2 AND r.anchor_at<=UTC_TIMESTAMP(3)-INTERVAL ? HOUR)
            OR (r.stage=3 AND r.anchor_at<=UTC_TIMESTAMP(3)-INTERVAL ? HOUR)
            OR (r.stage=4 AND r.last_sent_at<=UTC_TIMESTAMP(3)-INTERVAL ? HOUR))
        ORDER BY COALESCE(r.last_sent_at,r.anchor_at),r.user_id LIMIT ?`,
    [policy.first_hours, policy.second_hours, policy.third_hours, policy.repeat_hours, batchSize]);
    for (const { user_id: id } of rows) await processUser(id);
    return rows.length === batchSize;
}

async function banner(id) {
    return Boolean(await optional(async () => {
        const [[row]] = await db.execute(`SELECT u.id
            FROM email_reminder_settings s JOIN users u ON u.id=?
            LEFT JOIN email_reminder_state r ON r.user_id=u.id
            WHERE s.id=1 AND s.banner_enabled=1 AND u.status='active' AND u.email_verified_at IS NULL
                AND (r.hidden_until IS NULL OR r.hidden_until<=UTC_TIMESTAMP(3))`, [id]);
        return row;
    }));
}

async function dismiss(id) {
    return transaction(async connection => {
        const policy = await settings(connection);
        if (!policy?.banner_enabled || !await activeUnverified(connection, id)) return;
        await connection.execute(`INSERT INTO email_reminder_state (user_id,anchor_at,hidden_until)
            VALUES (?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)+INTERVAL 24 HOUR)
            ON DUPLICATE KEY UPDATE hidden_until=IF(hidden_until>UTC_TIMESTAMP(3),hidden_until,VALUES(hidden_until))`, [id]);
    });
}

async function close(connection, id) {
    if (!await settings(connection)) return;
    await connection.execute('DELETE FROM email_reminder_state WHERE user_id=?', [id]);
    await connection.execute(`UPDATE notifications SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP(3)),link='/profile'
        WHERE user_id=? AND event_key LIKE 'email-reminder:%' AND link=?`, [id, path]);
}

async function configure(admin, fields) {
    if (['notifications_enabled','banner_enabled'].some(key => fields[key] !== undefined && fields[key] !== '1')) return false;
    const keys = ['first_hours','second_hours','third_hours','repeat_hours'];
    if (keys.some(key => typeof fields[key] !== 'string' || !/^\d{1,4}$/.test(fields[key]))) return false;
    const [first, second, third, repeat] = keys.map(key => Number(fields[key]));
    if (first < 1 || second <= first || third <= second || third > 2160 || repeat < 24 || repeat > 2160) return false;
    const next = { notifications_enabled: Number(fields.notifications_enabled === '1'), banner_enabled: Number(fields.banner_enabled === '1'),
        first_hours:first, second_hours:second, third_hours:third, repeat_hours:repeat };
    return transaction(async connection => {
        const [[actor]] = await connection.execute("SELECT id FROM users WHERE id=? AND role='admin' AND status='active' FOR UPDATE", [admin.id]);
        if (!actor) return false;
        const previous = await settings(connection, ' FOR UPDATE');
        if (!previous) return false;
        await connection.execute(`UPDATE email_reminder_settings
            SET notifications_enabled=?,banner_enabled=?,first_hours=?,second_hours=?,third_hours=?,repeat_hours=? WHERE id=1`,
        Object.values(next));
        await connection.execute(`INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state)
            VALUES (?,?,UUID(),'email_reminder_settings',1,'',?,?)`, [admin.id, admin.name, JSON.stringify(previous), JSON.stringify(next)]);
        return true;
    });
}

module.exports = { path, eventPrefix, settings, register, processBatch, banner, dismiss, close, configure };

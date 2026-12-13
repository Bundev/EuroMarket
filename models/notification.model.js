const db = require('../config/db');

async function count(userId) {
    const [[row]] = await db.execute('SELECT COUNT(*) AS total FROM notifications WHERE user_id = ? AND read_at IS NULL', [userId]);
    return Number(row.total);
}

const latestUnreadSql = "CAST(COALESCE(MAX(CASE WHEN event_key NOT LIKE 'support:create:%' THEN id END), 0) AS CHAR)";
const unreadFromSql = 'FROM notifications WHERE user_id=? AND read_at IS NULL';

async function unreadSummary(userId) {
    const [[row]] = await db.execute(
        `SELECT COUNT(*) AS total, ${latestUnreadSql} AS latest ${unreadFromSql}`,
        [userId]
    );
    return { count:Number(row.total), latest:row.latest };
}

const group = `CASE WHEN event_key LIKE 'account:%' THEN 'account'
    WHEN event_key LIKE 'support:%' OR link LIKE '/admin/support/%' THEN 'support'
    WHEN event_key LIKE 'user-role:%' OR event_key LIKE 'referral:%' OR event_key LIKE 'email-reminder:%' THEN 'system'
    WHEN event_key LIKE 'price-offer:%' THEN 'deal'
    WHEN type IN ('message','deal','review','listing_status') THEN type ELSE 'system' END`;

async function list(userId, page = 1, pageSize = 20, { state, kind } = {}) {
    const where = 'user_id = ?' + (state === 'unread' ? ' AND read_at IS NULL' : state === 'read' ? ' AND read_at IS NOT NULL' : '') +
        (kind ? ' AND (' + group + ') = ?' : '');
    const params = kind ? [userId,kind] : [userId];
    const [[row]] = await db.execute('SELECT COUNT(*) AS total FROM notifications WHERE ' + where, params);
    const pages = Math.max(1, Math.ceil(Number(row.total) / pageSize));
    page = Math.min(page, pages);
    const [items] = await db.execute(
        `SELECT id,type,text,created_at,read_at,link,event_key,${group} AS category,
            CASE WHEN event_key LIKE 'account:%' THEN link END AS account_notice,
            CASE WHEN event_key LIKE 'support:%' THEN link END AS support_notice,
            CASE WHEN event_key LIKE 'user-role:admin:%' THEN 'admin' WHEN event_key LIKE 'user-role:user:%' THEN 'user' END AS account_role
         FROM notifications WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
        [...params, pageSize, (page - 1) * pageSize]
    );
    return { items, page, pages };
}

async function read(userId, id) {
    const [rows] = await db.execute('SELECT id FROM notifications WHERE id = ? AND user_id = ?', [id, userId]);
    if (!rows.length) return false;
    await db.execute('UPDATE notifications SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP(3)) WHERE id = ? AND user_id = ?', [id, userId]);
    return true;
}

async function readAll(userId, upTo) {
    await db.execute('UPDATE notifications SET read_at = CURRENT_TIMESTAMP(3) WHERE user_id = ? AND id <= ? AND read_at IS NULL', [userId, upTo]);
}

async function target(userId, id) {
    const [rows] = await db.execute('SELECT link FROM notifications WHERE user_id = ? AND id = ?', [userId, id]);
    return rows[0]?.link || null;
}

async function insertEvent(connection, userId, eventKey, text, link, type = 'deal') {
    await connection.execute(
        `INSERT INTO notifications (user_id, event_key, type, text, link)
         VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
        [userId, eventKey, type, text, link]
    );
}

function insertDealEvent(connection, userId, dealId, event, text) {
    return insertEvent(connection, userId, `deal:${dealId}:${event}`, text, `/deals/${dealId}`);
}

function insertDisputeEvent(connection, userId, disputeId, entryId, text) {
    return insertEvent(connection, userId, `dispute:${disputeId}:${entryId}`, text, `/disputes/${disputeId}`);
}

module.exports = { count, unreadSummary, latestUnreadSql, unreadFromSql, list, read, readAll, target, insertEvent, insertDealEvent, insertDisputeEvent };

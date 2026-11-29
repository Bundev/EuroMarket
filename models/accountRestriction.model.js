const db = require('../config/db');
const transaction = require('../config/transaction');
const { insertEvent } = require('./notification.model');
const { translate } = require('../services/i18n');

const durations = { day: 1, week: 7, month: 30, permanent: null };
const reasons = {
    spam: 'reportSpam', fraud: 'reportFraud', prohibited: 'reportProhibitedItem',
    policy: 'accountBlockPolicy', suspicious: 'accountBlockSuspicious',
    abuse: 'reportHarassment', other: 'disputeOther'
};
const fields = 'account_block_id, account_blocked_at, account_block_until, account_block_code, account_block_hidden, block_reason';

function notice(connection, id, key, active) {
    return insertEvent(connection, id, 'account:' + key + ':' + (active ? 'restored' : 'blocked'),
        translate('ru', active ? 'accountBlockRestoredNotice' : 'accountBlockCreatedNotice'),
        active ? '/profile' : '/account-restriction', 'listing_status');
}

async function expireDue() {
    const [due] = await db.execute("SELECT id FROM users WHERE status='blocked' AND account_block_until<=UTC_TIMESTAMP(3) ORDER BY account_block_until LIMIT 25");
    for (const { id } of due) {
        await transaction(async connection => {
            const [[user]] = await connection.execute(
                "SELECT account_block_id,account_block_until FROM users WHERE id=? AND status='blocked' AND account_block_until<=UTC_TIMESTAMP(3) FOR UPDATE", [id]);
            if (!user) return;
            await connection.execute("UPDATE users SET status='active', block_reason=NULL, account_block_until=NULL WHERE id=?", [id]);
            await notice(connection, id, user.account_block_id, true);
            await connection.execute(
                "INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state) VALUES (NULL,'EuroMarket',UUID(),'user_active_expired',?,'',?,?)",
                [id, JSON.stringify({ status: 'blocked', until: user.account_block_until }), JSON.stringify({ status: 'active' })]);
        });
    }
}

async function findBlocked(id) {
    const [[row]] = await db.execute(
        `SELECT ${fields}, t.id AS appeal_id,t.status AS appeal_status
         FROM users u LEFT JOIN support_tickets t ON t.user_id=u.id AND t.block_id=u.account_block_id AND t.category='appeal'
         WHERE u.id=? AND u.status='blocked'`, [id]);
    return row || null;
}

module.exports = { reasons, durations, fields, notice, expireDue, findBlocked };

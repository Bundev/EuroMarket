const { activeCountry } = require('../services/marketSettings');
const db = require('../config/db');
const transaction = require('../config/transaction');
const { enqueue } = require('./publicationJob.model');
const { translate } = require('../services/i18n');
const restrictions = require('./accountRestriction.model');

function fail(message, status = 409) {
    const error = new Error(message);
    error.status = status;
    throw error;
}

async function paginate(select, from, params, page, order = 'id DESC', orderParams = []) {
    const [[count]] = await db.execute('SELECT COUNT(*) AS total ' + from, params);
    const pages = Math.max(1, Math.ceil(Number(count.total) / 20));
    page = Math.min(page, pages);
    const [items] = await db.execute(select + ' ' + from + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?', [...params, ...orderParams, 20, (page - 1) * 20]);
    return { items, page, pages, total: Number(count.total) };
}

async function counters() {
    const { openStatuses } = require('./dispute.model');
    const [[row]] = await db.execute(
        `SELECT (SELECT COUNT(*) FROM users) AS users,
                (SELECT COUNT(*) FROM users WHERE status='active') AS activeUsers,
                (SELECT COUNT(*) FROM users WHERE status='blocked') AS blockedUsers,
                (SELECT COUNT(*) FROM users WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS newUsers,
                (SELECT COUNT(*) FROM listings) AS listings,
                (SELECT COUNT(*) FROM listings WHERE status='rejected') AS rejectedListings,
                (SELECT COUNT(*) FROM listings WHERE status='active') AS active,
                (SELECT COUNT(*) FROM listings WHERE status='pending_review') AS moderation,
                (SELECT COUNT(*) FROM reports WHERE status='open') AS listingReports,
                (SELECT COUNT(*) FROM seller_reports WHERE status='open') AS sellerReports,
                (SELECT COUNT(*) FROM review_reports WHERE resolved_at IS NULL) AS reviewReports,
                (SELECT COUNT(*) FROM deal_disputes WHERE status IN (?,?)) AS disputes,
                (SELECT COUNT(*) FROM reviews WHERE moderation_status='pending') AS reviews,
                (SELECT COUNT(*) FROM delivery_carriers) AS delivery,
                (SELECT COUNT(*) FROM categories) AS categories,
                (SELECT COUNT(*) FROM support_tickets WHERE status IN ('open','waiting_support')) AS support,
                (SELECT COUNT(*) FROM admin_logs) AS logs`, openStatuses
    );
    const counts = Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
    counts.reports = counts.listingReports + counts.sellerReports + counts.reviewReports;
    counts.dashboard = counts.moderation + counts.reports + counts.disputes + counts.reviews;
    return counts;
}

async function users(filters, page) {
    const { search = '', userId, role, status, registered, sort } = typeof filters === 'string' ? { search: filters } : filters;
    const report = require('./referralReport.model');
    const tracking = await require('./referral.model').installed();
    const params = ['%' + search + '%', '%' + search + '%'];
    const clauses = ['(u.name LIKE ? OR u.email LIKE ?' + (userId ? ' OR u.id=?' : '') + ')'];
    if (userId) params.push(userId);
    if (role) { clauses.push('u.role=?'); params.push(role); }
    if (status) { clauses.push('u.status=?'); params.push(status); }
    if (registered) {
        const start = Date.parse(registered) / 1000;
        clauses.push('u.created_at>=FROM_UNIXTIME(?) AND u.created_at<FROM_UNIXTIME(?)');
        params.push(start, start + 86400);
    }
    const emailInstalled = Boolean(await require('../services/emailAccess').rollout());
    if (emailInstalled && filters.email_status === 'verified') clauses.push('u.email_verified_at IS NOT NULL');
    if (emailInstalled && filters.email_status === 'unverified') clauses.push('u.email_verified_at IS NULL');
    const attribution = report.registrationFilter(filters, tracking);
    clauses.push(...attribution.clauses);
    params.push(...attribution.params);
    const dimensions = tracking ? "COALESCE(a.first_source,'unknown') AS registration_source,a.campaign,c.code AS referral_code" :
        "'unknown' AS registration_source,NULL AS campaign,NULL AS referral_code";
    const order = sort === 'name' ? 'u.name ASC,u.id DESC' : 'u.created_at DESC,u.id DESC';
    const result = await paginate(
        `SELECT u.id,u.name,u.email,u.role,u.status,u.created_at,u.block_reason,u.account_block_until,u.account_block_hidden,${emailInstalled ? "DATE_FORMAT(u.email_verified_at,'%Y-%m-%dT%H:%i:%sZ') AS email_verified_at" : 'NULL AS email_verified_at'},${dimensions}`,
        'FROM users u ' + (tracking ? report.joins : '') + ' WHERE ' + clauses.join(' AND '),
        params, page, userId ? '(u.id=?) DESC, ' + order : order, userId ? [userId] : []
    );
    if (result.items.length) {
        const ids = result.items.map(item => item.id);
        const [counts] = await db.execute(`SELECT user_id, COUNT(*) AS total FROM listings WHERE user_id IN (${ids.map(() => '?').join(',')}) GROUP BY user_id`, ids);
        const byUser = new Map(counts.map(row => [Number(row.user_id), Number(row.total)]));
        for (const item of result.items) item.listings_count = byUser.get(Number(item.id)) || 0;
    }
    return { ...result, emailInstalled };
}

async function user(id) {
    const [rows] = await db.execute(
        `SELECT id,name,email,role,status,created_at,${restrictions.fields},
           CASE WHEN phone_public THEN phone ELSE NULL END AS public_phone,
           phone_verified_at IS NOT NULL AS phone_verified,
           (SELECT COUNT(*) FROM listings WHERE user_id=users.id) AS listings_count,
           (SELECT COUNT(*) FROM deals WHERE buyer_id=users.id OR seller_id=users.id) AS deals_count,
           (SELECT COUNT(*) FROM seller_reports WHERE seller_id=users.id) AS reports_count,
           (SELECT COUNT(*) FROM deals d JOIN reviews r ON r.deal_id=d.id WHERE d.seller_id=users.id) AS reviews_count
         FROM users WHERE id=?`, [id]
    );
    return rows[0] || null;
}

async function listings(filters, page) {
    const clauses = ['1=1'], params = [];
    for (const [key, column] of [['status', 'status'], ['country', 'country_id'], ['category', 'category_id']]) {
        if (filters[key]) { clauses.push(column + ' = ?'); params.push(filters[key]); }
    }
    if (filters.search) { clauses.push('title LIKE ?'); params.push('%' + filters.search + '%'); }
    if (filters.user) { clauses.push('user_id=?'); params.push(filters.user); }
    return paginate(`SELECT id,title,user_id,status,country_id,category_id,price,currency,moderation_locked,moderation_reason,
        (SELECT u.name FROM users u WHERE u.id=listings.user_id) AS owner_name,
        (SELECT image_path FROM listing_images i WHERE i.listing_id=listings.id ORDER BY i.sort_order,i.id LIMIT 1) AS image`,
        'FROM listings WHERE ' + clauses.join(' AND '), params, page);
}

async function reports(status, page) {
    return paginate(
        `SELECT r.id,r.author_id,r.listing_id,r.reason,r.comment,r.status,r.created_at,r.review_reason,
           u.name AS author_name,l.title AS listing_title`,
        'FROM reports r LEFT JOIN users u ON u.id=r.author_id LEFT JOIN listings l ON l.id=r.listing_id' + (status ? ' WHERE r.status=?' : ''),
        status ? [status] : [], page
    );
}

async function logs(page, userId) {
    const filter = userId ? " WHERE target_id=? AND action IN ('user_active','user_blocked','user_role')" : '';
    return paginate('SELECT id,admin_name,action,target_id,reason,before_state,after_state,created_at', 'FROM admin_logs' + filter, userId ? [userId] : [], page);
}

async function mutate(actorId, action, targetId, reason, key, work, existingConnection) {
    const execute = async connection => {
        const [admins] = await connection.execute("SELECT id,name FROM users WHERE id=? AND role='admin' AND status='active' FOR UPDATE", [actorId]);
        if (!admins.length) fail('Доступ запрещён.', 403);
        const [previous] = await connection.execute('SELECT admin_id,action,target_id,reason FROM admin_logs WHERE action_key=? FOR UPDATE', [key]);
        if (previous.length) {
            const row = previous[0];
            if (Number(row.admin_id) !== actorId || row.action !== action || Number(row.target_id) !== targetId || row.reason !== reason) fail('Повторите действие с новой страницы.');
            return;
        }
        await connection.execute('SET @euromarket_actor_user_id = ?', [actorId]);
        const { before, after } = await work(connection);
        await connection.execute(
            'INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state) VALUES (?,?,?,?,?,?,?,?)',
            [actorId, admins[0].name, key, action, targetId, reason, JSON.stringify(before), JSON.stringify(after)]
        );
    };
    return existingConnection ? execute(existingConnection) : transaction(execute);
}

async function setUserStatus(actorId, targetId, status, reason, key, { code = 'other', duration = 'permanent', internal = '', connection: existingConnection, expectedBlock = null } = {}) {
    if (actorId === targetId && status === 'blocked') fail('Нельзя заблокировать собственную учётную запись.', 400);
    const security=require('../services/accountSecurity');
    const securityEnabled=await security.enabled();
    return mutate(actorId, 'user_' + status, targetId, reason, key, async connection => {
        const [rows] = await connection.execute('SELECT role,status,' + restrictions.fields + ' FROM users WHERE id=? FOR UPDATE', [targetId]);
        if (!rows.length) fail('Пользователь не найден.', 404);
        const before = rows[0];
        if (expectedBlock && (before.account_block_id !== expectedBlock || before.status !== 'blocked')) fail('supportTransition');
        if (before.status === status) fail('Статус пользователя уже изменён.');
        if (status === 'blocked' && before.role === 'admin') fail(translate('ru', 'accountBlockAdminForbidden'), 403);
        if (status === 'blocked') {
            const [[{ total }]] = await connection.execute(`SELECT COUNT(*) AS total FROM listings WHERE user_id=? AND status='active'
                AND moderation_locked=0 AND (expires_at IS NULL OR expires_at>UTC_TIMESTAMP(3))`, [targetId]);
            await connection.execute(
                "UPDATE users SET status='blocked',block_reason=?,account_block_id=?,account_blocked_at=UTC_TIMESTAMP(3),account_block_until=DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY),account_block_code=?,account_block_hidden=? WHERE id=?",
                [reason, key, restrictions.durations[duration], code, total, targetId]
            );
        } else {
            await connection.execute("UPDATE users SET status='active',block_reason=NULL,account_block_until=NULL WHERE id=?", [targetId]);
        }
        await restrictions.notice(connection, targetId, status === 'blocked' ? key : before.account_block_id || key, status === 'active');
        const [[after]] = await connection.execute('SELECT status,' + restrictions.fields + ' FROM users WHERE id=?', [targetId]);
        if(securityEnabled)await security.history(connection,await security.lockUser(connection,targetId),'restriction',{key,notifyBell:false});
        return { before, after: { ...after, internal } };
    }, existingConnection);
}

async function moderateListing(actorId, listingId, mode, reason, key) {
    return mutate(actorId, 'listing_' + mode, listingId, reason, key, async connection => {
        const [rows] = await connection.execute('SELECT status,moderation_locked FROM listings WHERE id=? FOR UPDATE', [listingId]);
        if (!rows.length) fail('Объявление не найдено.', 404);
        const before = rows[0];
        if (mode === 'block') {
            if (before.moderation_locked || !['active', 'draft', 'pending_review', 'rejected'].includes(before.status)) fail('Объявление уже ограничено или недоступно.');
            await connection.execute("UPDATE listings SET status='draft',moderation_locked=1,moderation_reason=? WHERE id=?", [reason, listingId]);
        } else {
            if (!before.moderation_locked) fail('У объявления нет ограничения.');
            await connection.execute("UPDATE listings SET status='draft',moderation_locked=0,moderation_reason=NULL WHERE id=?", [listingId]);
        }
        return { before, after: { status: 'draft', moderation_locked: mode === 'block' } };
    });
}

async function decideReport(actorId, reportId, status, reason, key) {
    return mutate(actorId, 'report_' + status, reportId, reason, key, async connection => {
        const [rows] = await connection.execute('SELECT status FROM reports WHERE id=? FOR UPDATE', [reportId]);
        if (!rows.length) fail('Жалоба не найдена.', 404);
        if (rows[0].status !== 'open') fail('Жалоба уже рассмотрена.');
        await connection.execute('UPDATE reports SET status=?,reviewer_id=?,reviewed_at=CURRENT_TIMESTAMP(3),review_reason=? WHERE id=?', [status, actorId, reason, reportId]);
        return { before: rows[0], after: { status } };
    });
}

async function createReport(authorId, listingId, reason, comment) {
    const [result] = await db.execute(
        `INSERT INTO reports(author_id,listing_id,reason,comment)
         SELECT ?,l.id,?,? FROM listings l JOIN users u ON u.id=? AND u.status='active'
         WHERE l.id=? AND l.user_id<>? AND l.status='active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked=0 AND ${activeCountry()}
         ON DUPLICATE KEY UPDATE reports.id=LAST_INSERT_ID(reports.id)`,
        [authorId, reason, comment, authorId, listingId, authorId]
    );
    return result.insertId || null;
}

async function moderateReview(actorId, dealId, version, mode, reason, key) {
    return mutate(actorId, 'review_' + mode + '_v' + version, dealId, reason, key, async connection => {
        const [[review]] = await connection.execute(
            'SELECT moderation_status AS status, moderation_version AS version FROM reviews WHERE deal_id=? FOR UPDATE', [dealId]);
        if (!review) fail('Отзыв не найден.', 404);
        if (Number(review.version) !== version) fail('Отзыв изменился. Обновите страницу и проверьте актуальный текст.');
        const status = mode === 'dismiss' ? review.status : mode === 'approve' ? 'approved' : 'rejected';
        if (mode !== 'dismiss') {
            if (status === review.status) fail('Решение по отзыву уже принято.');
            await connection.execute(
                `UPDATE reviews SET moderation_status=?, moderation_reason=?, moderation_version=moderation_version+1,
                    hidden_at=IF(?='approved',NULL,CURRENT_TIMESTAMP(3)) WHERE deal_id=?`,
                [status, status === 'rejected' ? reason : null, status, dealId]);
            if (status === 'approved') {
                await connection.execute(
                    `INSERT INTO notifications(user_id,event_key,type,text,link)
                     SELECT seller_id,?,'review','Покупатель оставил отзыв о сделке.',CONCAT('/users/',seller_id,'/reviews')
                     FROM deals WHERE id=? ON DUPLICATE KEY UPDATE event_key=VALUES(event_key)`, ['review:' + dealId, dealId]);
            }
        }
        const [reports] = await connection.execute(
            'UPDATE review_reports SET resolved_at=CURRENT_TIMESTAMP(3) WHERE deal_id=? AND resolved_at IS NULL', [dealId]
        );
        if (mode === 'dismiss' && !reports.affectedRows) fail('Открытых жалоб нет.');
        return { before: review, after: { status, version: version + (mode === 'dismiss' ? 0 : 1), resolved: reports.affectedRows } };
    });
}

async function decideListing(actorId, listingId, version, mode, reason, key, photosChecked, { code = null, internal = '', connection: existingConnection = null } = {}) {
    const [[owner]] = await (existingConnection || db).execute('SELECT user_id FROM listings WHERE id=?', [listingId]);
    if (!owner) fail('Объявление не найдено.', 404);
    return mutate(actorId, 'listing_review_' + mode + '_v' + version, listingId, reason, key, async connection => {
        const [[seller]] = await connection.execute('SELECT status FROM users WHERE id=? FOR UPDATE', [owner.user_id]);
        const [[listing]] = await connection.execute(
            'SELECT user_id,status,moderation_locked,review_version,subscription_announcement_pending,expired_at,COALESCE(expires_at<=UTC_TIMESTAMP(3),0) AS is_expired FROM listings WHERE id=? FOR UPDATE', [listingId]
        );
        if (!listing || listing.user_id !== owner.user_id || listing.status !== 'pending_review' || Number(listing.review_version) !== version) {
            fail('Версия объявления изменилась. Откройте его повторно и проверьте содержимое.');
        }
        if (mode === 'approve' && (listing.moderation_locked || listing.expired_at || listing.is_expired || seller?.status !== 'active')) {
            fail('Объявление или аккаунт продавца ограничены.');
        }
        if (mode === 'approve') await require('../services/emailAccess').requireVerified(owner.user_id, connection);
        if (mode === 'approve' && !photosChecked) fail('Откройте актуальную версию объявления и повторите проверку.');
        const status = mode === 'approve' ? 'active' : 'rejected';
        const rejected = mode !== 'approve';
        await connection.execute('UPDATE listings SET status=?,review_reason=?,review_reason_code=?,review_outcome=?,review_decided_at=UTC_TIMESTAMP(3),subscription_announcement_pending=? WHERE id=?',
            [status, rejected ? reason : null, rejected ? code : null, mode === 'correct' ? 'correction' : rejected ? 'rejected' : null, rejected && Boolean(listing.subscription_announcement_pending), listingId]);
        if (mode === 'correct') await connection.execute('UPDATE notifications SET text=LEFT(?,500) WHERE user_id=? AND event_key=?',
            [translate('ru','modCorrectionNotification',{reason}),listing.user_id,'listing-review:'+listingId+':'+version]);
        if (mode === 'approve' && listing.subscription_announcement_pending) {
            await enqueue(connection, listingId, listing.user_id, version);
        }
        return { before: { status: listing.status, version }, after: { status, version, mode, code, internal } };
    }, existingConnection);
}

async function setUserRole(actorId, targetId, { role, expectedRole, reason, key, verifiedHash }) {
    if (actorId === targetId) fail('adminRoleSelf', 403);
    if (!['user','admin'].includes(role)) fail('checkRequestParameters', 400);
    const security=require('../services/accountSecurity');
    const managed=await security.enabled();
    return mutate(actorId, 'user_role', targetId, reason, key, async connection => {
        if (role === 'admin') {
            const [[actor]] = await connection.execute('SELECT password_hash FROM users WHERE id=? FOR UPDATE', [actorId]);
            if (!verifiedHash || actor.password_hash !== verifiedHash) fail('adminRolePasswordInvalid', 403);
        }
        const [[target]] = await connection.execute('SELECT role FROM users WHERE id=? FOR UPDATE', [targetId]);
        if (!target) fail('adminUserNotFound', 404);
        if (target.role !== expectedRole || target.role === role) fail('dataChangedReviewAgain');
        // mutate() holds the acting active administrator's row lock, so at least one remains.
        await connection.execute('UPDATE users SET role=? WHERE id=?', [role, targetId]);
        if(managed)await security.removeAccess(connection,targetId);
        const roleLabel = role === 'admin' ? 'adminRoleAdministrator' : 'adminRoleUser';
        await require('./notification.model').insertEvent(connection, targetId, `user-role:${role}:${key}`,
            translate('ru', 'adminRoleNotice', { role: translate('ru', roleLabel) }), '/profile', 'listing_status');
        return { before: { role: target.role }, after: { role } };
    });
}

module.exports = { counters, users, user, listings, reports, logs, mutate, setUserRole, setUserStatus, moderateListing, decideReport, createReport, moderateReview, decideListing };

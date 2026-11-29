const db = require('../config/db');
const transaction = require('../config/transaction');

async function summary(sellerId, viewerId) {
    const [[row]] = await db.execute(
        `SELECT COUNT(*) AS total, COALESCE(MAX(f.follower_id=?),0) AS following
         FROM seller_follows f JOIN users viewer ON viewer.id=f.follower_id AND viewer.status='active'
         WHERE f.seller_id=?`, [viewerId ?? null, sellerId]
    );
    return { total: Number(row.total), following: Boolean(Number(row.following)) };
}

async function isFollowing(sellerId, viewerId) {
    const [[row]] = await db.execute(
        'SELECT 1 FROM seller_follows WHERE seller_id=? AND follower_id=?',
        [sellerId, viewerId]
    );
    return Boolean(row);
}

async function change(sellerId, actorId, following) {
    if (sellerId === actorId) throw Object.assign(new Error('Нельзя подписаться на свой профиль.'), { status: 400 });
    return transaction(async connection => {
        const [users] = await connection.execute('SELECT id,status FROM users WHERE id IN (?,?) ORDER BY id FOR UPDATE', [sellerId, actorId]);
        const actor = users.find(user => Number(user.id) === actorId);
        const seller = users.find(user => Number(user.id) === sellerId);
        if (actor?.status !== 'active') throw Object.assign(new Error('Войдите в аккаунт, чтобы управлять подписками.'), { status: 401 });
        if (following) {
            if (seller?.status !== 'active') throw Object.assign(new Error('Продавец недоступен.'), { status: 404 });
            await connection.execute(
                'INSERT INTO seller_follows (seller_id,follower_id) VALUES (?,?) ON DUPLICATE KEY UPDATE id=id', [sellerId, actorId]);
        } else {
            await connection.execute('DELETE FROM seller_follows WHERE seller_id=? AND follower_id=?', [sellerId, actorId]);
        }
    });
}

async function list(actorId, requestedPage, { q, sort }) {
    const [[actor]] = await db.execute("SELECT notify_followed_sellers FROM users WHERE id=? AND status='active'", [actorId]);
    if (!actor) return null;
    const from = "FROM seller_follows f JOIN users seller ON seller.id=f.seller_id AND seller.status='active' WHERE f.follower_id=?";
    const [[count]] = await db.execute(
        'SELECT COUNT(*) AS total, COUNT(CASE WHEN LOCATE(?,seller.name)>0 THEN 1 END) AS matched ' + from,
        [q, actorId]);
    const total = Number(count.total);
    const totalPages = Math.max(1, Math.ceil((q ? Number(count.matched) : total) / 20));
    const page = Math.min(requestedPage, totalPages);
    const order = sort === 'name' ? 'seller.name ASC, f.id DESC' : sort === 'oldest' ? 'f.id ASC' : 'f.id DESC';
    const condition = q ? ' AND LOCATE(?,seller.name)>0' : '';
    const [sellers] = await db.execute(
        `SELECT seller.id,seller.name
         ${from}${condition} ORDER BY ${order} LIMIT 20 OFFSET ?`,
        [actorId, ...(q ? [q] : []), (page - 1) * 20]);
    if (sellers.length) {
        const ids = sellers.map(seller => seller.id);
        const [ [listings], [ratings] ] = await Promise.all([
            db.query(`SELECT user_id AS id, COUNT(*) AS total FROM listings
                WHERE user_id IN (?) AND status='active' AND moderation_locked=0
                AND (expires_at IS NULL OR expires_at>UTC_TIMESTAMP(3)) GROUP BY user_id`, [ids]),
            db.query(`SELECT d.seller_id AS id, COUNT(*) AS total, ROUND(AVG(r.rating),2) AS average
                FROM deals d JOIN reviews r ON r.deal_id=d.id AND r.moderation_status='approved'
                WHERE d.seller_id IN (?) GROUP BY d.seller_id`, [ids])
        ]);
        const listingCounts = new Map(listings.map(row => [row.id, Number(row.total)]));
        const reviewRatings = new Map(ratings.map(row => [row.id, { total: Number(row.total), average: Number(row.average) }]));
        for (const seller of sellers) {
            seller.listings = listingCounts.get(seller.id) ?? 0;
            seller.rating = reviewRatings.get(seller.id);
        }
    }
    return { sellers, total, page, totalPages, notificationsEnabled: Boolean(actor.notify_followed_sellers) };
}

async function setNotifications(actorId, enabled) {
    await db.execute("UPDATE users SET notify_followed_sellers=? WHERE id=? AND status='active'", [enabled, actorId]);
}

async function hasActiveFollows(actorId) {
    const [[row]] = await db.execute(
        `SELECT 1 FROM seller_follows f JOIN users seller ON seller.id=f.seller_id AND seller.status='active'
         WHERE f.follower_id=? LIMIT 1`, [actorId]
    );
    return Boolean(row);
}

module.exports = { summary, isFollowing, change, list, setNotifications, hasActiveFollows };

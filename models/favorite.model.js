const { activeCountry } = require('../services/marketSettings');
const db = require('../config/db');

async function getUserFavorites(userId) {
    const [rows] = await db.execute(
        `SELECT f.listing_id, CASE WHEN l.moderation_locked=1 OR u.status<>'active' OR l.expires_at<=UTC_TIMESTAMP(3) OR NOT ${activeCountry()}
                 THEN 'draft' ELSE l.status END AS status
         FROM favorites f
         JOIN listings l ON l.id = f.listing_id
         JOIN users u ON u.id=l.user_id
         WHERE f.user_id = ?`,
        [userId]
    );
    return rows;
}

async function addFavorite(userId, listingId, onAdded) {
    // INSERT ... SELECT проверяет доступность в том же запросе, что и запись.
    const [result] = await db.execute(
        `INSERT IGNORE INTO favorites (user_id, listing_id)
         SELECT ?, l.id FROM listings l JOIN users u ON u.id=l.user_id AND u.status='active'
         WHERE l.id = ? AND l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked=0 AND ${activeCountry()}`,
        [userId, listingId]
    );
    if (result.affectedRows) {
        await require('./listingAnalytics.model').favorite(listingId,userId,'favorite_add');
        onAdded?.();
    }
    const [rows] = await db.execute(
        `SELECT f.listing_id
         FROM favorites f JOIN listings l ON l.id = f.listing_id
         JOIN users u ON u.id=l.user_id AND u.status='active'
         WHERE f.user_id = ? AND f.listing_id = ? AND l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked=0 AND ${activeCountry()}`,
        [userId, listingId]
    );
    return rows.length > 0;
}

async function removeFavorite(userId, listingId) {
    const [result] = await db.execute(
        'DELETE FROM favorites WHERE user_id = ? AND listing_id = ?',
        [userId, listingId]
    );
    if (result.affectedRows) await require('./listingAnalytics.model').favorite(listingId,userId,'favorite_remove');
}

module.exports = { getUserFavorites, addFavorite, removeFavorite };

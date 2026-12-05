const { activeCountry } = require('../services/marketSettings');
const db = require('../config/db');
const transaction = require('../config/transaction');
const attributes = require('./listingAttributes.model');
const analytics = require('./listingAnalytics.model');

// Both seller pages select at most one page of listings before computing these counts.
const listingMetrics = `l.views,
    (SELECT COUNT(*) FROM favorites f WHERE f.listing_id=l.id) AS favorites,
    (SELECT COUNT(*) FROM listing_analytics_events e WHERE e.listing_id=l.id AND e.event_type='phone_reveal') AS phones,
    (SELECT COUNT(*) FROM conversations c WHERE c.listing_id=l.id AND EXISTS
       (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.sender_id=c.buyer_id)) AS buyer_contacts,
    (SELECT COUNT(*) FROM conversations c WHERE c.listing_id=l.id) AS contacts`;

async function comparison(ids, presentation) {
    if (!ids.length) return [];
    const [rows] = await db.execute(
        `SELECT l.id,l.title,l.item_condition,l.price,l.currency,c.id AS category_id,c.name AS category,
                co.code AS country_code,co.name AS country,ci.name AS city,
                (SELECT i.image_path FROM listing_images i WHERE i.listing_id=l.id ORDER BY i.sort_order,i.id LIMIT 1) AS main_image
         FROM listings l JOIN users u ON u.id=l.user_id AND u.status='active'
         JOIN countries co ON co.id=l.country_id JOIN categories c ON c.id=l.category_id
         LEFT JOIN cities ci ON ci.id=l.city_id
         WHERE l.status='active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked=0 AND ${activeCountry()} AND l.id IN (${ids.map(() => '?').join(',')})`, ids);
    const values = await attributes.load(rows.map(row => row.id), db, true);
    const byId = new Map(rows.map(row => [row.id, { ...row, characteristics: attributes.formatted(values.get(row.id), row.item_condition,presentation) }]));
    return ids.map(id => byId.get(id)).filter(Boolean);
}

async function prices(id, userId) {
    const [rows] = await db.execute(
        `SELECT h.price,h.currency,h.is_drop,h.published_at
         FROM listing_price_history h JOIN listings l ON l.id=h.listing_id JOIN users u ON u.id=l.user_id
         WHERE l.id=? AND (l.user_id=? OR (l.status='active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked=0 AND u.status='active'))
         ORDER BY h.id DESC LIMIT 30`, [id, userId ?? null]);
    return rows;
}

// Include the price in force at the start of the 30-day reference period.
async function priceReductions(listings) {
    const ids = [...new Set(listings.map(row => Number(row.id)).filter(id => Number.isSafeInteger(id) && id > 0))];
    if (!ids.length) return new Map();

    const [rows] = await db.query(
        `SELECT l.id,latest.price AS current_price,latest.currency,MIN(prior.price) AS prior_price,
                previous.price AS previous_price,anchor.id IS NOT NULL AS full_history,
                co.code IN ('UA','PL') AND MIN(prior.published_at)=TIMESTAMPADD(SECOND,
                    TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(3),CURRENT_TIMESTAMP(3)),l.published_at) AS since_publication
         FROM listings l JOIN users u ON u.id=l.user_id AND u.status='active'
         JOIN countries co ON co.id=l.country_id
         JOIN listing_price_history latest ON latest.id=(
             SELECT h.id FROM listing_price_history h WHERE h.listing_id=l.id ORDER BY h.id DESC LIMIT 1
         )
         JOIN listing_price_history previous ON previous.id=(
             SELECT h.id FROM listing_price_history h WHERE h.listing_id=l.id AND h.id<latest.id ORDER BY h.id DESC LIMIT 1
         )
         LEFT JOIN listing_price_history anchor ON anchor.id=(
             SELECT h.id FROM listing_price_history h
             WHERE h.listing_id=l.id AND h.id<latest.id AND h.published_at<=latest.published_at-INTERVAL 30 DAY
             ORDER BY h.id DESC LIMIT 1
         )
         JOIN listing_price_history prior ON prior.listing_id=l.id AND prior.id>=COALESCE(anchor.id,0) AND prior.id<latest.id
         WHERE l.id IN (?) AND ${analytics.publicListing}
           AND latest.is_drop=1 AND latest.price=l.price AND BINARY latest.currency=BINARY l.currency
           AND latest.published_at BETWEEN CURRENT_TIMESTAMP(3)-INTERVAL 30 DAY AND CURRENT_TIMESTAMP(3)
         GROUP BY l.id,latest.price,latest.currency,previous.price,anchor.id,co.code,l.published_at
         HAVING MIN(prior.price)>latest.price AND COUNT(*)=SUM(BINARY prior.currency=BINARY latest.currency)`, [ids]);

    return new Map(rows.map(row => {
        // A short reference period is eligible only when the first price was recorded at initial publication.
        // Published prices use database local time and the listing's publication timestamp is UTC.
        const reference = row.full_history ? 'pricePriorThirtyDays' : row.since_publication ? 'pricePriorSincePublication' : null;
        const priorPrice = reference ? row.prior_price : row.previous_price;
        const currentCents = Math.round(Number(row.current_price) * 100);
        const priorCents = Math.round(Number(priorPrice) * 100);
        // Round down to a hundredth of a percentage point to avoid overstating the reduction.
        const hundredths = reference ? Number(BigInt(priorCents - currentCents) * 10000n / BigInt(priorCents)) : null;
        return [Number(row.id), { currentPrice: row.current_price, priorPrice, currency: row.currency, hundredths, reference }];
    }));
}

async function recordView(id, userId) {
    const [[listing]] = await db.execute(
        `SELECT user_id FROM listings l WHERE id=? AND ${analytics.publicListing} AND user_id<>?`,
        [id, userId ?? 0]);
    if (!listing) return false;
    return transaction(async connection => {
        const [[seller]] = await connection.execute("SELECT id FROM users WHERE id=? AND status='active' FOR UPDATE", [listing.user_id]);
        if (!seller) return false;
        const [[visible]] = await connection.execute(
            `SELECT id FROM listings l WHERE id=? AND user_id=? AND ${analytics.publicListing} FOR UPDATE`, [id,seller.id]);
        if (!visible || userId && !await analytics.recordRepeatable(connection,id,userId,'view')) return false;
        const [result] = await connection.execute(
            `UPDATE listings SET views=views+1,updated_at=updated_at
             WHERE id=? AND user_id=? AND status='active' AND moderation_locked=0`, [id, seller.id]);
        return result.affectedRows > 0;
    });
}

async function sellerStats(userId, requestedPage) {
    const [[totals]] = await db.execute(
        `SELECT COUNT(*) AS total,COALESCE(SUM(l.views),0) AS views,
           (SELECT COUNT(*) FROM listings fl JOIN favorites f ON f.listing_id=fl.id WHERE fl.user_id=?) AS favorites,
           (SELECT COUNT(*) FROM listings cl JOIN conversations c ON c.listing_id=cl.id WHERE cl.user_id=?) AS contacts
         FROM listings l WHERE l.user_id=?`, [userId, userId, userId]);
    const totalPages = Math.ceil(Number(totals.total) / 20);
    const page = Math.min(requestedPage, totalPages || 1);
    const [listings] = await db.execute(
        `SELECT l.id,l.title,${listingMetrics}
         FROM (SELECT id,title,views FROM listings WHERE user_id=? ORDER BY id DESC LIMIT 20 OFFSET ?) l
         ORDER BY l.id DESC`, [userId, (page - 1) * 20]);
    return { totals, listings, totalPages, page };
}

async function priceAlert(id, userId) {
    const [[row]] = await db.execute('SELECT notify_price_drop FROM favorites WHERE listing_id=? AND user_id=?', [id, userId]);
    return row ? Boolean(row.notify_price_drop) : null;
}

async function setPriceAlert(id, userId, enabled) {
    const [result] = await db.execute(
        `UPDATE favorites f JOIN listings l ON l.id=f.listing_id JOIN users u ON u.id=l.user_id
         SET f.notify_price_drop=? WHERE f.listing_id=? AND f.user_id=? AND l.user_id<>f.user_id
           AND l.status='active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked=0 AND u.status='active'`, [enabled, id, userId]);
    return result.affectedRows > 0;
}

module.exports = { comparison, prices, priceReductions, recordView, sellerStats, listingMetrics, priceAlert, setPriceAlert };

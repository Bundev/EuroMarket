const { activeCountry } = require('../services/marketSettings');
const db = require('../config/db');
const transaction = require('../config/transaction');
const logError = require('../services/logError');

const publicListing = `l.status='active' AND l.moderation_locked=0 AND ${activeCountry()} AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))`;

async function recordRepeatable(connection, listingId, visitorId, event) {
    const [[existing]] = await connection.execute(
        'SELECT id FROM listing_analytics_events WHERE listing_id=? AND visitor_id=? AND event_type=? AND occurred_at>UTC_TIMESTAMP(3)-INTERVAL 30 MINUTE LIMIT 1 FOR UPDATE',
        [listingId, visitorId, event]);
    if (existing) return false;
    await connection.execute('INSERT INTO listing_analytics_events(listing_id,visitor_id,event_type,occurred_at) VALUES (?,?,?,UTC_TIMESTAMP(3))',
        [listingId, visitorId, event]);
    return true;
}

async function phone(listingId, visitorId) {
    if (!visitorId) return;
    try {
        await transaction(async connection => {
            const [[listing]] = await connection.execute(
                `SELECT l.id FROM listings l JOIN users u ON u.id=l.user_id AND u.status='active'
                 WHERE l.id=? AND l.user_id<>? AND ${publicListing} FOR UPDATE`, [listingId, visitorId]);
            if (listing) await recordRepeatable(connection, listingId, visitorId, 'phone_reveal');
        });
    } catch (error) { logError('ANALYTICS_PHONE', error); }
}

async function favorite(listingId, visitorId, event) {
    try {
        await db.execute(`INSERT INTO listing_analytics_events(listing_id,visitor_id,event_type,occurred_at)
            SELECT l.id,?,?,UTC_TIMESTAMP(3) FROM listings l WHERE l.id=? AND l.user_id<>?`,
            [visitorId, event, listingId, visitorId]);
    } catch (error) {
        if (error.code !== 'ER_DUP_ENTRY') logError('ANALYTICS_FAVORITE', error);
    }
}

const metrics = ['views','visitors','favorites','removed','phones','contacts','buyers','conversion'];
const listingFields = `l.id,l.title,l.status,l.category_id,l.price,l.currency,DATE_FORMAT(l.published_at,'%Y-%m-%d') AS published_at,l.moderation_locked,l.views AS legacy_views,
    (SELECT image_path FROM listing_images WHERE listing_id=l.id ORDER BY sort_order,id LIMIT 1) AS image,
    (SELECT COUNT(*) FROM favorites WHERE listing_id=l.id) AS saved`;
const counts = `COUNT(CASE WHEN e.kind='view' THEN 1 END) AS views,
    COUNT(DISTINCT CASE WHEN e.kind='view' THEN e.visitor END) AS visitors,
    COUNT(CASE WHEN e.kind='favorite_add' THEN 1 END) AS favorites,
    COUNT(CASE WHEN e.kind='favorite_remove' THEN 1 END) AS removed,
    COUNT(CASE WHEN e.kind='phone_reveal' THEN 1 END) AS phones,
    COUNT(CASE WHEN e.kind='contact' THEN 1 END) AS contacts,
    COUNT(DISTINCT CASE WHEN e.kind='contact' THEN e.visitor END) AS buyers,
    100 * COUNT(DISTINCT CASE WHEN e.kind='contact' AND EXISTS (
        SELECT 1 FROM events v WHERE v.kind='view' AND v.listing_id=e.listing_id AND v.visitor=e.visitor
        AND v.at<=e.at) THEN e.visitor END) /
        NULLIF(COUNT(DISTINCT CASE WHEN e.kind='view' THEN e.visitor END),0) AS \x60conversion\x60`;

const firstBuyerMessage = `JOIN messages m ON m.id=(SELECT m1.id FROM messages m1 WHERE m1.conversation_id=c.id
    AND m1.sender_id=c.buyer_id ORDER BY m1.id LIMIT 1)`;

function periodQuery(owner, start, end, listingId) {
    return {
        sql: `WITH owned AS (SELECT id FROM listings WHERE user_id=? ${listingId ? 'AND id=?' : ''}),
            events AS (
                SELECT a.listing_id,a.visitor_id AS visitor,a.event_type AS kind,a.occurred_at AS at
                FROM owned o JOIN listing_analytics_events a ON a.listing_id=o.id WHERE a.occurred_at>=? AND a.occurred_at<?
                UNION ALL
                SELECT c.listing_id,c.buyer_id,'contact',m.created_at
                FROM owned o JOIN conversations c ON c.listing_id=o.id AND c.seller_id=?
                ${firstBuyerMessage}
                WHERE m.created_at>=? AND m.created_at<?
            ) `,
        values: [owner, ...(listingId ? [listingId] : []), start, end, owner, start, end]
    };
}

async function platformTimeline(start, end, minimum) {
    const [rows] = await db.execute(`SELECT DATE_FORMAT(occurred_at,'%Y-%m-%d') AS day,
        COUNT(CASE WHEN event_type='view' THEN 1 END) AS views,
        COUNT(CASE WHEN event_type='favorite_add' THEN 1 END) AS favorites,
        COUNT(CASE WHEN event_type='phone_reveal' THEN 1 END) AS phones
        FROM listing_analytics_events WHERE occurred_at>=? AND occurred_at<? GROUP BY day`, [start,end]);
    const [[coverage]] = await db.execute(`SELECT DATE_FORMAT(occurred_at,'%Y-%m-%d') AS first_day
        FROM listing_analytics_events WHERE occurred_at>=? ORDER BY occurred_at LIMIT 1`,[minimum]);
    const [contacts] = await db.execute(`SELECT DATE_FORMAT(m.created_at,'%Y-%m-%d') AS day,COUNT(*) AS contacts
        FROM conversations c ${firstBuyerMessage} WHERE m.created_at>=? AND m.created_at<? GROUP BY day`,[start,end]);
    return {rows,contacts,firstDay:coverage?.first_day};
}

async function listing(owner, id) {
    const [[row]] = await db.execute(`SELECT ${listingFields} FROM listings l WHERE l.user_id=? AND l.id=?`, [owner,id]);
    return row;
}

function normalize(row) {
    return Object.fromEntries(metrics.map(key => [key, row[key] == null && key === 'conversion' ? null : Number(row[key] || 0)]));
}

async function timeline(owner, period, listingId) {
    const current = periodQuery(owner, period.start, period.end, listingId);
    const previous = periodQuery(owner, period.previous, period.start, listingId);
    const [totals, comparison, daily] = await Promise.all([
        db.execute(current.sql + 'SELECT ' + counts + ' FROM events e', current.values),
        period.previous ? db.execute(previous.sql + 'SELECT ' + counts + ' FROM events e', previous.values) : null,
        db.execute(current.sql + `SELECT DATE_FORMAT(e.at,'%Y-%m-%d') AS day,
            COUNT(CASE WHEN e.kind='view' THEN 1 END) AS views,
            COUNT(DISTINCT CASE WHEN e.kind='view' THEN e.visitor END) AS visitors,
            COUNT(CASE WHEN e.kind='favorite_add' THEN 1 END) AS favorites,
            COUNT(CASE WHEN e.kind='phone_reveal' THEN 1 END) AS phones,
            COUNT(CASE WHEN e.kind='contact' THEN 1 END) AS contacts
            FROM events e GROUP BY day ORDER BY day`, current.values)
    ]);
    const byDay = new Map(daily[0].map(row => [row.day, normalize(row)]));
    const series = [];
    for (let day = Date.parse(period.start); day < Date.parse(period.end); day += 86400000) {
        const date = new Date(day).toISOString().slice(0,10);
        series.push({ day: date, ...byDay.get(date) || normalize({}) });
    }
    return { totals: normalize(totals[0][0]), previous: comparison ? normalize(comparison[0][0]) : null, series };
}

async function listings(owner, period, { search, status, category, sort, page }) {
    const clauses = ['l.user_id=?'];
    const args = [owner];
    if (search) { clauses.push('LOCATE(?, l.title)>0'); args.push(search); }
    if (status) { clauses.push('l.status=?'); args.push(status); }
    if (category) { clauses.push('l.category_id=?'); args.push(category); }
    const where = clauses.join(' AND ');
    const [[{ total }]] = await db.execute('SELECT COUNT(*) AS total FROM listings l WHERE ' + where, args);
    const totalPages = Math.ceil(Number(total)/20);
    page = Math.min(page,totalPages || 1);
    const current = periodQuery(owner, period.start, period.end);
    const order = metrics.includes(sort) ? 'm.`' + sort + '` DESC, l.id DESC' : 'l.id DESC';
    const [items] = await db.execute(current.sql + `, measured AS (
        SELECT e.listing_id,${counts} FROM events e GROUP BY e.listing_id
    ) SELECT ${listingFields},${metrics.map(key => 'm.`' + key + '`').join(',')}
      FROM listings l LEFT JOIN measured m ON m.listing_id=l.id
      WHERE ${where} ORDER BY ${order} LIMIT 20 OFFSET ?`, [...current.values,...args,(page-1)*20]);
    const [top] = await db.execute(current.sql + `, ranked AS (
        SELECT e.listing_id,${counts} FROM events e GROUP BY e.listing_id
    ) SELECT l.id,l.title,r.* FROM ranked r JOIN listings l ON l.id=r.listing_id
      WHERE r.${period.top}>0 ORDER BY r.${period.top} DESC,l.id DESC LIMIT 5`, current.values);
    return { items: items.map(item => ({...item,...normalize(item)})), top, page, totalPages };
}

async function prune() {
    for (let batch=0; batch<10; batch++) {
        const [result] = await db.execute('DELETE FROM listing_analytics_events WHERE occurred_at<UTC_DATE()-INTERVAL 89 DAY ORDER BY occurred_at LIMIT 1000');
        if (result.affectedRows < 1000) return;
    }
}

module.exports = { publicListing, metrics, recordRepeatable, phone, favorite, listing, timeline, platformTimeline, listings, prune };

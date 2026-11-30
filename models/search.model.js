const db = require('../config/db');
const { brandFields, like } = require('../services/smartSearch');

async function brandValues(query, countryId) {
    const [rows] = await db.execute(
        `SELECT DISTINCT candidate.text_value AS label
         FROM (SELECT listing_id,text_value FROM listing_attributes
               WHERE field_key IN ${brandFields} AND text_value LIKE ? ESCAPE '!' LIMIT 160) candidate
         JOIN listings l ON l.id=candidate.listing_id AND l.status='active' AND l.moderation_locked=0
              AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))
         JOIN users u ON u.id=l.user_id AND u.status='active'
         JOIN countries co ON co.id=l.country_id AND co.is_active=1
         JOIN categories c ON c.id=l.category_id AND c.is_active=1
         ${countryId == null ? '' : 'WHERE l.country_id=?'}
         ORDER BY label LIMIT 16`, [like(query) + '%', ...(countryId == null ? [] : [countryId])]);
    return rows.map(row => row.label);
}

async function cities(query, countryId) {
    const [rows] = await db.execute(
        `SELECT ci.id,ci.name,ci.country_id,co.code AS country_code,co.name AS country
         FROM cities ci JOIN countries co ON co.id=ci.country_id AND co.is_active=1
         WHERE ci.is_active=1 AND ci.name LIKE ? ESCAPE '!' ${countryId == null ? '' : 'AND ci.country_id=?'}
         ORDER BY ci.name,ci.id LIMIT 4`, [like(query) + '%', ...(countryId == null ? [] : [countryId])]);
    return rows;
}

module.exports = { brandValues, cities };

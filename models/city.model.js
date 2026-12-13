
const db = require('../config/db');

const cache = require('../services/publicCache').createCache('cities by country', { limit:64, ttl:15000 });
async function getCitiesByCountry(countryId) {
    return cache.get(countryId,()=>readCities(countryId));
}

async function readCities(countryId) {
    const [rows] = await db.execute(
        `SELECT ci.id, ci.name
         FROM cities ci JOIN countries co ON co.id=ci.country_id AND co.is_active=1
         WHERE ci.country_id = ? AND ci.is_active = 1
         ORDER BY ci.name`,
        [countryId]
    );

    return rows;
}

module.exports = { getCitiesByCountry, invalidate:cache.invalidate };

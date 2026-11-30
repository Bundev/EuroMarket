
const db = require('../config/db');

async function getCitiesByCountry(countryId) {
    const [rows] = await db.execute(
        `SELECT ci.id, ci.name
         FROM cities ci JOIN countries co ON co.id=ci.country_id AND co.is_active=1
         WHERE ci.country_id = ? AND ci.is_active = 1
         ORDER BY ci.name`,
        [countryId]
    );

    return rows;
}

module.exports = { getCitiesByCountry };

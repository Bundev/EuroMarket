const db = require('../config/db');
const i18n = require('../services/i18n');

const legacy = { public:i18n.keys, admin:i18n.keys, publicDefault:'ru', adminDefault:'ru', configured:false };
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const allowed = (value, defaultLanguage) => {
    const list = parse(value);
    if (!Array.isArray(list) || !list.length || !list.every(i18n.valid) || !list.includes(defaultLanguage)) {
        throw new Error('Invalid market language settings');
    }
    return list;
};

async function read(connection = db, lock = false) {
    try {
        const [[row]] = await connection.query('SELECT public_languages,admin_languages,public_default,admin_default FROM market_locale_settings WHERE id=1' +
            (lock ? ' FOR UPDATE' : ''));
        if (!row && lock) throw Object.assign(new Error('marketSettingsMigration'),{status:409});
        if (!row) return legacy;
        return { public:allowed(row.public_languages,row.public_default),admin:allowed(row.admin_languages,row.admin_default),
            publicDefault:row.public_default,adminDefault:row.admin_default,configured:true };
    } catch (error) {
        if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
        if (lock) throw Object.assign(new Error('marketSettingsMigration'),{status:409});
        return legacy;
    }
}

const activeCountry = (listing = 'l') => 'EXISTS (SELECT 1 FROM countries market_country WHERE market_country.id=' + listing + '.country_id AND market_country.is_active=1)';

module.exports = { read, activeCountry, legacy };

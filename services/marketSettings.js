const db = require('../config/db');
const i18n = require('../services/i18n');
const { createCache } = require('./publicCache');
const locales = createCache('market languages', { limit:1, ttl:15000 });
const countries = createCache('countries', { limit:1, ttl:15000 });
const countryLookup = createCache('country code lookup', { limit:676, ttl:5000 });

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

const publicLanguages = () => locales.get('public',()=>read());
const publicCountries = () => countries.get('active',async()=>{
    const [rows]=await db.query('SELECT id,code,name,currency,language FROM countries WHERE is_active=1 ORDER BY name');
    return rows;
});
async function countriesFor(code) {
    const rows=await publicCountries();
    if(typeof code!=='string' || !/^[A-Z]{2}$/.test(code) || rows.some(row=>row.code===code)) return rows;
    const country=await countryLookup.get(code,async()=>{
        const [[match]]=await db.execute('SELECT id FROM countries WHERE code=? AND is_active=1',[code]);
        return match;
    });
    if(!country)return rows;
    countries.invalidate();
    return publicCountries();
}
function invalidate() { locales.invalidate(); countries.invalidate(); countryLookup.invalidate(); }
const activeCountry = (listing = 'l') => 'EXISTS (SELECT 1 FROM countries market_country WHERE market_country.id=' + listing + '.country_id AND market_country.is_active=1)';

module.exports = { read, publicLanguages, countriesFor, invalidate, activeCountry, legacy };

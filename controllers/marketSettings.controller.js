const { randomUUID } = require('node:crypto');
const db = require('../config/db');
const settings = require('../services/marketSettings');
const { mutate } = require('../models/admin.model');
const i18n = require('../services/i18n');

const path = '/admin/market-settings';
const reject = (key='checkRequestParameters') => { throw Object.assign(new Error(key),{status:400}); };
const flag = code => /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...Array.from(code,c=>127397+c.charCodeAt(0))) : '';

async function page(req,res) {
    const config = await settings.read();
    if (!config.configured) return res.status(503).send(res.locals.tr('marketSettingsMigration'));
    const [countries] = await db.query(`SELECT c.id,c.code,c.name,c.currency,c.language,c.is_active,
        (SELECT COUNT(*) FROM cities WHERE country_id=c.id) AS cities,
        (SELECT COUNT(*) FROM listings WHERE country_id=c.id) AS listings
        FROM countries c ORDER BY c.name,c.code`);
    const languageName = new Intl.DisplayNames([res.locals.contentLocale.language],{type:'language'});
    const name = code => languageName.of(code) || code;
    const language = res.locals.contentLocale.language;
    const matches = (...values) => values.some(value=>String(value).toLocaleLowerCase(language).includes(q.toLocaleLowerCase(language)));
    const q = typeof req.query.q==='string' ? req.query.q.trim().slice(0,100) : '';
    const tab = req.query.tab==='languages' ? 'languages' : 'countries';
    res.render('admin/market-settings',{tab,q,config,countries:countries.filter(row=>matches(row.code,row.name,res.locals.countryName(row.code,row.name))),
        languages:i18n.keys.map(code=>({code,label:name(code),native:i18n.languages[code],match:matches(code,name(code),i18n.languages[code])})),
        languageName:name,flag});
}

async function country(req,res) {
    const id = Number(req.params.id);
    const active = req.body?.active;
    if (!Number.isInteger(id) || id<1 || id>4294967295 || !['0','1'].includes(active)) return reject();
    await mutate(Number(res.locals.admin.id),'market_country',id,'marketSettingsTitle',randomUUID(),async connection=>{
        await settings.read(connection,true);
        const [[row]] = await connection.execute('SELECT id,code,is_active FROM countries WHERE id=? FOR UPDATE',[id]);
        if (!row) reject();
        if (active==='0' && row.is_active) {
            const [[count]] = await connection.query('SELECT COUNT(*) AS total FROM countries WHERE is_active=1');
            if (count.total<=1) reject('marketLastCountry');
        }
        await connection.execute('UPDATE countries SET is_active=? WHERE id=?',[Number(active),id]);
        return {before:row,after:{...row,is_active:Number(active)}};
    });
    settings.invalidate();
    require('../models/city.model').invalidate();
    require('../services/overviewSnapshots').invalidate();
    res.redirect(303,path);
}

async function languages(req,res) {
    const config = {
        public:[].concat(req.body?.public_languages || []),
        admin:[].concat(req.body?.admin_languages || []),
        publicDefault:req.body?.public_default,
        adminDefault:req.body?.admin_default
    };
    if (![config.public,config.admin].every(list=>list.length && list.length===new Set(list).size && list.every(i18n.completeLanguage)) ||
        !config.public.includes(config.publicDefault) || !config.admin.includes(config.adminDefault)) return reject('marketLanguageInvalid');
    await mutate(Number(res.locals.admin.id),'market_languages',1,'marketSettingsTitle',randomUUID(),async connection=>{
        const before = await settings.read(connection,true);
        await connection.execute('UPDATE market_locale_settings SET public_languages=?,admin_languages=?,public_default=?,admin_default=? WHERE id=1',
            [JSON.stringify(config.public),JSON.stringify(config.admin),config.publicDefault,config.adminDefault]);
        return {before,after:config};
    });
    settings.invalidate();
    res.redirect(303,path+'?tab=languages');
}

module.exports = { page,country,languages };

const { randomUUID, createHmac, timingSafeEqual } = require('node:crypto');
const db = require('../config/db');
const transaction = require('../config/transaction');
const commercial = require('../models/siteCommercial.model');
const visits = require('./siteVisits');
const joinSlotLookup = require('./publicCache').coalesce(128);

const placements = ['home','category','search','listing'];
const campaignStatuses = ['draft','scheduled','active','paused','completed'];
const eligibility = `p.enabled=1 AND r.kind='advertising' AND r.status='approved'
    AND a.status IN ('active','scheduled') AND UTC_TIMESTAMP()>=a.starts_at AND UTC_TIMESTAMP()<a.ends_at`;
const from = `FROM site_ad_campaigns a JOIN site_ad_placements p ON p.code=a.placement
    JOIN site_commercial_requests r ON r.id=a.request_id JOIN site_public_images i ON i.id=a.image_id`;
const mac = body => createHmac('sha256',process.env.SESSION_SECRET).update('site-ad:'+body).digest();
function token(ad, country, category) {
    const body = Buffer.from(JSON.stringify([ad.id,country || '',category || 0,Date.now()+30*60000,randomUUID()])).toString('base64url');
    return body+'.'+mac(body).toString('base64url');
}

function decode(value) {
    if (typeof value!=='string' || value.length>360 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value)) return null;
    const [body,signature] = value.split('.');
    if (!timingSafeEqual(mac(body),Buffer.from(signature,'base64url'))) return null;
    const data = JSON.parse(Buffer.from(body,'base64url').toString());
    return data[3]>Date.now() ? data : null;
}

async function homeCampaigns(connection,ids,country,language) {
    const [rows]=await connection.query(`SELECT a.id,a.image_id,a.destination,i.alt_text,r.company ${from}
        WHERE ${eligibility} AND a.placement='home' AND a.id IN (?)
          AND a.city_id IS NULL AND a.category_id IS NULL
          AND (a.country IS NULL OR a.country=?) AND (a.locale IS NULL OR a.locale=?)`,[ids,country||null,language]);
    return rows;
}

async function once(connection,nonce,event) {
    const [row]=await connection.execute('INSERT IGNORE INTO site_ad_measurements(nonce,event) VALUES (?,?)',[nonce,event]);
    return Boolean(row.affectedRows);
}
async function record(connection,campaign,country,category,event) {
    const impression=Number(event==='impression');
    await connection.execute(`INSERT INTO site_ad_daily(campaign_id,day,country,category_id,impressions,clicks)
        VALUES (?,UTC_DATE(),?,?,?,?) ON DUPLICATE KEY UPDATE impressions=impressions+VALUES(impressions),clicks=clicks+VALUES(clicks)`,
    [campaign,country,category,impression,1-impression]);
}

async function slot(req,res,placement,scope = {}) {
    const {country,city,category,exclude=[]} = scope;
    return commercial.whenInstalled(async () => {
        const parameters = [placement,country || null,city || null,category || null,res.locals.contentLocale.language,...exclude];
        const [[ad]] = await joinSlotLookup(JSON.stringify(parameters),()=>db.execute(`SELECT a.id,a.title,a.image_id,a.destination,i.alt_text,r.company ${from}
            WHERE ${eligibility} AND a.placement=? AND (a.country IS NULL OR a.country=?)
              AND (a.city_id IS NULL OR a.city_id=?) AND (a.category_id IS NULL OR a.category_id=?)
              AND (a.locale IS NULL OR a.locale=?)
              ${exclude.length?'AND a.id NOT IN ('+exclude.map(()=>'?').join(',')+')':''} ORDER BY a.priority DESC,a.id DESC LIMIT 1`,
        parameters));
        if (!ad) return null;
        return {...ad,token:visits.isBot(req.get('User-Agent'))?null:token(ad,country,category)};
    },null);
}

async function measure(req,event) {
    const data = decode(event==='click'?req.params.token:req.body?.token);
    if (!data) return null;
    const [campaign,country,category,,nonce] = data;
    return commercial.whenInstalled(() => transaction(async connection => {
        const [[ad]] = await connection.execute(`SELECT a.destination ${from} WHERE a.id=? AND ${eligibility}`,[campaign]);
        if (!ad) return null;
        if (!visits.isBot(req.get('User-Agent')) && req.get('Sec-Purpose')!=='prefetch' && req.get('Purpose')!=='prefetch') {
            if(await once(connection,nonce,event))await record(connection,campaign,country,category,event);
        }
        return ad.destination;
    }),null);
}

async function report() {
    const [rows] = await db.query(`SELECT d.day,a.title,p.code AS placement,d.country,c.name AS category,
        d.impressions,d.clicks,d.clicks/NULLIF(d.impressions,0) AS ctr
        FROM site_ad_daily d JOIN site_ad_campaigns a ON a.id=d.campaign_id
        JOIN site_ad_placements p ON p.code=a.placement LEFT JOIN categories c ON c.id=d.category_id
        WHERE d.day>=UTC_DATE()-INTERVAL 365 DAY ORDER BY d.day DESC,a.id,d.country,d.category_id LIMIT 10000`);
    return rows;
}

async function prune() {
    await commercial.whenInstalled(()=>db.query('DELETE FROM site_ad_measurements WHERE created_at<UTC_TIMESTAMP()-INTERVAL 1 DAY ORDER BY created_at LIMIT 10000'),null);
}

module.exports = { placements,campaignStatuses,slot,measure,report,prune,homeCampaigns,once,record };

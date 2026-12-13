const db = require('../config/db');
const transaction = require('../config/transaction');
const seo = require('./seo');
const settings = require('./seoSettings');
const i18n = require('./i18n');
const {createCache} = require('./publicCache');
const metrics = require('./performanceMetrics');
const log = require('./logError');
const {setTimeout: delay} = require('node:timers/promises');

const availability = createCache('regional SEO schema', {limit:1,ttl:15000});
const pageCache = createCache('regional SEO pages', {limit:512,ttl:60000});
const inventoryCache = createCache('regional SEO inventory', {limit:1,ttl:60000});
const linksCache = createCache('regional SEO links', {limit:300,ttl:60000});
let demand = null;
const pattern = /^\/market\/([a-z]{2})(?:\/city\/([1-9]\d{0,9}))?(?:\/category\/([a-zA-Z0-9_-]{1,100}))?$/;
const key = (country,city,category) => [country,city,category].join(':');

function parse(path) {
    const match = pattern.exec(path);
    return match && {code:match[1].toUpperCase(),city:Number(match[2]||0),slug:match[3]||''};
}

function pathFor(code,city,slug) {
    return '/market/'+code.toLowerCase()+(city?'/city/'+city:'')+(slug?'/category/'+slug:'');
}

async function installed() {
    return availability.get('installed',async()=>{
        const [[row]]=await db.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('seo_region_policy','seo_region_pages')");
        return Number(row.n)===2;
    });
}

async function resolve(path) {
    const region=parse(path);
    if(!region)return null;
    const [[row]]=await db.execute(
        "SELECT co.id,co.code,co.name,ci.id AS city_id,c.id AS category_id FROM countries co "+
        "LEFT JOIN cities ci ON ci.id=? AND ci.country_id=co.id AND ci.is_active=1 "+
        "LEFT JOIN categories c ON c.slug=? AND c.is_active=1 WHERE co.code=? AND co.is_active=1",
        [region.city,region.slug,region.code]);
    return row && (!region.city || row.city_id) && (!region.slug || row.category_id) ? row : null;
}

const dimensions = "FROM seo_region_pages p JOIN countries co ON co.id=p.country_id AND co.is_active=1 "+
    "LEFT JOIN cities ci ON ci.id=p.city_id AND ci.country_id=co.id AND ci.is_active=1 "+
    "LEFT JOIN categories c ON c.id=p.category_id AND c.is_active=1 ";
const activeDimensions = 'WHERE (p.city_id=0 OR ci.id IS NOT NULL) AND (p.category_id=0 OR c.id IS NOT NULL)';

async function rows() {
    if(!await installed())return [];
    return inventoryCache.get('pages',async()=>{
        const [pages]=await db.query("SELECT p.*,co.code,co.name AS country,ci.name AS city,c.slug,c.name AS category "+dimensions+activeDimensions+
            " AND p.listings>0 ORDER BY p.country_id,p.city_id,p.category_id");
        return pages.map(row=>({...row,path:pathFor(row.code,row.city_id,row.slug)}));
    });
}

async function details(country,city,category) {
    if(!await installed())return {admitted:false};
    return pageCache.get(key(country,city,category),async()=>{
        const [[row]]=await db.execute("SELECT p.*,policy.min_keep FROM seo_region_policy policy LEFT JOIN seo_region_pages p "+
            "ON p.country_id=? AND p.city_id=? AND p.category_id=? WHERE policy.id=1",[country,city,category]);
        return row || {admitted:false};
    });
}

function exclusion(config,market,row,language,available) {
    if(!market.public.includes(language) || !available.includes(language))return 'seoRegionLocaleUnavailable';
    if(row.duplicate_scope)return 'seoDuplicatePage';
    if(!row.admitted)return 'seoRegionBelowThreshold';
    const override=settings.page(config,language,row.path);
    if(override?.index_mode==='noindex' || config.robots.some(rule=>seo.localePath(language,row.path).startsWith(rule)))return 'seoNoIndex';
    if(row.sellers<2 && !override?.seo_text)return 'seoRegionExcluded';
    return null;
}

function languages(config,market,row,available=i18n.keys) {
    if(!row.admitted || !config?.enabled)return [];
    return market.public.filter(language=>!exclusion(config,market,row,language,available));
}

async function inventory(config,market) {
    if(!config?.enabled)return [];
    if(!await installed())return [];
    const [pages,[translations]]=await Promise.all([rows(),db.query('SELECT category_id,locale FROM category_translations')]);
    const variants=new Map();
    for(const row of translations){
        if(!variants.has(row.category_id))variants.set(row.category_id,['ru']);
        variants.get(row.category_id).push(row.locale);
    }
    return pages.map(row=>{
        const localized=row.category_id?(variants.get(row.category_id)||['ru']):i18n.keys;
        return {...row,localized,languages:languages(config,market,row,localized)};
    });
}

function visible(row,counts,categories) {
    const city=Number(row.city_id),category=Number(row.category_id);
    const parent=categories.get(category);
    const related=[
        city && counts.get(key(row.country_id,0,category)),
        category && counts.get(key(row.country_id,city,0)),
        parent && counts.get(key(row.country_id,city,parent))
    ].filter(Boolean);
    return !related.some(item=>Number(item.listings)===Number(row.listings));
}

async function refresh() {
    if(!await installed()||metrics.underPressure()||metrics.poolStatus().some(pool=>pool.queued))return false;
    const lock=await db.getConnection();
    let owned=false;
    try{
        const [[claim]]=await lock.query("SELECT IF(IS_FREE_LOCK(CONCAT('euromarket-backup:',DATABASE())) AND "+
            "IS_FREE_LOCK(CONCAT('euromarket-migration-job:',DATABASE())),GET_LOCK(CONCAT('avizo:seo:',DATABASE()),0),0) AS owned");
        owned=Boolean(claim.owned);
        if(!owned)return false;
        const [[policy]]=await db.query('SELECT min_open,min_keep FROM seo_region_policy WHERE id=1');
        const [countries]=await db.query('SELECT id FROM countries WHERE is_active=1 ORDER BY id');
        const [categories]=await db.query('SELECT id,parent_id FROM categories WHERE is_active=1');
        const parents=new Map(categories.map(row=>[row.id,row.parent_id]));
        for(const country of countries){
            if(metrics.underPressure()||metrics.poolStatus().some(pool=>pool.queued))return false;
            const [counts]=await db.query("SET STATEMENT max_statement_time=12 FOR WITH RECURSIVE lineage AS ("+
                "SELECT id AS leaf,id,parent_id,0 AS level FROM categories WHERE is_active=1 UNION ALL "+
                "SELECT a.leaf,c.id,c.parent_id,a.level+1 FROM lineage a JOIN categories c ON c.id=a.parent_id AND c.is_active=1 WHERE a.level<11), "+
                "active_listings AS (SELECT l.id,l.user_id,l.country_id,COALESCE(ci.id,0) AS city_id,l.category_id FROM listings l "+
                "JOIN users u ON u.id=l.user_id AND u.status='active' JOIN categories c ON c.id=l.category_id AND c.is_active=1 "+
                "LEFT JOIN cities ci ON ci.id=l.city_id AND ci.country_id=l.country_id AND ci.is_active=1 "+
                "WHERE l.country_id=? AND l.status='active' AND l.moderation_locked=0 AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))), "+
                "rollup_listings AS (SELECT l.*,0 AS node FROM active_listings l UNION ALL SELECT l.*,a.id FROM active_listings l JOIN lineage a ON a.leaf=l.category_id), "+
                "dimensions AS (SELECT country_id,city_id,node,user_id FROM rollup_listings WHERE city_id<>0 UNION ALL SELECT country_id,0,node,user_id FROM rollup_listings) "+
                "SELECT country_id,city_id,node AS category_id,COUNT(*) AS listings,COUNT(DISTINCT user_id) AS sellers FROM dimensions GROUP BY country_id,city_id,node",[country.id]);
            const byKey=new Map(counts.map(row=>[key(row.country_id,row.city_id,row.category_id),row]));
            await transaction(async conn=>{
                const [prior]=await conn.execute('SELECT city_id,category_id FROM seo_region_pages WHERE country_id=? AND admitted=1',[country.id]);
                const admitted=new Set(prior.map(row=>key(country.id,row.city_id,row.category_id)));
                await conn.execute('DELETE FROM seo_region_pages WHERE country_id=?',[country.id]);
                const values=counts.map(row=>{
                    const minimum=admitted.has(key(row.country_id,row.city_id,row.category_id))?policy.min_keep:policy.min_open;
                    const distinctScope=visible(row,byKey,parents);
                    return [row.country_id,row.city_id,row.category_id,row.listings,row.sellers,Number(row.listings>=minimum && distinctScope),Number(!distinctScope)];
                });
                for(let n=0;n<values.length;n+=500)
                    await conn.query('INSERT INTO seo_region_pages(country_id,city_id,category_id,listings,sellers,admitted,duplicate_scope) VALUES ?',[values.slice(n,n+500)]);
            });
            await delay(50);
        }
        await db.query('UPDATE seo_region_policy SET refreshed_at=UTC_TIMESTAMP(3) WHERE id=1');
        pageCache.invalidate();
        inventoryCache.invalidate();
        linksCache.invalidate();
        return true;
    }finally{
        if(owned){
            try{await lock.query("SELECT RELEASE_LOCK(CONCAT('avizo:seo:',DATABASE()))");}
            catch(error){lock.destroy();throw error;}
        }
        lock.release();
    }
}

async function startRefresh() {
    if(!await installed())return;
    const [[row]]=await db.query('SELECT refreshed_at IS NULL OR refreshed_at<UTC_TIMESTAMP(3)-INTERVAL 15 MINUTE AS due FROM seo_region_policy WHERE id=1');
    if(row?.due && await refresh())await refreshDemand();
    else if(!demand && !metrics.underPressure() && !metrics.poolStatus().some(pool=>pool.queued))await refreshDemand();
}

function start() {
    let active;
    const tick=()=>{if(!active)active=startRefresh().catch(error=>log('SEO_REGION',error)).finally(()=>{active=null;});};
    const timer=setInterval(tick,60000).unref();
    return async()=>{clearInterval(timer);await active;};
}

async function refreshDemand(){
    const [source]=await db.query("SET STATEMENT max_statement_time=5 FOR SELECT country_id,city_id,category_id,SUM(searches) AS searches,SUM(empty_searches) AS empty_searches "+
        "FROM catalog_activity_daily WHERE day>=UTC_DATE()-INTERVAL 29 DAY AND country_id<>0 GROUP BY country_id,city_id,category_id")
        .catch(error=>{if(error.code==='ER_NO_SUCH_TABLE')return [[]];throw error;});
    demand=new Map(source.map(row=>[key(row.country_id,row.city_id,row.category_id),row]));
}

async function report(config,market,locale,q='',page=1) {
    if(!await installed())return null;
    const [[policy]]=await db.query('SELECT * FROM seo_region_policy WHERE id=1');
    const pages=await inventory(config,market);
    const matching=pages.filter(row=>[row.path,row.country,row.city,row.category].join(' ').toLowerCase().includes(q.toLowerCase()));
    const pageCount=Math.max(1,Math.ceil(matching.length/50));
    const current=Math.min(pageCount,Math.max(1,Math.floor(Number(page)||1)));
    const selected=matching.slice((current-1)*50,current*50);
    const [[audit]]=await db.query("SELECT id FROM seo_audit_runs WHERE automation_state='done' ORDER BY id DESC LIMIT 1");
    const observations=new Map();
    if(audit && selected.length){
        const paths=selected.map(row=>seo.localePath(locale,row.path));
        const [records]=await db.query("SELECT path,JSON_LENGTH(result) AS issues FROM seo_audit_urls WHERE run_id=? AND checked=1 AND skipped IS NULL AND url_key IN (?)",
            [audit.id,paths.map(value=>require('node:crypto').createHash('sha256').update(value).digest())]);
        for(const row of records)observations.set(row.path,Number(row.issues));
    }
    return {policy,total:pages.length,indexed:pages.filter(row=>row.languages.includes(locale)).length,
        active:pages.filter(row=>!row.city_id&&!row.category_id).reduce((sum,row)=>sum+Number(row.listings),0),
        withoutDescription:pages.filter(row=>!settings.page(config,locale,row.path)?.seo_text).length,
        current,pageCount,auditId:audit?.id,demandReady:Boolean(demand),pages:selected.map(row=>({...row,
            ...demand?.get(key(row.country_id,row.city_id,row.category_id)),audit:observations.get(seo.localePath(locale,row.path)),
            custom:Boolean(settings.page(config,locale,row.path)?.seo_text),reason:exclusion(config,market,row,locale,row.localized)}))};
}

async function related(config,market,locale,{country=0,city=0,category=0}={}) {
    if(!config?.enabled || !await installed())return [];
    const candidates=await linksCache.get(locale+':'+key(country,city,category),async()=>{
        const [result]=await db.execute("SELECT p.*,co.code,co.name AS country,ci.name AS city,c.slug,COALESCE(ct.name,c.name) AS category,ct.category_id IS NOT NULL AS translated "+
            dimensions+'LEFT JOIN category_translations ct ON ct.category_id=c.id AND ct.locale=? '+activeDimensions+" AND p.admitted=1 AND ("+
            "(?=0 AND p.city_id=0 AND p.category_id=?) OR "+
            "(?<>0 AND p.country_id=? AND ((p.city_id<>? AND p.category_id=?) OR (p.city_id=? AND p.category_id<>?)))) "+
            "ORDER BY p.listings DESC,p.city_id,p.category_id,p.country_id LIMIT 24",
            [locale,country,category,country,country,city,category,city,category]);
        return result.map(row=>({...row,path:pathFor(row.code,row.city_id,row.slug)}));
    });
    return candidates.filter(row=>(!row.category_id || locale==='ru' || row.translated) && languages(config,market,row).includes(locale)).slice(0,8);
}

module.exports={parse,pathFor,resolve,installed,details,languages,inventory,refresh,start,report,related};

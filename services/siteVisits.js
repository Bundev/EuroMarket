const { createHmac } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const db = require('../config/db');
const logError = require('./logError');

const cache = new Map();
const visitorRate = new Map();
let installed, anonymousInstalled, checkedAt = 0;
const cookie = (req,name) => new RegExp('(?:^|;\\s*)'+name+'=([^;]+)').exec(req.get('Cookie')||'')?.[1];
const regionalPath=/^\/market\/[a-z]{2}(?:\/city\/[1-9]\d{0,9})?(?:\/category\/[a-zA-Z0-9_-]{1,100})?$/;
const permittedPath = path => path==='/' || path==='/search' || regionalPath.test(path) ||
    /^\/category\/[a-zA-Z0-9_-]+$/.test(path) || /^\/listing\/[1-9]\d{0,9}\/[^/?#]+$/.test(path) ||
    /^\/users\/[1-9]\d{0,9}$/.test(path);
function pathKind(path) {
    if(path==='/')return ['home',null];
    if(path==='/search')return ['search',null];
    const category=/^\/category\/([a-zA-Z0-9_-]+)$/.exec(path);
    if(category||regionalPath.test(path))return ['category',null];
    const listing=/^\/listings?\/([1-9]\d*)(?:\/|$)/.exec(path);
    if(listing)return ['listing',Number(listing[1])];
    return ['seller',Number(/^\/users\/([1-9]\d*)$/.exec(path)?.[1])];
}
const isBot = agent => !agent || /bot|crawl|spider|slurp|bingpreview|headless|lighthouse|uptime|monitor|preview|facebookexternalhit|curl|wget|python|undici/i.test(agent);
const deviceOf = agent => /ipad|tablet|kindle|silk|android(?!.*mobile)/i.test(agent)?'tablet':
    /iphone|ipod|android.*mobile|mobile/i.test(agent)?'mobile':
    /windows|macintosh|linux|x11/i.test(agent)?'desktop':'unknown';
const browserOf = agent => /Edg\//i.test(agent)?'Edge':/OPR\//i.test(agent)?'Opera':
    /Firefox\//i.test(agent)?'Firefox':/Chrome\//i.test(agent)?'Chrome':/Safari\//i.test(agent)?'Safari':'Unknown';
const osOf = agent => /Windows/i.test(agent)?'Windows':/Android/i.test(agent)?'Android':
    /iPhone|iPad|iPod/i.test(agent)?'iOS':/Mac OS X/i.test(agent)?'macOS':/Linux/i.test(agent)?'Linux':'Unknown';
function sourceOf(req) {
    if ([...new URLSearchParams(req.originalUrl.split('?')[1]||'').keys()].some(key=>/^utm_(source|medium|campaign)$/.test(key))) return 'campaign';
    try {
        const referrer=new URL(req.get('Referer')||'');
        if (referrer.hostname===req.hostname) return 'direct';
        const host=referrer.hostname.toLowerCase();
        const searchHost=host.replace(/^www\./,'');
        if (['http:','https:'].includes(referrer.protocol)&&(
            /^google\.(?:com|de|pl|com\.ua|at|fr|es|it|co\.uk|ca|nl|be|ch|cz|sk|ro|se|no|fi|dk|ie|pt|gr|ru|com\.tr|com\.au)$/.test(searchHost) ||
            /^(?:bing\.com|duckduckgo\.com|search\.yahoo\.com|yandex\.(?:com|ru)|ecosia\.org)$/.test(searchHost))) return 'search';
        if (/(^|\.)(facebook|instagram|tiktok|pinterest|reddit|x|twitter|linkedin)\./.test(host)) return 'social';
        return ['http:','https:'].includes(referrer.protocol)?'referral':'direct';
    } catch { return 'direct'; }
}
function countryOf(req) {
    const trusted=req.app.get('trust proxy fn');
    if (!trusted || !trusted(req.socket.remoteAddress,0)) return null;
    const value=req.get('CF-IPCountry');
    return /^[A-Z]{2}$/.test(value||'') && value!=='XX' ? value : null;
}
const resCountry = req => /^[A-Z]{2}$/.test(req.res.locals.selectedCountry||'') ? req.res.locals.selectedCountry : null;
async function enabled() {
    if (Date.now()-checkedAt<30000) return installed;
    const [[row]]=await db.query(`SELECT SUM(TABLE_NAME<>'site_traffic_hourly') AS n,
        MAX(TABLE_NAME='site_traffic_hourly') AS anonymous FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
        AND TABLE_NAME IN ('site_visitors','site_visits','site_page_views','site_presence','site_daily_rollups','site_traffic_hourly')`);
    installed=Number(row.n)===5;anonymousInstalled=installed&&Boolean(Number(row.anonymous));checkedAt=Date.now();return installed;
}
async function anonymousEnabled() {await enabled();return anonymousInstalled;}
function invalidate() {checkedAt=0;installed=undefined;anonymousInstalled=undefined;}
const optedIn = req => cookie(req,'em_analytics_consent')==='v2';
function identity(req) {
    if (!optedIn(req)) return null;
    const id=cookie(req,'em_analytics_id');
    if (!/^[a-f0-9]{32}$/.test(id||'') || !process.env.SESSION_SECRET) return null;
    return createHmac('sha256',process.env.SESSION_SECRET).update(id).digest();
}
function limit(hash,path) {
    const now=Date.now(),key=hash.toString('hex')+':'+path;
    const previous=cache.get(key);
    if (previous && now-previous<10000) return false;
    if (cache.size>20000) for(const [item,time] of cache) if(now-time>60000)cache.delete(item);
    if (cache.size>25000) return false;
    const visitor=hash.toString('hex'),rate=visitorRate.get(visitor);
    if(rate && now-rate.start<60000 && rate.count>=30)return false;
    if(visitorRate.size>20000)for(const [item,value] of visitorRate)if(now-value.start>60000)visitorRate.delete(item);
    if(visitorRate.size>25000)return false;
    visitorRate.set(visitor,rate&&now-rate.start<60000?{start:rate.start,count:rate.count+1}:{start:now,count:1});
    cache.set(key,now);return true;
}
async function capturePage(req) {
    const admin=req.session?.user?.role==='admin'||req.res.locals.user?.role==='admin';
    const measurement = !admin && req.catalogMeasurement && await require('../models/catalogAnalytics.model').enabled() ? req.catalogMeasurement : null;
    const searchKey = measurement?.signature || null;
    const [searchDetails, searchTextAvailable] = searchKey ? await Promise.all([
        require('../models/catalogZeroResults.model').detailsAvailable(),
        require('../models/catalogSearchQueries.model').textAvailable()
    ]) : [];
    return {measurement,searchKey,searchDetails,searchTextAvailable};
}

async function retryDeadlock(work) {
    for(let attempt=0;;attempt++) {
        try { return await work(); }
        catch(error) {
            // InnoDB has rolled back the deadlock victim. Connection and commit failures are not replayed.
            if(error.code!=='ER_LOCK_DEADLOCK' || attempt===2)throw error;
            await delay(25*(attempt+1));
        }
    }
}

async function record(req,hash,path) {
    const {measurement,searchDetails,searchTextAvailable}=await capturePage(req);
    let searchKey=measurement?.signature || null;
    const connection=await db.getConnection();
    try {
        await connection.beginTransaction();
        await connection.execute(`INSERT INTO site_visitors(visitor_hash,first_seen,last_seen) VALUES (?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))
            ON DUPLICATE KEY UPDATE last_seen=UTC_TIMESTAMP(3)`,[hash]);
        await connection.execute(`INSERT INTO site_presence(visitor_hash,visit_id,last_seen,authenticated)
            VALUES (?,0,UTC_TIMESTAMP(3),?) ON DUPLICATE KEY UPDATE last_seen=UTC_TIMESTAMP(3),authenticated=VALUES(authenticated)`,
            [hash,Boolean(req.session?.user)]);
        const [[presence]]=await connection.execute('SELECT visit_id,last_seen FROM site_presence WHERE visitor_hash=? FOR UPDATE',[hash]);
        const [[active]]=presence.visit_id ? await connection.execute(
            'SELECT id,last_seen>UTC_TIMESTAMP(3)-INTERVAL 30 MINUTE AS is_recent FROM site_visits WHERE id=? AND visitor_hash=? FOR UPDATE',
            [presence.visit_id,hash]) : [[]];
        const recent=Boolean(active?.is_recent);
        let visitId;
        if (recent) {
            visitId=active.id;
            if (searchKey) {
                const [[prior]] = await connection.execute(
                    `SELECT viewed_at>UTC_TIMESTAMP(3)-INTERVAL 10 SECOND AS recent FROM site_page_views
                     WHERE visit_id=? AND catalog_search_key=?`, [visitId,searchKey]);
                if (prior?.recent) { await connection.commit(); return; }
                if (prior) searchKey = null;
            } else {
                const [[duplicate]]=await connection.execute(`SELECT id FROM site_page_views WHERE visit_id=? AND page_path=?
                    AND viewed_at>UTC_TIMESTAMP(3)-INTERVAL 10 SECOND LIMIT 1 FOR UPDATE`,[visitId,path]);
                if(duplicate){await connection.commit();return;}
            }
            await connection.execute('UPDATE site_visits SET last_seen=UTC_TIMESTAMP(3),page_count=LEAST(page_count+1,65535),authenticated=authenticated OR ? WHERE id=?',
                [Boolean(req.session?.user),visitId]);
        } else {
            const agent=req.get('User-Agent')||'';
            const [added]=await connection.execute(`INSERT INTO site_visits
                (visitor_hash,started_at,last_seen,page_count,authenticated,source,country,device,browser,os,locale)
                VALUES (?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),1,?,?,?,?,?,?,?)`,
                [hash,Boolean(req.session?.user),sourceOf(req),countryOf(req),deviceOf(agent),browserOf(agent),osOf(agent),
                    req.res.locals.contentLocale?.language||'uk']);
            visitId=added.insertId;
        }
        await connection.execute('UPDATE site_presence SET visit_id=?,last_seen=UTC_TIMESTAMP(3),authenticated=? WHERE visitor_hash=?',
            [visitId,Boolean(req.session?.user),hash]);
        await insertPage(connection,req,path,visitId,{measurement,searchDetails,searchTextAvailable,searchKey});
        await connection.commit();
        require('./sellerConversion').observe(req,req.session?.user?.id);
    } catch(error) {await connection.rollback();throw error;}
    finally {connection.release();}
}

async function insertPage(connection,req,path,visitId,{measurement,searchDetails,searchTextAvailable,searchKey},bucket=null) {
    const [kind,targetId]=pathKind(path);
    const selectedCountry=resCountry(req);
    const fields = ['visit_id','page_path','page_kind','target_id','catalog_country','locale'];
    const values = [visitId,path,kind,targetId,selectedCountry,req.res.locals.contentLocale?.language||'uk'];
    if (measurement) {
        fields.push('catalog_category_id','catalog_country_id','catalog_city_id','catalog_search_key','catalog_empty','catalog_phrase');
        values.push(measurement.categoryId ?? null,measurement.countryId ?? null,measurement.cityId ?? null,
            searchKey, Boolean(searchKey && measurement.empty), searchKey ? measurement.phrase : null);
        if (searchKey && searchTextAvailable) {
            fields.push('catalog_search_text');
            values.push(measurement.searchText);
        }
        if (searchKey && searchDetails) {
            fields.push('catalog_replay', 'catalog_empty_hint', 'catalog_query_locale');
            values.push(measurement.replay, measurement.hint, measurement.locale);
        }
    }
    values.push(bucket);
    await connection.execute(`INSERT INTO site_page_views (${fields.join(',')},viewed_at)
        VALUES (${fields.map(() => '?').join(',')},COALESCE(?,UTC_TIMESTAMP(3)))`,values);
}

function externalEntry(req) {
    if(req.get('Sec-Fetch-Site')==='same-origin')return false;
    try {
        const host=new URL(req.get('Referer')||'').hostname.toLowerCase();
        return host!==req.hostname.toLowerCase() && host!==new URL(req.res.locals.publicOrigin).hostname.toLowerCase();
    } catch {return true;}
}

async function recordAnonymous(req,path) {
    const bucket=new Date().toISOString().slice(0,13).replace('T',' ')+':00:00';
    const page=await capturePage(req);
    const entry=externalEntry(req);
    await require('../config/transaction')(async connection=>{
        await insertPage(connection,req,path,null,page,bucket);
        if(!entry)return;
        const agent=req.get('User-Agent')||'';
        // Store each coarse dimension separately, without a joint visitor profile.
        const row=(dimension,label)=>[bucket,dimension,label,1];
        await connection.query('INSERT INTO site_traffic_hourly (bucket,dimension,label,entries) VALUES ? ON DUPLICATE KEY UPDATE entries=entries+1',[
            [row('total','all'),row('country',countryOf(req)||'unknown'),row('device',deviceOf(agent)),
                row('source',sourceOf(req)),row('browser',browserOf(agent)),row('os',osOf(agent))]
        ]);
    });
}

function middleware() {
    return async (req,res,next) => {
        const path=req.path;
        if (req.method!=='GET' || path.length>240 || !permittedPath(path) || isBot(req.get('User-Agent')) ||
            require('./catalogSearchMeasurement').prefetch(req) ||
            (process.env.NODE_ENV==='test' && process.env.ANALYTICS_TEST_TRACKING!=='1')) return next();
        const hash=identity(req);
        try {if (!await enabled() || (!hash && !await anonymousEnabled())) return next();}
        catch(error){logError('SITE_VISITS_AVAILABILITY',error);return next();}
        req.catalogMetricsEnabled=true;
        req.catalogAnonymous=!hash;
        res.once('finish',()=>{
            const signature = req.catalogMeasurement?.signature;
            const key = signature ? path + ':' + signature.toString('hex') : path;
            if(res.statusCode!==200)return;
            const [kind,targetId]=pathKind(path);
            const storedPath=kind==='listing'?'/listings/'+targetId:path;
            if(!hash)void retryDeadlock(()=>recordAnonymous(req,storedPath)).catch(error=>logError('SITE_VISITS',error));
            else if(limit(hash,key))void retryDeadlock(()=>record(req,hash,storedPath)).catch(error=>logError('SITE_VISITS',error));
            else require('./sellerConversion').observe(req,req.session?.user?.id);
        });
        next();
    };
}
async function heartbeat(req) {
    const hash=identity(req);
    if(!hash || !await enabled()) return false;
    const [result]=await db.execute(`UPDATE site_presence p JOIN site_visits v ON v.id=p.visit_id AND v.visitor_hash=p.visitor_hash
        SET p.last_seen=UTC_TIMESTAMP(3),p.authenticated=?,v.last_seen=UTC_TIMESTAMP(3)
        WHERE p.visitor_hash=? AND p.last_seen>UTC_TIMESTAMP(3)-INTERVAL 30 MINUTE
          AND p.last_seen<UTC_TIMESTAMP(3)-INTERVAL 20 SECOND`,
        [Boolean(req.session?.user),hash]);
    return result.affectedRows>0;
}
async function rollup(day) {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw new Error('Invalid rollup day');
    const [[visits]]=await db.execute(`SELECT COUNT(*) AS visits,COUNT(DISTINCT visitor_hash) AS visitors,
        COALESCE(SUM(TIMESTAMPDIFF(SECOND,started_at,last_seen)),0) AS duration_seconds,
        COALESCE(SUM(page_count),0) AS page_count FROM site_visits WHERE started_at>=? AND started_at<DATE_ADD(?,INTERVAL 1 DAY)`,[day,day]);
    const [[views]]=await db.execute('SELECT COUNT(*) AS total FROM site_page_views WHERE viewed_at>=? AND viewed_at<DATE_ADD(?,INTERVAL 1 DAY)',[day,day]);
    const entries=await anonymousEnabled() ? (await db.execute("SELECT COALESCE(SUM(entries),0) AS total FROM site_traffic_hourly WHERE dimension='total' AND bucket>=? AND bucket<DATE_ADD(?,INTERVAL 1 DAY)",[day,day]))[0][0].total : 0;
    await db.execute(`INSERT INTO site_daily_rollups(day,visits,visitors,page_views,duration_seconds,page_count,calculated_at)
        VALUES (?,?,?,?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE visits=VALUES(visits),visitors=VALUES(visitors),
        page_views=VALUES(page_views),duration_seconds=VALUES(duration_seconds),page_count=VALUES(page_count),calculated_at=VALUES(calculated_at)`,
        [day,Number(visits.visits)+Number(entries),visits.visitors,views.total,visits.duration_seconds,visits.page_count]);
}
async function maintainData() {
    await require('./siteAds').prune();
    if(!await enabled()) return;
    await require('../models/catalogAnalytics.model').maintain().catch(error=>logError('CATALOG_ANALYTICS_MAINTENANCE',error));
    await require('../models/marketDemand.model').maintain().catch(error=>logError('MARKET_DEMAND_MAINTENANCE',error));
    const [[bounds]]=await db.query(`SELECT
        (SELECT DATE_FORMAT(MAX(day),'%Y-%m-%d') FROM site_daily_rollups) AS last_day,
        (SELECT DATE_FORMAT(MIN(viewed_at),'%Y-%m-%d') FROM site_page_views) AS first_day`);
    const yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10);
    const afterLast=bounds.last_day?new Date(bounds.last_day).getTime()+86400000:NaN;
    const first=bounds.first_day?new Date(bounds.first_day).getTime():NaN;
    let at=Number.isFinite(afterLast)?afterLast:first;
    for(let count=0;Number.isFinite(at)&&at<=Date.parse(yesterday)&&count<90;count++,at+=86400000)
        await rollup(new Date(at).toISOString().slice(0,10));
    await require('./seoOrganicConversions').prune();
    await db.query('DELETE FROM site_visits WHERE started_at<UTC_TIMESTAMP(3)-INTERVAL 90 DAY ORDER BY id LIMIT 1000');
    await db.query('DELETE FROM site_visitors WHERE last_seen<UTC_TIMESTAMP(3)-INTERVAL 90 DAY LIMIT 1000');
    await db.query('DELETE FROM site_presence WHERE last_seen<UTC_TIMESTAMP(3)-INTERVAL 1 DAY LIMIT 1000');
}
async function maintenance() {
    const connection=await db.getConnection();
    const lock='avizo-site-analytics:'+process.env.DB_NAME;
    let owned=false, usable=true;
    try {
        const [[row]]=await connection.execute('SELECT GET_LOCK(?,0) AS acquired',[lock]);
        owned=Number(row.acquired)===1;
        if(!owned)return false;
        await maintainData();
        return true;
    } finally {
        if(owned) {
            try { await connection.execute('SELECT RELEASE_LOCK(?)',[lock]); }
            catch { usable=false; }
        }
        if(usable)connection.release();
        else connection.destroy();
    }
}

function start() {
    let active;
    const run=require('./performanceMetrics').task('site analytics maintenance',maintenance);
    const tick=()=>{
        if(!active)active=run().catch(error=>logError('SITE_VISITS_MAINTENANCE',error)).finally(()=>{active=null;});
    };
    const timer=setInterval(tick,60*60*1000).unref();
    tick();
    return async()=>{
        clearInterval(timer);
        await active;
    };
}
module.exports={enabled,anonymousEnabled,invalidate,optedIn,identity,permittedPath,isBot,deviceOf,browserOf,osOf,sourceOf,countryOf,
    middleware,heartbeat,rollup,maintenance,start};

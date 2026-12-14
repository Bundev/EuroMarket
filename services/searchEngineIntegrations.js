const crypto=require('node:crypto');
const db=require('../config/db');
const transaction=require('../config/transaction');
const seo=require('./seo');
const http=require('./searchEngineHttp');
const tools=require('./seoSettings');
const google=require('./seoSearchConsole');
const bing=require('./seoBingWebmaster');
const connections=require('./seoConnections');
const log=require('./logError');
const i18n=require('./i18n');
const metrics=require('./performanceMetrics');
const {variantLanguages}=require('../models/translations.model');
const {createCache}=require('./publicCache');

const providers=['google','bing','indexnow','ga4'];
const presence=createCache('search engine schema',{limit:1,ttl:15000});
const preferences=createCache('search engine settings',{limit:1,ttl:5000});
const organicCache=createCache('organic SEO report',{limit:1,ttl:300000});
const json=value=>typeof value==='string'?JSON.parse(value):value;
const hash=value=>crypto.createHash('sha256').update(value).digest();
const publicKey=()=>/^[A-Za-z0-9-]{8,128}$/.test(process.env.SEO_INDEXNOW_KEY||'')?process.env.SEO_INDEXNOW_KEY:null;
const gaConfigured=()=>/^(?:G-[A-Z0-9]{4,20})$/.test(process.env.SEO_GA4_MEASUREMENT_ID||'')&&
    /^[A-Za-z0-9_-]{12,160}$/.test(process.env.SEO_GA4_API_SECRET||'');
const limits={sync:4,sitemap:4,inspect:20,notify:48,verify:12};
const engineProvider=provider=>connections.providers.includes(provider);

function installed(){
    return presence.get('schema',async()=>{
        const [[row]]=await db.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN "+
            "('seo_engine_settings','seo_engine_jobs','seo_engine_usage','seo_engine_reports','seo_engine_inspections','seo_indexnow_changes','seo_indexnow_known')");
        if(Number(row.n)!==7)return false;
        const [[initialized]]=await db.query('SELECT COUNT(*) AS n FROM seo_engine_settings');
        return Number(initialized.n)===providers.length;
    });
}
async function settings(){
    if(!await installed())return {};
    return preferences.get('settings',async()=>{
        const [rows]=await db.query('SELECT provider,enabled FROM seo_engine_settings');
        return Object.fromEntries(rows.map(row=>[row.provider,Boolean(row.enabled)]));
    });
}
function configured(provider,origin,mocks={}){
    if(mocks[provider])return true;
    if(!http.realAllowed(origin))return false;
    if(provider==='google')return google.configured(origin);
    if(provider==='bing')return Boolean(bing.configuration());
    if(provider==='indexnow')return Boolean(publicKey());
    return gaConfigured();
}
async function set(actor,provider,enabled,origin){
    if(!providers.includes(provider)||typeof enabled!=='boolean'||!await installed())return false;
    if(enabled){
        const ready=engineProvider(provider)?await connections.status(provider,origin):null;
        if(ready?(!ready.configured||(ready.revision&&!ready.verified)):!configured(provider,origin))return false;
    }
    await require('../models/admin.model').mutate(actor,'seo_engine_setting',0,provider,crypto.randomUUID(),async conn=>{
        const [[before]]=await conn.execute('SELECT enabled FROM seo_engine_settings WHERE provider=? FOR UPDATE',[provider]);
        await conn.execute('UPDATE seo_engine_settings SET enabled=?,next_sync=NULL WHERE provider=?',[enabled,provider]);
        return {before,after:{provider,enabled}};
    });
    preferences.invalidate();
    return true;
}
async function add(conn,origin,provider,operation,path='',actor=null){
    const pending=hash([origin,provider,operation,path].join('\0'));
    const [row]=await conn.execute('INSERT IGNORE INTO seo_engine_jobs(provider,operation,origin,target_path,pending_key,actor_id,due_at) VALUES (?,?,?,?,?,?,UTC_TIMESTAMP(3))',
        [provider,operation,origin,path,pending,actor]);
    return row.affectedRows===1;
}
async function enqueue(origin,provider,operation,input,actor){
    if(!engineProvider(provider)||!['sync','sitemap','inspect','verify'].includes(operation)||(operation==='inspect'&&provider!=='google'))return 400;
    const path=operation==='inspect'?http.path(input,origin):'';
    if(path===null)return 400;
    const controls=await connections.installed();
    if(operation==='verify'&&!controls)return 409;
    const config=await connections.status(provider,origin);
    if(!config.configured||(operation==='sitemap'&&!config.canSubmit))return 409;
    if(operation!=='verify'){
        if(config.revision&&!config.verified)return 409;
        if(!config.revision&&!(await settings())[provider]){
            if(!controls)return 409;
            const [[last]]=await db.execute("SELECT error_code FROM seo_engine_jobs WHERE provider=? AND origin=? "+
                "AND operation='verify' AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1",[provider,origin]);
            if(!last||last.error_code)return 409;
        }
    }
    let limit=false;
    await require('../models/admin.model').mutate(actor,'seo_engine_job',0,provider+':'+operation,crypto.randomUUID(),async conn=>{
        const [[state]]=await conn.execute('SELECT enabled FROM seo_engine_settings WHERE provider=? FOR UPDATE',[provider]);
        const current=controls?await connections.current(provider,origin):null;
        if((current?.row?.revision||null)!==(config.revision||null)||
            (operation!=='verify'&&!current?.row&&!state.enabled&&!controls))
            throw Object.assign(new Error('seoConsoleDisconnected'),{status:409});
        const [[row]]=await conn.execute('SELECT COUNT(*) AS n FROM seo_engine_jobs WHERE provider=? AND finished_at IS NULL',[provider]);
        limit=Number(row.n)>=60;
        if(!limit)await add(conn,origin,provider,operation,path,actor);
        return {before:null,after:{provider,operation,queued:!limit}};
    });
    return limit?429:303;
}

const detailSchema=createCache('SEO finalization schema',{limit:1,ttl:15000});
function detailsInstalled(){
    return detailSchema.get('details',async()=>{
        const [[row]]=await db.query("SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() "+
            "AND TABLE_NAME='seo_indexnow_known' AND COLUMN_NAME='detail_hash'");
        return Number(row.n)===1;
    });
}
async function detailsFingerprint(conn,id){
    const [photos]=await conn.execute('SELECT image_path FROM listing_images WHERE listing_id=? ORDER BY sort_order,id',[id]);
    const [attributes]=await conn.execute('SELECT field_key,text_value,number_value FROM listing_attributes WHERE listing_id=? ORDER BY field_key',[id]);
    return hash(JSON.stringify([photos,attributes]));
}

async function expand(origin){
    const config=await tools.snapshot();
    const market=await require('./marketSettings').publicLanguages();
    const details=await detailsInstalled();
    return transaction(async conn=>{
        const [changes]=await conn.query('SELECT listing_id,locale,prior_title,prior_locales FROM seo_indexnow_changes ORDER BY listing_id,locale LIMIT 24 FOR UPDATE');
        for(const change of changes){
            const {listing_id:id}=change;
            const [[listing]]=await conn.execute("SELECT l.id,l.title,l.status,l.description FROM listings l "+
                "JOIN countries co ON co.id=l.country_id AND co.is_active=1 JOIN users u ON u.id=l.user_id AND u.status='active' "+
                "WHERE l.id=? AND l.status='active' AND l.moderation_locked=0 AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) "+
                "AND LEFT(l.title,7)<>'[DEMO] '",[id]);
            const [[known]]=await conn.execute('SELECT paths'+(details?',detail_hash':'')+' FROM seo_indexnow_known WHERE listing_id=?',[id]);
            let paths=[],changed=true;
            if(listing){
                const path=seo.listingPath(listing);
                const [ready]=await conn.execute("SELECT locale,source_locale FROM listing_translations WHERE listing_id=? AND status='ready' "+
                    "AND title<>'' AND description<>'' AND source_hash=CONVERT(SHA2(CONCAT(OCTET_LENGTH(?),':',?,?),256) USING ascii) COLLATE ascii_bin",
                    [id,listing.title,listing.title,listing.description]);
                const variants=variantLanguages(ready,true);
                paths=seo.indexLanguages(config,market.public,path,variants.languages,variants.exact)
                    .map(code=>seo.localePath(code,path)).filter(value=>!config.robots.some(rule=>value.startsWith(rule))&&!config.redirects.has(value));
                if(known||paths.length){
                    const value=JSON.stringify(paths);
                    if(details){
                        const fingerprint=await detailsFingerprint(conn,id);
                        if(change.locale==='*'&&known?.detail_hash?.equals(fingerprint)&&JSON.stringify(json(known.paths))===value)changed=false;
                        if(changed)await conn.execute('INSERT INTO seo_indexnow_known(listing_id,paths,detail_hash) VALUES (?,?,?) '+
                            'ON DUPLICATE KEY UPDATE paths=VALUES(paths),detail_hash=VALUES(detail_hash)',[id,value,fingerprint]);
                    }else await conn.execute('INSERT INTO seo_indexnow_known(listing_id,paths) VALUES (?,?) ON DUPLICATE KEY UPDATE paths=VALUES(paths)',[id,value]);
                }
            }else if(known)await conn.execute('DELETE FROM seo_indexnow_known WHERE listing_id=?',[id]);
            const prior=change.prior_title&&!change.prior_title.startsWith('[DEMO] ')
                ? [...new Set([change.locale||'ru',...(json(change.prior_locales)||[])])].filter(i18n.valid).filter(code=>market.public.includes(code))
                    .map(code=>seo.localePath(code,seo.listingPath({id,title:change.prior_title}))) : [];
            for(const path of changed?new Set([...paths,...prior,...(json(known?.paths)||[])]):[]){
                if(http.path(path,origin))await add(conn,origin,'indexnow','notify',path);
            }
            await conn.execute('DELETE FROM seo_indexnow_changes WHERE listing_id=? AND locale=?',[id,change.locale]);
        }
    });
}

function reportState(stored,enabled,ready,failed){
    if(!ready||!enabled)return 'disconnected';
    if(failed)return 'unavailable';
    if(stored)return 'connected';
    return 'configured';
}

function organicReport(){
    return organicCache.get('organic',async()=>{
        const analy=require('./siteVisits');
        if(!await analy.enabled())return null;
        const [daily,landings,actions]=await Promise.all([
            db.query("SELECT DATE_FORMAT(v.started_at,'%Y-%m-%d') AS day,COUNT(*) AS visits, "+
                "SUM(EXISTS(SELECT 1 FROM site_page_views p WHERE p.visit_id=v.id AND p.page_kind='listing')) AS listingVisits "+
                "FROM site_visits v WHERE v.source='search' AND v.started_at>=UTC_DATE()-INTERVAL 28 DAY AND v.started_at<UTC_DATE() GROUP BY day ORDER BY day"),
            db.query("SELECT p.page_path AS path,COUNT(*) AS visits FROM site_visits v JOIN site_page_views p "+
                "ON p.id=(SELECT fp.id FROM site_page_views fp WHERE fp.visit_id=v.id ORDER BY fp.viewed_at,fp.id LIMIT 1) "+
                "WHERE v.source='search' AND v.started_at>=UTC_DATE()-INTERVAL 28 DAY AND v.started_at<UTC_DATE() "+
                "GROUP BY p.page_path ORDER BY visits DESC,p.page_path LIMIT 20"),
            require('./seoOrganicConversions').report()
        ]);
        return {visits:daily[0].reduce((total,row)=>total+Number(row.visits),0),
            listingVisits:daily[0].reduce((total,row)=>total+Number(row.listingVisits),0),
            landings:landings[0],actions,updatedAt:new Date()};
    }).catch(error=>{if(error.code!=='ER_NO_SUCH_TABLE')log('SEO_ORGANIC_REPORT',error);return null;});
}

async function dashboard(origin){
    const available=await installed();
    const state=await settings();
    const flags=Object.fromEntries(providers.map(provider=>[provider,{enabled:Boolean(state[provider]),configured:configured(provider,origin),canSubmit:provider==='google'&&Boolean(google.configuration(origin)?.canSubmit)}]));
    const organic=await organicReport();
    const controls=await connections.installed();
    const connectionState=Object.fromEntries(await Promise.all(connections.providers.map(async provider=>{
        const link=await connections.status(provider,origin);
        Object.assign(flags[provider],{configured:link.configured,canSubmit:link.canSubmit});
        return [provider,link];
    })));
    if(!available)return {available,controls,connectionState,flags,organic,google:{state:'disconnected'},bing:{state:'disconnected'},jobs:[],inspections:[]};
    const [reports,history,inspection]=await Promise.all([
        db.execute("SELECT provider,report,DATE_FORMAT(updated_at,'%Y-%m-%dT%H:%i:%sZ') AS updated_at FROM seo_engine_reports WHERE origin=?",[origin]),
        db.execute("SELECT id,provider,operation,DATE_FORMAT(finished_at,'%Y-%m-%dT%H:%i:%sZ') AS finished_at,error_code,attempts FROM seo_engine_jobs WHERE origin=? ORDER BY id DESC LIMIT 40",[origin]),
        db.execute("SELECT path,report,DATE_FORMAT(updated_at,'%Y-%m-%dT%H:%i:%sZ') AS updated_at FROM seo_engine_inspections WHERE origin=? ORDER BY updated_at DESC LIMIT 15",[origin])
    ]);
    const data={available,controls,connectionState,flags,organic,jobs:history[0],inspections:inspection[0].map(row=>({...row,report:json(row.report)}))};
    for(const provider of ['google','bing']){
        const stored=reports[0].find(row=>row.provider===provider);
        const [[latest]]=await db.execute("SELECT operation,error_code,finished_at FROM seo_engine_jobs WHERE origin=? AND provider=? "+
            "AND operation IN ('sync','verify') AND finished_at IS NOT NULL AND (error_code IS NULL OR error_code<>'cancelled') ORDER BY id DESC LIMIT 1",[origin,provider]);
        const link=connectionState[provider];
        const error=link.revision?link.error:latest?.error_code;
        const verified=link.revision?link.verified:Boolean(stored||latest?.operation==='verify'&&!latest.error_code);
        data[provider]={...json(stored?.report),updatedAt:stored?.updated_at,error,verified,
            state:reportState(verified,flags[provider].enabled||controls,flags[provider].configured,error)};
    }
    const [[queue]]=await db.execute("SELECT COUNT(*) AS pending FROM seo_engine_jobs WHERE origin=? AND provider='indexnow' AND finished_at IS NULL",[origin]);
    data.indexnowPending=Number(queue.pending);
    return data;
}

async function schedule(origin,enabled){
    for(const provider of enabled.filter(value=>value!=='indexnow')){
        await transaction(async conn=>{
            const [row]=await conn.execute('UPDATE seo_engine_settings SET next_sync=UTC_TIMESTAMP(3)+INTERVAL 24 HOUR WHERE provider=? AND enabled=1 AND (next_sync IS NULL OR next_sync<=UTC_TIMESTAMP(3))',[provider]);
            if(row.affectedRows)await add(conn,origin,provider,'sync');
        });
    }
}

async function claim(origin,enabled){
    return transaction(async conn=>{
        const [[job]]=await conn.query("SELECT id,provider,operation,target_path,attempts FROM seo_engine_jobs "+
            "WHERE origin=? AND provider IN (?) AND (provider IN(SELECT provider FROM seo_engine_settings WHERE enabled=1) "+
            "OR (provider IN ('google','bing') AND (operation='verify' OR actor_id IS NOT NULL))) "+
            "AND finished_at IS NULL AND due_at<=UTC_TIMESTAMP(3) ORDER BY due_at,id LIMIT 1 FOR UPDATE",
            [origin,enabled]);
        if(!job)return [];
        const [jobs]=job.provider==='indexnow'?await conn.execute(
            "SELECT id,provider,operation,target_path,attempts FROM seo_engine_jobs WHERE origin=? AND provider='indexnow' "+
            "AND finished_at IS NULL AND due_at<=UTC_TIMESTAMP(3) ORDER BY due_at,id LIMIT 100 FOR UPDATE",[origin]):[[job]];
        const exhausted=jobs.filter(row=>row.attempts>=5).map(row=>row.id);
        if(exhausted.length)await conn.query("UPDATE seo_engine_jobs SET finished_at=UTC_TIMESTAMP(3),error_code='interrupted',pending_key=NULL WHERE id IN (?)",[exhausted]);
        const active=jobs.filter(row=>row.attempts<5);
        if(!active.length)return [];
        await conn.execute('INSERT IGNORE INTO seo_engine_usage(day,provider,operation,requests) VALUES (UTC_DATE(),?,?,0)',[job.provider,job.operation]);
        const [quota]=await conn.execute('UPDATE seo_engine_usage SET requests=requests+1 WHERE day=UTC_DATE() AND provider=? AND operation=? AND requests<?',
            [job.provider,job.operation,limits[job.operation]]);
        const ids=active.map(row=>row.id);
        if(!quota.affectedRows){
            await conn.query("UPDATE seo_engine_jobs SET due_at=UTC_DATE()+INTERVAL 1 DAY,error_code='quota' WHERE origin=? AND provider=? AND operation=? AND finished_at IS NULL AND due_at<=UTC_TIMESTAMP(3)",
                [origin,job.provider,job.operation]);
            return [];
        }
        await conn.query('UPDATE seo_engine_jobs SET attempts=attempts+1,due_at=UTC_TIMESTAMP(3)+INTERVAL 120 SECOND WHERE id IN (?)',[ids]);
        return active;
    });
}

async function deliver(origin,jobs,mocks){
    const first=jobs[0],{provider,operation}=first,fixture=mocks[provider];
    const ids=jobs.map(row=>row.id);
    let connection;
    try{
        let result;
        if(provider==='indexnow'){
            const key=fixture?.key||publicKey();
            const host=http.publicOrigin(origin,Boolean(fixture));
            const paths=jobs.map(row=>http.path(row.target_path,origin)).filter(Boolean);
            if(!key||!host||paths.length!==jobs.length)throw Object.assign(new Error('Invalid IndexNow batch'),{permanent:true});
            await http.request('https://api.indexnow.org/indexnow',{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({host:host.hostname,key,keyLocation:origin+'/'+key+'.txt',urlList:paths.map(path=>origin+path)}),
                transport:fixture?.transport,discardResult:true});
        }else{
            if(operation==='inspect'&&!http.path(first.target_path,origin))throw Object.assign(new Error('Invalid inspection target'),{permanent:true});
            connection=await connections.current(provider,origin);
            const [[active]]=await db.execute('SELECT finished_at FROM seo_engine_jobs WHERE id=?',[first.id]);
            if(!active||active.finished_at)return;
            const effective=fixture?.config&&!connection.row?fixture:
                connection.config?{config:connection.config,transport:fixture?.transport}:fixture;
            if(!effective)throw Object.assign(new Error('Search engine credentials unavailable'),{engineStatus:403});
            result=provider==='google'?await google.execute(origin,operation,first.target_path,effective):await bing.execute(origin,operation,effective);
        }
        await transaction(async conn=>{
            if(connection){
                await conn.execute('SELECT enabled FROM seo_engine_settings WHERE provider=? FOR UPDATE',[provider]);
                const [[active]]=await conn.execute('SELECT finished_at FROM seo_engine_jobs WHERE id=? FOR UPDATE',[first.id]);
                if(!active||active.finished_at)return;
                if(connection.row&&['sync','verify'].includes(operation))
                    await conn.execute('UPDATE seo_engine_connections SET verified_at=UTC_TIMESTAMP(3),error_code=NULL WHERE provider=? AND revision=?',
                        [provider,connection.row.revision]);
            }
            if(result&&operation==='sync')await conn.execute('INSERT INTO seo_engine_reports(provider,origin,updated_at,report) VALUES (?,?,UTC_TIMESTAMP(3),?) '+
                'ON DUPLICATE KEY UPDATE origin=VALUES(origin),updated_at=VALUES(updated_at),report=VALUES(report)',[provider,origin,JSON.stringify(result)]);
            if(result&&operation==='inspect')await conn.execute('INSERT INTO seo_engine_inspections(path_key,path,origin,updated_at,report) VALUES (?,?,?,UTC_TIMESTAMP(3),?) '+
                'ON DUPLICATE KEY UPDATE updated_at=VALUES(updated_at),report=VALUES(report)',[hash(origin+first.target_path),first.target_path,origin,JSON.stringify(result)]);
            await conn.query('UPDATE seo_engine_jobs SET pending_key=NULL,error_code=NULL,finished_at=UTC_TIMESTAMP(3) WHERE id IN (?)',[ids]);
        });
    }catch(error){
        const status=error.engineStatus;
        const temporary=!error.permanent&&(!status||[408,425,429].includes(status)||status>=500);
        const retry=jobs.filter(row=>temporary&&row.attempts<4).map(row=>row.id);
        const failed=ids.filter(id=>!retry.includes(id));
        const code=status?'http_'+status:error.permanent?'invalid':'unavailable';
        const seconds=Math.min(86400,Math.max(Number(error.retryAfter||0),60*2**Math.max(...jobs.map(row=>row.attempts))));
        if(retry.length)await db.query('UPDATE seo_engine_jobs SET error_code=?,due_at=UTC_TIMESTAMP(3)+INTERVAL ? SECOND WHERE id IN (?) AND finished_at IS NULL',[code,seconds,retry]);
        if(failed.length)await db.query('UPDATE seo_engine_jobs SET error_code=?,finished_at=UTC_TIMESTAMP(3),pending_key=NULL WHERE id IN (?) AND finished_at IS NULL',[code,failed]);
        if(connection?.row&&['sync','verify'].includes(operation))await db.execute('UPDATE seo_engine_connections SET verified_at=NULL,error_code=? WHERE provider=? AND revision=?',
            [code,provider,connection.row.revision]);
    }
}

async function tick(origin,options={}){
    const mocks=process.env.NODE_ENV==='test'?(options.mocks||{}):{};
    if((!Object.keys(mocks).length&&!http.realAllowed(origin))||!http.publicOrigin(origin,Object.keys(mocks).length>0)||
        require('../config/poolOptions').application.connectionLimit<2||metrics.poolStatus().some(pool=>pool.queued>0)||!await installed())return false;
    const state=await settings();
    const ready=await Promise.all(connections.providers.map(async provider=>{
        if(mocks[provider])return provider;
        const link=await connections.status(provider,origin);
        return link.configured?provider:null;
    }));
    const enabled=ready.filter(Boolean);
    if(state.indexnow&&configured('indexnow',origin,mocks))enabled.push('indexnow');
    if(!enabled.length)return false;
    const conn=await db.getConnection();
    let held=false,usable=true;
    try{
        const [[lock]]=await conn.query("SELECT IF(IS_FREE_LOCK(CONCAT('euromarket-backup:',DATABASE())) AND "+
            "IS_FREE_LOCK(CONCAT('euromarket-migration-job:',DATABASE())),GET_LOCK(CONCAT('avizo:search-engines:',DATABASE()),0),0) AS held");
        held=Boolean(lock.held);
        if(!held)return false;
        if(options.schedule!==false)await schedule(origin,enabled.filter(provider=>state[provider]));
        if(enabled.includes('indexnow'))await expand(origin);
        const jobs=await claim(origin,enabled);
        if(!jobs.length)return false;
        await deliver(origin,jobs,mocks);
        return true;
    }finally{
        if(held)try{await conn.query("SELECT RELEASE_LOCK(CONCAT('avizo:search-engines:',DATABASE()))");}catch{usable=false;}
        if(usable)conn.release();else conn.destroy();
    }
}
function start(origin){
    let active;
    const run=metrics.task('search engine synchronization',()=>tick(origin));
    const timer=setInterval(()=>{
        if(!active)active=run().catch(error=>log('SEO_ENGINES',error)).finally(()=>{active=null;});
    },30000).unref();
    return async()=>{clearInterval(timer);await active;};
}
async function proof(req,res,next){
    const key=publicKey();
    if(!key||req.params.proof!==key||!configured('indexnow',res.locals.publicOrigin)||!(await settings()).indexnow)return next();
    return res.set('Cache-Control','no-store').type('text/plain').send(key);
}
module.exports={installed,settings,configured,set,enqueue,dashboard,tick,start,proof,add,invalidateSettings:()=>preferences.invalidate()};

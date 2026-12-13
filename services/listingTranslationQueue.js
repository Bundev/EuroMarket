const {randomUUID,createHash}=require('node:crypto');
const db=require('../config/db');
const transaction=require('../config/transaction');
const model=require('../models/translations.model');
const providers=require('./translationProviders');
const market=require('./marketSettings');
const {valid}=require('./i18n');
const metrics=require('./performanceMetrics');
const log=require('./logError');
const {createCache}=require('./publicCache');

const schema=createCache('listing translation schema',{limit:1,ttl:15000});
const config=createCache('listing translation policy',{limit:1,ttl:15000});
const parsed=value=>typeof value==='string'?JSON.parse(value):value;
const guard=(status,message)=>Object.assign(new Error(message),{status});
const visible="l.status='active' AND l.moderation_locked=0 AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND u.status='active' AND co.is_active=1";
const joins=' FROM listings l JOIN users u ON u.id=l.user_id JOIN countries co ON co.id=l.country_id ';
const select='SELECT l.id,l.user_id,l.title,l.description,l.published_at,COALESCE((SELECT a.text_value FROM listing_attributes a WHERE a.listing_id=l.id AND a.field_key=\'device_color\'),\'\') AS color';

function installed(){
    return schema.get('feature',async()=>{
        const [[row]]=await db.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('listing_translation_policy','listing_translation_changes','listing_translation_usage','listing_translation_flags')");
        return Number(row.n)===4;
    });
}

async function policy(){
    if(!await installed())return null;
    return config.get('settings',async()=>{
        const [[row]]=await db.query('SELECT * FROM listing_translation_policy WHERE id=1');
        return {...row,languages:parsed(row.languages)};
    });
}

const numbers=['chars_per_day','requests_per_day','chars_per_month','requests_per_month','budget_day_micros','budget_month_micros'];
function settings(input){
    const provider=providers.find(input.provider);
    const enabled=input.enabled==='1';
    const languages=[...new Set([input.languages||[]].flat())];
    const amounts=numbers.map(key=>/^(?:0|[1-9]\d{0,8})$/.test(input[key]||'')?Number(input[key]):NaN);
    if(!['0','1'].includes(input.enabled)||(!provider&&enabled)||!providers.ids.includes(input.provider)||
        languages.some(language=>!valid(language))||!languages.length||amounts.some(amount=>!Number.isSafeInteger(amount)))
        throw guard(400,'autoTranslationInvalid');
    if(amounts[0]>amounts[2]||amounts[1]>amounts[3]||amounts[4]>amounts[5])throw guard(400,'autoTranslationInvalid');
    return {enabled,provider:input.provider,languages,amounts};
}

async function savePolicy(actor,input,journalKey){
    if(!await installed())throw guard(503,'autoTranslationMigration');
    const value=settings(input);
    await require('../models/admin.model').mutate(actor,'listing_translation_policy',1,'autoTranslation',journalKey,async conn=>{
        const [[before]]=await conn.query('SELECT * FROM listing_translation_policy WHERE id=1 FOR UPDATE');
        await conn.execute('UPDATE listing_translation_policy SET enabled=?,provider=?,languages=?,'+
            numbers.map(key=>key+'=?').join(',')+' WHERE id=1',
            [value.enabled,value.provider,JSON.stringify(value.languages),...value.amounts]);
        return {before,after:value};
    });
    config.invalidate();
}

function clean(value){
    return String(value??'').normalize('NFKC')
        .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\uFEFF]/gu,'')
        .replace(/<[^>]+>|https?:\/\/\S+|www\.\S+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|(?:\+?\d[\s().-]*){7,}\d|@[\p{L}\p{N}_]{3,}/giu,' ')
        .replace(/[\x00-\x09\x0B-\x1F\x7F]/g,' ').trim();
}
function payload(source){
    const text={title:clean(source.title),description:clean(source.description),color:clean(source.color)};
    return {text,chars:[...Object.values(text).join('')].length,hash:createHash('sha256').update(JSON.stringify(text)).digest('hex')};
}

async function queue(conn,source,target,providerId,manual=false){
    const content=payload(source), hash=model.fingerprint(source);
    const from=model.detect(source.title+' '+source.description);
    if(!content.text.title||!content.text.description||!from||from===target)return false;
    const [[previous]]=await conn.execute('SELECT provider,source_hash,auto_hash,status,next_attempt_at FROM listing_translations WHERE listing_id=? AND locale=? FOR UPDATE',[source.id,target]);
    if(previous?.provider==='manual')return false;
    if(previous?.auto_hash===content.hash && previous.source_hash===hash && !(manual && previous.status==='failed'))return false;
    await conn.execute("INSERT INTO listing_translations(listing_id,locale,source_locale,title,description,status,source_hash,provider,auto_hash,next_attempt_at) "+
        "VALUES (?,?,?,'','','pending',?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE source_locale=VALUES(source_locale),provider=VALUES(provider),"+
        "status='pending',source_hash=VALUES(source_hash),auto_hash=VALUES(auto_hash),attributes_json=NULL,attempts=0,lease_id=NULL,"+
        "lease_until=NULL,next_attempt_at=VALUES(next_attempt_at),error_code=NULL",
        [source.id,target,from,hash,providerId,content.hash]);
    return true;
}

async function discover(){
    const current=await policy();
    if(!current?.enabled||!providers.find(current.provider))return 0;
    const {public:enabled}=await market.publicLanguages();
    return transaction(async conn=>{
        const [[state]]=await conn.query('SELECT enabled,provider,languages FROM listing_translation_policy WHERE id=1 FOR UPDATE');
        if(!state.enabled||!providers.find(state.provider))return 0;
        const targets=parsed(state.languages).filter(code=>enabled.includes(code));
        if(!targets.length)return 0;
        const [rows]=await conn.query('SELECT listing_id FROM listing_translation_changes ORDER BY changed_at,listing_id LIMIT 24 FOR UPDATE');
        if(!rows.length)return 0;
        let created=0;
        for(const row of rows){
            const [[source]]=await conn.execute(select+joins+' WHERE l.id=? AND '+visible,[row.listing_id]);
            if(!source || source.title.startsWith(require('./demoListings').titlePrefix))continue;
            for(const target of targets)if(await queue(conn,source,target,state.provider))created++;
        }
        await conn.query('DELETE FROM listing_translation_changes WHERE listing_id IN (?)',[rows.map(row=>row.listing_id)]);
        return created;
    });
}

async function requestTranslation(id,target,{owner,admin}={}){
    const state=await policy();
    if(!state?.enabled||!providers.find(state.provider)||!state.languages.includes(target)||
        !(await market.publicLanguages()).public.includes(target))throw guard(409,'autoTranslationUnavailable');
    return transaction(async conn=>{
        const [[source]]=await conn.execute(select+joins+' WHERE l.id=? AND '+visible+' FOR UPDATE',[id]);
        if(!source||(!admin&&Number(source.user_id)!==Number(owner)))throw guard(404,'listingNotFound');
        return queue(conn,source,target,state.provider,true);
    });
}

async function reserve(conn,state,chars,cost){
    const [[day]]=await conn.query("SELECT CAST(UTC_DATE() AS CHAR) AS today, DATE_FORMAT(UTC_DATE(),'%Y-%m-01') AS month");
    for(const [period,start] of [['day',day.today],['month',day.month]]){
        await conn.execute('INSERT IGNORE INTO listing_translation_usage(period,starts_on) VALUES (?,?)',[period,start]);
        const [[row]]=await conn.execute('SELECT chars,requests,reserved_micros FROM listing_translation_usage WHERE period=? AND starts_on=? FOR UPDATE',[period,start]);
        if(Number(row.chars)+chars>state['chars_per_'+period]||Number(row.requests)+1>state['requests_per_'+period]||
            Number(row.reserved_micros)+cost>state['budget_'+period+'_micros'])return false;
    }
    for(const [period,start] of [['day',day.today],['month',day.month]])
        await conn.execute('UPDATE listing_translation_usage SET chars=chars+?,requests=requests+1,reserved_micros=reserved_micros+? WHERE period=? AND starts_on=?',
            [chars,cost,period,start]);
    return true;
}

async function claim(){
    const {public:enabled}=await market.publicLanguages();
    return transaction(async conn=>{
        const [[state]]=await conn.query('SELECT * FROM listing_translation_policy WHERE id=1 FOR UPDATE');
        const provider=state.enabled && providers.find(state.provider);
        const targets=parsed(state.languages).filter(code=>enabled.includes(code));
        if(!provider||!targets.length)return null;
        const [[working]]=await conn.execute("SELECT 1 AS n FROM listing_translations WHERE provider=? AND status='pending' AND lease_until>=UTC_TIMESTAMP(3) LIMIT 1",[provider.id]);
        if(working)return null;
        const [[job]]=await conn.query("SELECT listing_id,locale,source_locale,source_hash,auto_hash,attempts FROM listing_translations "+
            "WHERE provider=? AND status='pending' AND locale IN (?) AND next_attempt_at<=UTC_TIMESTAMP(3) "+
            "AND (lease_until IS NULL OR lease_until<UTC_TIMESTAMP(3)) ORDER BY next_attempt_at,listing_id LIMIT 1 FOR UPDATE",[provider.id,targets]);
        if(!job)return null;
        const [[source]]=await conn.execute(select+joins+' WHERE l.id=? AND '+visible,[job.listing_id]);
        const content=source&&payload(source);
        if(!content||content.hash!==job.auto_hash||model.fingerprint(source)!==job.source_hash||job.attempts>=4){
            const exhausted=job.attempts>=4;
            await conn.execute('UPDATE listing_translations SET status=?,error_code=?,next_attempt_at=NULL,lease_id=NULL,lease_until=NULL WHERE listing_id=? AND locale=?',
                [exhausted?'failed':'outdated',exhausted?'interrupted':'source_changed',job.listing_id,job.locale]);
            return null;
        }
        const cost=provider.maxCostMicros(content.chars);
        if(!Number.isSafeInteger(cost)||cost<0)throw new Error('Invalid translation cost');
        if(!await reserve(conn,state,content.chars,cost)){
            await conn.execute("UPDATE listing_translations SET error_code='limit' WHERE listing_id=? AND locale=? AND (error_code IS NULL OR error_code<>'limit')",
                [job.listing_id,job.locale]);
            return null;
        }
        const lease=randomUUID();
        await conn.execute("UPDATE listing_translations SET attempts=attempts+1,lease_id=?,lease_until=UTC_TIMESTAMP(3)+INTERVAL 60 SECOND,error_code=NULL WHERE listing_id=? AND locale=?",
            [lease,job.listing_id,job.locale]);
        return {...job,lease,content,provider};
    });
}

function busy(){
    return metrics.underPressure()||metrics.poolStatus().some(pool=>pool.queued>0);
}

async function tick(){
    const state=await policy();
    if(!state?.enabled||!providers.find(state.provider)||busy())return false;
    const [[blocked]]=await db.query("SELECT (NOT IS_FREE_LOCK(CONCAT('euromarket-backup:',DATABASE())) OR NOT IS_FREE_LOCK(CONCAT('euromarket-migration-job:',DATABASE()))) AS busy");
    if(blocked.busy)return false;
    await discover();
    if(busy())return false;
    const job=await claim();
    if(!job)return false;
    const params=[job.listing_id,job.locale,job.lease];
    let result;
    try{
        result=await job.provider.translate({source:job.source_locale,target:job.locale,text:job.content.text,signal:AbortSignal.timeout(15000)});
        if(typeof result.title!=='string'||typeof result.description!=='string'||!result.title.trim()||!result.description.trim()||
            result.title.length>200||result.description.length>12000||typeof result.color!=='string'||result.color.length>100)
            throw Object.assign(new Error('Invalid provider response'),{permanent:true});
    }catch(error){
        const retry=!error.permanent&&job.attempts<3;
        await db.execute("UPDATE listing_translations SET status=?,error_code=?,next_attempt_at=IF(?,UTC_TIMESTAMP(3)+INTERVAL ? SECOND,NULL),lease_id=NULL,lease_until=NULL "+
            "WHERE listing_id=? AND locale=? AND lease_id=? AND status='pending'",
            [retry?'pending':'failed',error.permanent?'invalid_output':'provider_unavailable',retry,Math.pow(2,job.attempts)*30,...params]);
        return true;
    }
    await db.execute("UPDATE listing_translations t JOIN listings l ON l.id=t.listing_id "+
        "SET t.title=?,t.description=?,t.attributes_json=?,t.next_attempt_at=NULL,t.lease_id=NULL,t.lease_until=NULL,t.translated_at=UTC_TIMESTAMP(3) "+
        "WHERE t.listing_id=? AND t.locale=? AND t.lease_id=? AND t.status='pending' AND l.status='active' AND l.moderation_locked=0 "+
        "AND BINARY t.source_hash=BINARY SHA2(CONCAT(OCTET_LENGTH(l.title),':',l.title,l.description),256)",
        [result.title,result.description,JSON.stringify(job.content.text.color?{device_color:{original:job.content.text.color,value:result.color}}:{}),...params]);
    return true;
}

function start(){
    let active;
    const poll=()=>{if(!active)active=tick().catch(error=>log('LISTING_TRANSLATION_WORKER',error)).finally(()=>{active=null;});};
    const timer=setInterval(poll,3000).unref();
    return async()=>{clearInterval(timer);await active;};
}

async function dashboard(){
    const current=await policy();
    if(!current)return null;
    const [counts,queue,usage,flags]=await Promise.all([
        db.query("SELECT COUNT(DISTINCT listing_id) AS n FROM listing_translations WHERE status='ready'"),
        db.query("SELECT listing_id,locale,status,error_code,translated_at,attempts,next_attempt_at FROM listing_translations WHERE provider<>'manual' OR status='pending' ORDER BY GREATEST(COALESCE(next_attempt_at,'1000-01-01'),COALESCE(translated_at,'1000-01-01')) DESC LIMIT 100"),
        db.query("SELECT * FROM listing_translation_usage WHERE starts_on IN (UTC_DATE(),DATE_FORMAT(UTC_DATE(),'%Y-%m-01'))"),
        db.query('SELECT listing_id,locale,reason,COUNT(*) AS n,MAX(created_at) AS latest FROM listing_translation_flags GROUP BY listing_id,locale,reason ORDER BY latest DESC LIMIT 100')
    ]);
    return {current,providers:providers.available().map(item=>item.id),total:counts[0][0].n,queue:queue[0],usage:usage[0],flags:flags[0],numbers};
}

// Compatibility for existing consumers until migration 054 installs budget and review controls.
// An adapter must provide a privacy-reviewed preparation step before translation is enabled.
async function runBatch(adapter, limit = 3) {
    if (!adapter || typeof adapter.prepare !== 'function' || typeof adapter.translate !== 'function' ||
        !/^[a-z0-9-]{1,32}$/.test(adapter.name) || adapter.name === 'manual') return 0;
    if(await installed())return 0;
    const [jobs] = await db.execute(
        "SELECT listing_id,locale FROM listing_translations WHERE status='pending' ORDER BY listing_id,locale LIMIT ?",
        [Math.max(1,Math.min(Number.isInteger(limit) ? limit : 3,5))]);
    let processed = 0;
    for (const job of jobs) {
        if (!valid(job.locale)) continue;
        const connection = await db.getConnection();
        const lock = 'em:translation:' + job.listing_id + ':' + job.locale;
        let locked = false;
        try {
            const [[row]] = await connection.execute('SELECT GET_LOCK(?,0) AS acquired',[lock]);
            locked = Boolean(row.acquired);
            if (!locked) continue;
            const [[source]] = await connection.execute(
                `SELECT l.title,l.description,t.source_hash,t.source_locale FROM listing_translations t
                 JOIN listings l ON l.id=t.listing_id JOIN users u ON u.id=l.user_id AND u.status='active'
                 WHERE t.listing_id=? AND t.locale=? AND t.status='pending' AND l.status='active'
                   AND l.moderation_locked=0 AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))`,
                [job.listing_id,job.locale]);
            if (!source) continue;
            const params = [job.listing_id,job.locale,source.source_hash];
            const condition = " WHERE listing_id=? AND locale=? AND source_hash=? AND status='pending'";
            if (model.fingerprint(source) !== source.source_hash) {
                await connection.execute("UPDATE listing_translations SET status='outdated'" + condition,params);
                continue;
            }
            let translated;
            try {
                const payload = await adapter.prepare({ title:source.title,description:source.description,
                    from:source.source_locale || model.detect(source.title + ' ' + source.description),to:job.locale });
                if (payload) translated = await adapter.translate(payload,{ signal:AbortSignal.timeout(8000) });
            } catch { /* Save the status without logging payloads or provider errors. */ }
            if (translated && typeof translated.title === 'string' && translated.title.trim() && translated.title.length <= 200 &&
                typeof translated.description === 'string' && translated.description.length <= 12000) {
                await connection.execute(
                    "UPDATE listing_translations SET title=?,description=?,provider=?,status='ready',translated_at=CURRENT_TIMESTAMP(3)" + condition,
                    [translated.title,translated.description,adapter.name,...params]);
            } else {
                await connection.execute("UPDATE listing_translations SET status='failed',provider=?" + condition,[adapter.name,...params]);
            }
            processed++;
        } finally {
            let reusable = true;
            if (locked) {
                try { await connection.execute('SELECT RELEASE_LOCK(?)',[lock]); }
                catch { reusable = false; }
            }
            if (reusable) connection.release();
            else connection.destroy();
        }
    }
    return processed;
}

module.exports={runBatch,installed,policy,savePolicy,discover,requestTranslation,tick,start,dashboard,payload};

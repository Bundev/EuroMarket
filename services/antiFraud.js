const {createHmac,randomUUID}=require('node:crypto');
const {isIP}=require('node:net');
const db=require('../config/db');
const transaction=require('../config/transaction');
const {createCache}=require('./publicCache');
const metrics=require('./performanceMetrics');
const log=require('./logError');
const {effective,eventTypes,scoreEvent}=require('./antiFraudRules');
const {translate}=require('./i18n');

const policyCache=createCache('anti-fraud policy',{limit:1,ttl:15000});
const buffer=[];
const maxBuffer=512,maxPending=10000,batchSize=16;
const shorteners=new Set(['bit.ly','tinyurl.com','t.co','cutt.ly','t.ly','is.gd']);
const json=value=>typeof value==='string'?JSON.parse(value):value;
const id=value=>Number.isSafeInteger(Number(value))&&Number(value)>0&&Number(value)<=4294967295?Number(value):null;
const hash=(scope,value)=>value&&process.env.SESSION_SECRET?
    createHmac('sha256',process.env.SESSION_SECRET).update(JSON.stringify(['anti-fraud-v1',scope,value])).digest():null;
const normalized=value=>typeof value==='string'?value.slice(0,16000).normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' '):'';
const pressure=()=>metrics.underPressure()||metrics.poolStatus().some(pool=>pool.queued>0);
const counters={dropped:0,ingested:0,lastBatch:0,lastMs:0,error:null};

function suspiciousLink(value){
    if(typeof value!=='string')return false;
    for(const match of value.slice(0,16000).matchAll(/\bhttps?:\/\/[^\s<>"']{1,2048}/giu)){
        try{
            const url=new URL(match[0]);
            const host=url.hostname.toLowerCase().replace(/^www\.|\.$/g,'');
            if(url.username||url.password||isIP(host.replace(/^\[|\]$/g,''))||shorteners.has(host))return true;
        }catch{ /* Malformed URLs do not provide a reliable signal. */ }
    }
    return false;
}

function makeEvent(kind,input={}){
    if(!Object.hasOwn(eventTypes,kind)||!process.env.SESSION_SECRET)return null;
    const type=eventTypes[kind];
    const account=id(input.account),object=id(input.object)||(type==='account'?account:null);
    const source=typeof input.ip==='string'&&isIP(input.ip)?hash('source',input.ip):null;
    const subject=kind==='login_failed'?hash('login',normalized(input.login).slice(0,254)):null;
    const title=['listing_create','listing_edit'].includes(kind)?normalized(input.title):'';
    const content=['message','listing_create','listing_edit'].includes(kind)?normalized(input.content):'';
    const titleHash=title.length>=6?hash('title',title):null;
    const contentHash=content.length>=12?hash('content',content):null;
    const dedupe=hash('dedupe',[kind,account,object,String(input.key||randomUUID()).slice(0,150)]);
    return [dedupe,kind,type,object,account,source,subject,titleHash,contentHash,
        (kind==='message'||type==='listing')&&suspiciousLink((input.title||'')+' '+(input.content||'')),
        new Date().toISOString().slice(0,23).replace('T',' ')];
}

function observe(kind,input){
    const row=makeEvent(kind,input);
    if(!row)return false;
    if(buffer.length>=maxBuffer){counters.dropped++;return false;}
    buffer.push(row);
    return true;
}

function policy(){
    return policyCache.get('policy',async()=>{
        try{
            const [[row]]=await db.query('SELECT * FROM anti_fraud_policy WHERE id=1');
            return row?{...row,rules:effective(json(row.overrides)||{})}:null;
        }catch(error){if(error.code==='ER_NO_SUCH_TABLE')return null;throw error;}
    });
}

async function flush(){
    if(!buffer.length)return 0;
    const control=await policy();
    if(!control?.enabled){buffer.splice(0);return 0;}
    const rows=buffer.splice(0,maxBuffer);
    try{
        const inserted=await transaction(async conn=>{
            const [[fresh]]=await conn.query('SELECT enabled FROM anti_fraud_policy WHERE id=1 FOR UPDATE');
            if(!fresh?.enabled)return 0;
            const [[pending]]=await conn.query('SELECT COUNT(*) AS n FROM anti_fraud_events WHERE evaluated_at IS NULL');
            const limit=Math.max(0,maxPending-Number(pending.n));
            if(rows.length>limit)counters.dropped+=rows.length-limit;
            if(!limit)return 0;
            const [result]=await conn.query(
                'INSERT IGNORE INTO anti_fraud_events(dedupe,kind,object_type,object_id,account_id,source_hash,subject_hash,title_hash,content_hash,risky_link,created_at) VALUES ?',
                [rows.slice(0,limit)]);
            return result.affectedRows;
        });
        counters.ingested+=inserted;
        return inserted;
    }catch(error){
        const available=maxBuffer-buffer.length;
        buffer.unshift(...rows.slice(0,available));
        counters.dropped+=Math.max(0,rows.length-available);
        throw error;
    }
}

async function notify(connection,kind){
    const hour=Math.floor(Date.now()/3600000);
    const [admins]=await connection.query("SELECT id,preferred_locale FROM users WHERE role='admin' AND status='active' ORDER BY id LIMIT 50");
    for(const admin of admins)await require('../models/notification.model').insertEvent(connection,admin.id,'anti-fraud:'+kind+':'+hour,
        translate(admin.preferred_locale||'ru',kind==='error'?'antiFraudWorkerError':'antiFraudAlert'),
        '/admin/security/anti-fraud?tab=queue','listing_status');
}

const lockName="CONCAT('avizo:anti-fraud:',DATABASE())";
async function tick(){
    if(pressure()||require('../config/poolOptions').application.connectionLimit<2)return 0;
    const control=await policy();
    if(!control)return 0;
    await flush();
    if(!control.enabled||pressure())return 0;
    const lock=await db.getConnection();
    let held=false,reuse=true;
    const started=performance.now();
    try{
        const [[row]]=await lock.query("SELECT IF(IS_FREE_LOCK(CONCAT('euromarket-backup:',DATABASE())) AND "+
            "IS_FREE_LOCK(CONCAT('euromarket-migration-job:',DATABASE())),GET_LOCK("+lockName+",0),0) AS held");
        if(!(held=Boolean(row.held)))return 0;
        const chatSecurity=require('./chatSecurity');
        const protectMessages=await chatSecurity.enabled();
        const processed=await transaction(async conn=>{
            if(protectMessages){
                const [[active]]=await conn.query('SELECT enabled FROM anti_fraud_policy WHERE id=1 FOR UPDATE');
                if(!active?.enabled)return 0;
                const [[pending]]=await conn.query('SELECT COUNT(*) AS n FROM anti_fraud_events WHERE evaluated_at IS NULL');
                await chatSecurity.ingest(conn,makeEvent,Math.max(0,maxPending-Number(pending.n)));
            }
            const [events]=await conn.query("SELECT *,DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s.%f') AS stamp,"+
                "TIMESTAMPDIFF(MINUTE,created_at,UTC_TIMESTAMP(3)) AS age_minutes FROM anti_fraud_events "+
                "WHERE evaluated_at IS NULL ORDER BY id LIMIT "+batchSize+" FOR UPDATE");
            let processed=0;
            const alert=new Set();
            for(const event of events){
                if(pressure())break;
                const chat=protectMessages&&event.kind==='message'?await chatSecurity.measure(conn,event,control.rules):null;
                const result=await scoreEvent(conn,event,control,control.rules,chat);
                if(chat)await chatSecurity.saveFacts(conn,event.id,chat.facts);
                await conn.execute('UPDATE anti_fraud_events SET evaluated_at=UTC_TIMESTAMP(3),policy_version=?,score=?,risk=?,reasons=? WHERE id=?',
                    [control.version,result.score,result.level,JSON.stringify(result.reasons),event.id]);
                if(result.level!=='low'){
                    await conn.execute('INSERT INTO anti_fraud_cases(event_id,account_id) VALUES (?,?)',[event.id,event.account_id]);
                    if(['critical','high'].includes(result.level))alert.add(result.level);
                    if(result.reasons.some(reason=>['signupBurst','rateLimitBurst'].includes(reason.rule)&&reason.observed>=2*reason.threshold))alert.add('mass');
                }
                processed++;
            }
            for(const kind of alert)await notify(conn,kind);
            return processed;
        });
        if(processed){
            counters.lastBatch=processed;
            counters.lastMs=Math.round(performance.now()-started);
        }
        await require('./antiFraudListings').tick(control,pressure,notify);
        counters.error=null;
        return processed;
    }finally{
        if(held)try{await lock.query('SELECT RELEASE_LOCK('+lockName+')');}catch{reuse=false;}
        if(reuse)lock.release();else lock.destroy();
    }
}

async function maintain(){
    if(pressure())return;
    const control=await policy();
    if(control){
        await db.execute('DELETE FROM anti_fraud_events WHERE created_at<UTC_TIMESTAMP(3)-INTERVAL ? DAY ORDER BY created_at,id LIMIT 1000',[control.retention_days]);
        await require('./chatSecurity').prune(control.retention_days);
    }
}

function state(){return {...counters,buffered:buffer.length,maxPending};}
function start(){
    let running,lastPrune=0,lastAlert=0;
    const work=metrics.task('anti-fraud analysis',async()=>{
        try{
            await tick();
            if(Date.now()-lastPrune>=60000){await maintain();lastPrune=Date.now();}
        }catch(error){
            counters.error=error.code||'ERROR';
            if(Date.now()-lastAlert>3600000){
                lastAlert=Date.now();
                log('ANTI_FRAUD_WORKER',error);
                await notify(db,'error').catch(()=>{});
            }
            throw error;
        }
    });
    metrics.queue('anti-fraud intake',()=>buffer.length);
    const timer=setInterval(()=>{if(!running)running=work().catch(()=>{}).finally(()=>{running=null;});},2000).unref();
    return async()=>{clearInterval(timer);await running;await flush().catch(error=>log('ANTI_FRAUD_FLUSH',error));};
}
module.exports={observe,policy,flush,tick,maintain,state,start,makeEvent,invalidate:()=>policyCache.invalidate()};

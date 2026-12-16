const {randomUUID}=require('node:crypto');
const db=require('../config/db');
const {mutate}=require('../models/admin.model');
const {createCache}=require('../services/publicCache');
const fraud=require('../services/antiFraud');
const listings=require('../services/antiFraudListings');
const {domain,signalBits}=require('../services/antiFraudListingRules');
const {activeCountry}=require('../services/marketSettings');

const path='/admin/security/anti-fraud';
const cache=createCache('anti-fraud listing overview',{limit:1,ttl:20000});
const decode=value=>typeof value==='string'?JSON.parse(value):value;
const fail=(status,key)=>{throw Object.assign(new Error(key),{status});};
const unsigned=(value,max=4294967295)=>typeof value==='string'&&/^[1-9]\d{0,9}$/.test(value)&&Number(value)<=max?Number(value):null;

async function overview(){
    return cache.get('listings',async()=>{
        const [[summary]]=await db.query(
            "SELECT COUNT(*) AS checked,SUM(e.risk<>'low') AS suspicious,SUM((r.signals & 1)<>0) AS image,SUM((r.signals & 2)<>0) AS text,"+
            "SUM((r.signals & 4)<>0) AS price,SUM((r.signals & 8)<>0) AS link,SUM((r.signals & 16)<>0) AS language,"+
            "SUM(c.review_result='confirmed') AS confirmed,SUM(c.review_result='false_positive') AS falsePositive "+
            'FROM anti_fraud_events e JOIN anti_fraud_listing_reports r ON r.event_id=e.id '+
            'LEFT JOIN anti_fraud_cases c ON c.event_id=e.id WHERE e.created_at>=UTC_DATE()-INTERVAL 6 DAY');
        const [[pending]]=await db.query('SELECT COUNT(*) AS n,SUM(attempts>0) AS retries FROM anti_fraud_listing_queue');
        return {...summary,pending:pending.n,retries:pending.retries,worker:listings.state()};
    });
}

function filters(query){
    const country=unsigned(query.country),category=unsigned(query.category);
    const period=[7,30,90].includes(Number(query.period))?Number(query.period):null;
    const signal=typeof query.signal==='string'&&Object.hasOwn(signalBits,query.signal)?query.signal:null;
    return {country,category,period,signal};
}

async function evidence(event){
    const [[report]]=await db.execute('SELECT * FROM anti_fraud_listing_reports WHERE event_id=?',[event]);
    if(!report)return null;
    const data=decode(report.evidence);
    const ids=[...new Set(data.images.flatMap(match=>[match.image,match.match]))];
    const photos=ids.length?(await db.query("SELECT id,listing_id,image_path FROM listing_images WHERE id IN (?)",[ids]))[0]:[];
    const validPath=row=>row&&/^\/uploads\/listings\/[a-z\d_-]+\.(?:jpe?g|png|webp)$/i.test(row.image_path)?row.image_path:null;
    const files=new Map(photos.map(photo=>[photo.id,photo]));
    return {...report,data:{...data,images:data.images.map(item=>({
        ...item,source:files.get(item.image)?.listing_id===report.listing_id?validPath(files.get(item.image)):null,
        target:files.get(item.match)?.listing_id===item.listing?validPath(files.get(item.match)):null
    }))}};
}

async function moderation(id){
    const config=await settingsAvailable();
    if(!config)return null;
    const [[state]]=await db.execute(
        'SELECT p.review_event,q.listing_id AS pending,l.status,l.moderation_locked,u.status AS seller_status,'+
        'COALESCE(l.expires_at<=UTC_TIMESTAMP(3),0) AS expired,'+activeCountry('l')+' AS active_country FROM listings l JOIN users u ON u.id=l.user_id '+
        'LEFT JOIN anti_fraud_listing_profiles p ON p.listing_id=l.id '+
        'LEFT JOIN anti_fraud_listing_queue q ON q.listing_id=l.id WHERE l.id=?',[id]);
    const [history]=await db.execute(
        'SELECT e.id,e.score,e.risk,e.created_at,r.review_version,r.settings_version,c.review_result FROM anti_fraud_listing_reports r '+
        'JOIN anti_fraud_events e ON e.id=r.event_id LEFT JOIN anti_fraud_cases c ON c.event_id=e.id WHERE r.listing_id=? ORDER BY r.event_id DESC LIMIT 12',[id]);
    const eligible=state&&['active','pending_review'].includes(state.status)&&!state.moderation_locked&&!state.expired&&state.active_country&&state.seller_status==='active';
    const active=eligible&&!state.pending?history.find(item=>item.id===state.review_event&&item.settings_version===config.version):null;
    return {history,active,report:active?await evidence(active.id):null,pending:state?.pending,eligible,enabled:config.enabled};
}

async function settingsAvailable(){
    const config=await listings.settings();
    if(!config)return null;
    const policy=await fraud.policy();
    return {...config,enabled:Boolean(policy?.enabled)};
}

function domainList(input){
    if(typeof input!=='string'||input.length>5000)fail(400,'antiFraudInvalid');
    const entries=[...new Set(input.split(/[\s,]+/u).filter(Boolean).map(domain))];
    if(entries.length>80||entries.includes(null))fail(400,'antiFraudInvalid');
    return entries;
}
async function saveSettings(req,res){
    const version=unsigned(req.body?.version);
    const distance=String(req.body?.distance??'');
    if(!version||!(/^[0-7]$/.test(distance)))fail(400,'antiFraudInvalid');
    const allow=domainList(req.body?.allow);
    const deny=domainList(req.body?.deny);
    if(allow.some(item=>deny.includes(item)))fail(400,'antiFraudInvalid');
    await mutate(res.locals.admin.id,'anti_fraud_listing_settings',0,'Anti-Fraud',randomUUID(),async conn=>{
        const [[prior]]=await conn.query('SELECT version,image_distance,allowed_domains,denied_domains FROM anti_fraud_listing_settings WHERE id=1 FOR UPDATE');
        if(!prior||prior.version!==version)fail(409,'antiFraudConflict');
        await conn.execute('UPDATE anti_fraud_listing_settings SET version=version+1,image_distance=?,allowed_domains=?,denied_domains=?,backfill_done=0,backfill_cursor=0 WHERE id=1',
            [Number(distance),JSON.stringify(allow),JSON.stringify(deny)]);
        return {before:prior,after:{version:version+1,image_distance:Number(distance),allowed_domains:allow,denied_domains:deny}};
    });
    res.redirect(303,path+'?tab=settings');
}

async function recheck(req,res){
    const id=unsigned(req.params.id);
    if(!id||!(await settingsAvailable())?.enabled)fail(400,'antiFraudInvalid');
    await mutate(res.locals.admin.id,'anti_fraud_listing_recheck',id,'Anti-Fraud',randomUUID(),async conn=>{
        const [[current]]=await conn.execute("SELECT id FROM listings WHERE id=? AND status IN ('active','pending_review') AND moderation_locked=0 FOR UPDATE",[id]);
        if(!current)fail(409,'antiFraudConflict');
        const [[prior]]=await conn.execute('SELECT force_review FROM anti_fraud_listing_queue WHERE listing_id=? FOR UPDATE',[id]);
        await listings.enqueue(conn,id,true);
        return {before:{listing:id,queued:Boolean(prior)},after:{listing:id,queued:true}};
    });
    cache.invalidate();
    res.redirect(303,'/admin/moderation/'+id);
}

async function isCurrent(conn,id,event){
    const [[locked]]=await conn.execute('SELECT id FROM listings WHERE id=? FOR UPDATE',[id]);
    if(!locked)return false;
    const [[queued]]=await conn.execute('SELECT listing_id FROM anti_fraud_listing_queue WHERE listing_id=? FOR UPDATE',[id]);
    if(queued)return false;
    const [[current]]=await conn.execute(
        'SELECT p.listing_id FROM anti_fraud_listing_profiles p JOIN anti_fraud_listing_reports r ON r.event_id=p.review_event '+
        'JOIN anti_fraud_listing_settings s ON s.id=1 AND s.version=r.settings_version JOIN listings l ON l.id=p.listing_id '+
        'JOIN users u ON u.id=l.user_id WHERE p.listing_id=? AND p.review_event=? AND l.review_version=r.review_version '+
        "AND l.status IN ('pending_review','active') AND l.moderation_locked=0 AND u.status='active' AND "+
        '(l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND '+activeCountry('l'),[id,event]);
    return Boolean(current);
}

module.exports={evidence,moderation,isCurrent,settingsAvailable,overview,filters,saveSettings,recheck,invalidate:()=>cache.invalidate()};

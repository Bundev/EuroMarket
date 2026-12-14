const db=require('../config/db');
const {createHash,randomBytes,randomUUID,timingSafeEqual}=require('node:crypto');
const {seal,unseal}=require('./backupDriveCrypto');
const {createCache}=require('./publicCache');
const http=require('./searchEngineHttp');
const google=require('./seoSearchConsole');
const bing=require('./seoBingWebmaster');
const {mutate}=require('../models/admin.model');

const providers=['google','bing'];
const callbackPath='/admin/seo/console/google/callback';
const schema=createCache('search connection schema',{limit:1,ttl:15000});
const digest=value=>createHash('sha256').update(value).digest();
const key=()=>/^[a-f0-9]{64}$/i.test(process.env.SEO_ENGINE_VAULT_KEY||'')?Buffer.from(process.env.SEO_ENGINE_VAULT_KEY,'hex'):null;
const context=(provider,origin,resource)=>JSON.stringify(['search-engine-credentials-v1',provider,origin,resource]);
const reject=(status,message)=>{throw Object.assign(new Error(message),{status});};

function installed(){
    return schema.get('connections',async()=>{
        const [[row]]=await db.query("SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() "+
            "AND TABLE_NAME='seo_engine_connections') AS connection_table, (SELECT COUNT(*) FROM information_schema.COLUMNS "+
            "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('seo_engine_jobs','seo_engine_usage') "+
            "AND COLUMN_NAME='operation' AND COLUMN_TYPE LIKE '%verify%') AS queues");
        return Number(row.connection_table)===1&&Number(row.queues)===2;
    });
}

function resources(provider,origin){
    const url=http.publicOrigin(origin);
    if(!url)return [];
    if(provider==='bing')return [origin+'/'];
    if(provider!=='google')return [];
    return [...new Set([origin+'/', 'sc-domain:'+url.hostname, 'sc-domain:'+url.hostname.replace(/^www\./,'')])];
}

async function rowFor(provider,connection=db,lock=false){
    const [[row]]=await connection.execute('SELECT mode,origin,resource,encrypted,revision,verified_at,error_code FROM seo_engine_connections WHERE provider=?'+
        (lock?' FOR UPDATE':''),[provider]);
    return row;
}

async function current(provider,origin){
    const row=await installed()?await rowFor(provider):null;
    const result={row,config:null,challenge:null};
    if(!row||(row.mode==='environment'&&row.origin===origin)){
        result.config=provider==='google'?google.configuration(origin):bing.configuration();
        if(row&&result.config&&row.resource!==(result.config.property||origin+'/'))result.config=null;
        return result;
    }
    if(row.origin!==origin||!resources(provider,origin).includes(row.resource)||!row.encrypted||!key())return result;
    try{
        const credentials=unseal(row.encrypted.toString('utf8'),key(),context(provider,origin,row.resource));
        if(row.mode==='bing_key')result.config={key:credentials.apiKey};
        if(row.mode==='google_oauth'){
            result.challenge={...credentials,property:row.resource,revision:row.revision};
            if(credentials.refreshToken)result.config=result.challenge;
        }
        return result;
    }catch{return result;}
}

async function status(provider,origin){
    const {row,config,challenge}=await current(provider,origin);
    const choices=resources(provider,origin);
    return {mode:row?.mode||'environment',verified:Boolean(row?.verified_at&&row.origin===origin&&config),
        revision:row?.revision,error:row?.origin===origin?row.error_code:null,
        configured:Boolean(config&&http.realAllowed(origin)),canSubmit:provider==='bing'||Boolean(config?.canSubmit),
        choices,externalAllowed:http.realAllowed(origin),resource:choices.includes(row?.resource)?row.resource:choices[0],
        canAuthorize:Boolean(challenge&&http.realAllowed(origin)),canStore:Boolean(key()&&choices.length),
        redirect:choices.length&&provider==='google'?origin+callbackPath:null};
}

async function clearWork(conn,provider){
    await conn.execute('UPDATE seo_engine_settings SET enabled=0,next_sync=NULL WHERE provider=?',[provider]);
    await conn.execute("UPDATE seo_engine_jobs SET finished_at=UTC_TIMESTAMP(3),pending_key=NULL,error_code='cancelled' WHERE provider=? AND finished_at IS NULL",[provider]);
    await conn.execute('DELETE FROM seo_engine_reports WHERE provider=?',[provider]);
    if(provider==='google')await conn.query('DELETE FROM seo_engine_inspections');
}

async function save(actor,origin,{provider,mode,resource,clientId,clientSecret,apiKey,write}){
    if(!providers.includes(provider)||!await installed())reject(409,'seoConnectionMigration');
    const choices=resources(provider,origin);
    if(!choices.length&&mode!=='disconnected')reject(400,'seoConnectionDomain');
    const revision=randomUUID();
    let payload;
    if(mode==='google_oauth'&&provider==='google'){
        if(typeof clientId!=='string'||!/^[A-Za-z0-9_-]{8,180}\.apps\.googleusercontent\.com$/.test(clientId)||
            typeof clientSecret!=='string'||!/^[A-Za-z0-9_-]{8,240}$/.test(clientSecret))
            reject(400,'seoConnectionInvalid');
        payload={clientId,clientSecret,canSubmit:write==='1'};
    }else if(mode==='bing_key'&&provider==='bing'){
        if(typeof apiKey!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(apiKey))reject(400,'seoConnectionInvalid');
        payload={apiKey};
    }else if(mode==='environment'){
        resource=provider==='google'?google.configuration(origin)?.property:origin+'/';
        if(!choices.includes(resource)||(provider==='bing'&&!bing.configuration()))reject(400,'seoConnectionInvalid');
    }else if(mode==='disconnected'){
        resource='';
    }else reject(400,'seoConnectionInvalid');
    if(mode!=='disconnected'&&!choices.includes(resource))reject(400,'seoConnectionDomain');
    if(payload&&!key())reject(409,'seoConnectionVault');
    const encrypted=payload?seal(payload,key(),context(provider,origin,resource)):null;
    await mutate(actor,'seo_connection_setting',0,provider+':'+mode,randomUUID(),async conn=>{
        // Serialize configuration replacement with queue and worker changes.
        await conn.execute('SELECT enabled FROM seo_engine_settings WHERE provider=? FOR UPDATE',[provider]);
        await conn.execute('INSERT INTO seo_engine_connections(provider,origin,resource,mode,encrypted,revision) VALUES (?,?,?,?,?,?) '+
            'ON DUPLICATE KEY UPDATE origin=VALUES(origin),resource=VALUES(resource),mode=VALUES(mode),encrypted=VALUES(encrypted),'+
            'revision=VALUES(revision),pending_state=NULL,pending_until=NULL,verified_at=NULL,error_code=NULL',
            [provider,origin,resource,mode,encrypted,revision]);
        await clearWork(conn,provider);
        return {before:null,after:{provider,mode,resource}};
    });
}

const testTransport=fixture=>process.env.NODE_ENV==='test'&&typeof fixture?.transport==='function'?fixture.transport:null;

async function startGoogle(actor,origin,session,fixture){
    if(!testTransport(fixture)&&!http.realAllowed(origin))reject(409,'seoConnectionExternalOff');
    const {challenge}=await current('google',origin);
    if(!challenge)reject(409,'seoConnectionInvalid');
    const state=randomBytes(32).toString('base64url'),verifier=randomBytes(32).toString('base64url');
    const [set]=await db.execute("UPDATE seo_engine_connections SET pending_state=?,pending_until=UTC_TIMESTAMP(3)+INTERVAL 10 MINUTE "+
        "WHERE provider='google' AND revision=?",[digest(state),challenge.revision]);
    if(set.affectedRows!==1)reject(409,'seoConnectionInvalid');
    session.seoGoogle={actor,origin,revision:challenge.revision,state,verifier};
    return google.authorizationUrl(challenge,origin+callbackPath,state,verifier);
}

async function finishGoogle(actor,origin,session,query,fixture){
    const transport=testTransport(fixture);
    if(!transport&&!http.realAllowed(origin))reject(409,'seoConnectionExternalOff');
    const pending=session.seoGoogle;
    if(!pending||pending.actor!==actor||pending.origin!==origin||typeof query.state!=='string'||
        !/^[A-Za-z0-9_-]{43}$/.test(query.state)||!timingSafeEqual(digest(query.state),digest(pending.state)))
        reject(400,'seoConnectionState');
    delete session.seoGoogle;
    const [consumed]=await db.execute("UPDATE seo_engine_connections SET pending_state=NULL,pending_until=NULL "+
        "WHERE provider='google' AND revision=? AND pending_state=? AND pending_until>=UTC_TIMESTAMP(3)",
        [pending.revision,digest(query.state)]);
    const {challenge}=await current('google',origin);
    if(consumed.affectedRows!==1||challenge?.revision!==pending.revision)reject(400,'seoConnectionState');
    let credentials;
    try{
        if(typeof query.code!=='string'||!/^[-a-zA-Z0-9_./]{8,2048}$/.test(query.code)||query.error)
            throw new Error('OAuth rejected');
        credentials=await google.exchange(challenge,origin+callbackPath,query.code,pending.verifier,transport||undefined);
        if(!key())throw new Error('Vault unavailable');
    }catch{
        await db.execute("UPDATE seo_engine_connections SET error_code='oauth_failed' WHERE provider='google' AND revision=?",[pending.revision]);
        reject(409,'seoConnectionOAuthFailed');
    }
    await mutate(actor,'seo_connection_authorized',0,'google',randomUUID(),async conn=>{
        await conn.execute("SELECT enabled FROM seo_engine_settings WHERE provider='google' FOR UPDATE");
        const [updated]=await conn.execute("UPDATE seo_engine_connections SET encrypted=?,revision=?,verified_at=NULL,error_code=NULL "+
            "WHERE provider='google' AND revision=?",
            [seal(credentials,key(),context('google',origin,challenge.property)),randomUUID(),pending.revision]);
        if(updated.affectedRows!==1)reject(409,'seoConnectionState');
        await clearWork(conn,'google');
        await require('./searchEngineIntegrations').add(conn,origin,'google','verify','',actor);
        return {before:null,after:{provider:'google',resource:challenge.property}};
    });
}

module.exports={providers,installed,current,status,save,startGoogle,finishGoogle,resources};

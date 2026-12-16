const db=require('../config/db');
const {randomUUID}=require('node:crypto');
const {mutate}=require('../models/admin.model');
const fraud=require('../services/antiFraud');
const listingProtection=require('./antiFraudListings.admin');
const chatProtection=require('../services/chatSecurity');
const chatAdmin=require('./chatSecurity.admin');
const {signalBits}=require('../services/antiFraudListingRules');
const {ruleNames,eventTypes}=require('../services/antiFraudRules');
const {createCache}=require('../services/publicCache');

const panels=['overview','events','accounts','listings','messages','queue','rules','history','settings'];
const risks=['low','medium','high','critical'];
const rollup=createCache('anti-fraud overview',{limit:1,ttl:20000});
const fail=(status,key)=>{throw Object.assign(new Error(key),{status});};
const integer=(value,bottom,top)=>{
    if(typeof value!=='string'||!/^\d{1,10}$/.test(value))return null;
    const number=Number(value);
    return number>=bottom&&number<=top?number:null;
};
const path='/admin/security/anti-fraud';

async function overview(){
    return rollup.get('week',async()=>{
        const range='e.created_at>=UTC_DATE()-INTERVAL 6 DAY';
        const [[groups],[days],[rules],[totals],[pending]] = await Promise.all([
            db.query('SELECT e.risk,COUNT(*) AS n FROM anti_fraud_events e WHERE '+range+' GROUP BY e.risk'),
            db.query("SELECT DATE_FORMAT(e.created_at,'%Y-%m-%d') AS day,SUM(e.risk IN('medium','high','critical')) AS n "+
                "FROM anti_fraud_events e WHERE "+range+" GROUP BY day ORDER BY day"),
            db.query("SELECT r.rule,COUNT(*) AS n FROM anti_fraud_events e JOIN JSON_TABLE(COALESCE(e.reasons,'[]'),'$[*]' "+
                "COLUMNS(rule VARCHAR(48) PATH '$.rule')) r WHERE "+range+" GROUP BY r.rule ORDER BY n DESC"),
            db.query("SELECT SUM(status='open') AS open,SUM(review_result='confirmed') AS confirmed,"+
                "SUM(review_result='false_positive') AS falsePositive FROM anti_fraud_cases"),
            db.query('SELECT COUNT(*) AS n FROM anti_fraud_events WHERE evaluated_at IS NULL')
        ]);
        const levels=Object.fromEntries(risks.map(risk=>[risk,Number(groups.find(row=>row.risk===risk)?.n||0)]));
        return {levels,days,rules,pending:Number(pending[0].n),totals:totals[0],checked:Object.values(levels).reduce((a,b)=>a+b,0),
            suspicious:levels.medium+levels.high+levels.critical};
    });
}

async function rowsFor(tab,query,protection){
    const clauses=[],values=[];
    const risk=risks.includes(query.risk)?query.risk:'';
    const kind=typeof query.kind==='string'&&Object.hasOwn(eventTypes,query.kind)?query.kind:'';
    const page=integer(query.page,1,200)||1;
    if(risk){clauses.push('e.risk=?');values.push(risk);}
    if(kind){clauses.push('e.kind=?');values.push(kind);}
    const scopes={accounts:'account',listings:'listing',messages:'message'};
    const filters=tab==='listings'&&protection?listingProtection.filters(query):null;
    if(filters){
        clauses.push("e.kind='listing_analysis'");
        if(filters.country){clauses.push('r.country_id=?');values.push(filters.country);}
        if(filters.category){clauses.push('r.category_id=?');values.push(filters.category);}
        if(filters.period){clauses.push('e.created_at>=UTC_DATE()-INTERVAL ? DAY');values.push(filters.period-1);}
        if(filters.signal){clauses.push('(r.signals & ?)<>0');values.push(signalBits[filters.signal]);}
    }else if(scopes[tab]){
        clauses.push("e.object_type=? AND (COALESCE(e.risk,'low')<>'low' OR e.kind IN ('login_unfamiliar','password_reset','password_recovered','contact') OR (e.kind='login_ok' AND JSON_LENGTH(e.reasons)>0) OR e.kind='message_report' OR (e.kind='message' AND e.risky_link=1) OR (e.kind='chat_open' AND JSON_LENGTH(e.reasons)>0))");
        values.push(scopes[tab]);
        if(tab==='accounts')clauses.push("(e.account_id IS NOT NULL OR e.kind IN ('password_reset','login_failed','mass_activity'))");
    }
    if(tab==='queue')clauses.push("c.status='open'");
    if(tab==='history')clauses.push("c.id IS NOT NULL AND EXISTS(SELECT 1 FROM anti_fraud_decisions d WHERE d.case_id=c.id)");
    const sql='SELECT e.id,e.kind,e.object_type,e.object_id,e.account_id,e.created_at,e.evaluated_at,e.risk,e.score,e.policy_version,'+
        'c.id AS case_id,c.status,c.review_result,c.owner_id FROM anti_fraud_events e LEFT JOIN anti_fraud_cases c ON c.event_id=e.id'+
        (filters?' JOIN anti_fraud_listing_reports r ON r.event_id=e.id':'');
    const priority=tab==='queue'?'e.score DESC, ':tab==='history'?'c.updated_at DESC, ':'';
    const [rows]=await db.query(sql+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' ORDER BY '+priority+'e.id DESC LIMIT 51 OFFSET ?',[...values,(page-1)*50]);
    const pageUrl=target=>path+'?'+new URLSearchParams(Object.entries({tab,risk,kind,...filters,page:target}).filter(([,value])=>value));
    const options=filters?await Promise.all([db.query('SELECT id,name FROM countries ORDER BY name'),db.query('SELECT id,name FROM categories ORDER BY name')]):null;
    return {rows:rows.slice(0,50),next:rows.length>50&&page<200,page,risk,kind,pageUrl,filters,
        countries:options?.[0][0],categories:options?.[1][0]};
}

async function detail(eventId){
    const [[item]]=await db.execute("SELECT e.id,e.kind,e.object_type,e.object_id,e.account_id,e.created_at,e.risk,e.score,e.reasons,e.policy_version,"+
        "c.id AS case_id,c.status,c.review_result,c.owner_id,c.revision FROM anti_fraud_events e LEFT JOIN anti_fraud_cases c ON c.event_id=e.id WHERE e.id=?",[eventId]);
    if(!item)return null;
    const decisions=item.case_id?(await db.execute('SELECT d.action,d.actor_id,d.owner_id,d.note,d.created_at FROM anti_fraud_decisions d WHERE d.case_id=? ORDER BY id DESC LIMIT 100',[item.case_id]))[0]:[];
    const admins=item.case_id?(await db.query("SELECT id,name FROM users WHERE role='admin' AND status='active' ORDER BY name,id LIMIT 200"))[0]:[];
    const report=item.kind==='listing_analysis'?await listingProtection.evidence(item.id):null;
    const message=item.object_type==='message'?await chatProtection.eventContext(item.id):null;
    return {...item,report,message,messageFlags:chatAdmin.flags(message?.facts?.flags||0),reasons:typeof item.reasons==='string'?JSON.parse(item.reasons):item.reasons||[],decisions,admins};
}

async function page(req,res){
    const control=await fraud.policy();
    const tab=panels.includes(req.query.tab)?req.query.tab:'overview';
    const eventId=integer(req.params.id,1,9999999999);
    const item=control&&eventId?await detail(eventId):null;
    if(req.params.id&&control&&!item)return res.sendStatus(404);
    res.locals.pageBreadcrumbs=require('../services/breadcrumbs').trail({name:res.locals.tr('administration'),path:'/admin'},
        {name:res.locals.tr('antiFraudTitle'),path},...(item?[{name:'#'+item.id,path:path+'/events/'+item.id}]:[]));
    const protection=control&&['overview','listings','settings'].includes(tab)?await listingProtection.settingsAvailable():null;
    res.render('admin/anti-fraud',{chatReportReasons:chatProtection.errors,chatStats:control&&!item&&tab==='messages'&&await chatProtection.enabled()?await chatAdmin.stats():null,protection,listingMetrics:protection&&tab==='overview'?await listingProtection.overview():null,section:'security/anti-fraud',base:path,panels,tab,control,item,risks,eventTypes,ruleNames,
        listing:control&&!item&&!['overview','settings','rules'].includes(tab)?await rowsFor(tab,req.query,protection):null,
        overview:control&&!item&&['overview','rules'].includes(tab)?await overview():null,
        ruleHistory:control&&tab==='rules'?(await db.query("SELECT admin_name,reason,before_state,after_state,created_at FROM admin_logs WHERE action IN ('anti_fraud_rule','anti_fraud_policy') ORDER BY id DESC LIMIT 30"))[0]:[],
        worker:fraud.state()});
}

async function decide(req,res){
    const {action,revision,note,owner}=req.body||{};
    const eventId=integer(req.params.id,1,9999999999);
    const expected=integer(revision,1,4294967295);
    const comment=typeof note==='string'?note.trim():'';
    const assigned=integer(owner,1,4294967295);
    if(!eventId||!expected||!['assign','note','confirmed','false_positive','closed','open'].includes(action)||
        comment.length>800||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(comment)||
        (action==='note'&&!comment)||(action==='assign'&&!assigned))fail(400,'antiFraudInvalid');
    const notifyChat=['confirmed','false_positive'].includes(action)&&await chatProtection.enabled();
    await mutate(res.locals.admin.id,'anti_fraud_'+action,eventId,'Anti-Fraud',randomUUID(),async conn=>{
        if(action==='confirmed'){
            const [[event]]=await conn.execute("SELECT object_id FROM anti_fraud_events WHERE id=? AND kind='listing_analysis'",[eventId]);
            if(event&&!await listingProtection.isCurrent(conn,event.object_id,eventId))fail(409,'antiFraudConflict');
        }
        const [[current]]=await conn.execute('SELECT id,status,review_result,owner_id,revision FROM anti_fraud_cases WHERE event_id=? FOR UPDATE',[eventId]);
        if(!current)fail(404,'notFound');
        if(Number(current.revision)!==expected)fail(409,'antiFraudConflict');
        if((['confirmed','false_positive'].includes(action)&&current.status!=='open')||
            (action==='open'&&current.status==='open')||(action==='closed'&&current.status==='closed'))fail(409,'antiFraudConflict');
        let ownerId=current.owner_id,status=current.status,result=current.review_result;
        if(action==='assign'){
            const [[candidate]]=await conn.execute("SELECT id FROM users WHERE id=? AND role='admin' AND status='active'",[assigned]);
            if(!candidate)fail(400,'antiFraudInvalid');
            ownerId=candidate.id;
        }else if(action!=='note'){
            status=action;
            if(action==='open')result=null;
            if(['confirmed','false_positive'].includes(action))result=action;
        }
        await conn.execute('UPDATE anti_fraud_cases SET owner_id=?,status=?,review_result=?,resolution_at=CASE WHEN ? IN (\'confirmed\',\'false_positive\') '+
            'THEN UTC_TIMESTAMP(3) WHEN ?=\'open\' THEN NULL ELSE resolution_at END,revision=revision+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?',
            [ownerId,status,result,action,action,current.id]);
        await conn.execute('INSERT INTO anti_fraud_decisions(case_id,actor_id,action,owner_id,note) VALUES (?,?,?,?,?)',
            [current.id,res.locals.admin.id,action,action==='assign'?ownerId:null,comment||null]);
        if(notifyChat)await chatAdmin.notifyResolution(conn,eventId,action);
        return {before:{status:current.status,owner:current.owner_id},after:{status,owner:ownerId,result}};
    });
    rollup.invalidate();
    listingProtection.invalidate();
    res.redirect(303,path+'/events/'+eventId);
}

async function settings(req,res){
    const {rule,version,enabled,weight,threshold,minutes,retention,medium,high,critical}=req.body||{};
    const expected=integer(version,1,4294967295);
    const actor=res.locals.admin.id;
    if(!expected||!['0','1'].includes(enabled))fail(400,'antiFraudInvalid');
    const patch=rule?{enabled:enabled==='1',weight:integer(weight,0,100),threshold:integer(threshold,1,500),minutes:integer(minutes,1,20160)}:
        {enabled:enabled==='1',retention_days:integer(retention,7,90),medium:integer(medium,1,98),high:integer(high,2,99),critical:integer(critical,3,100)};
    if(Object.values(patch).includes(null)||(rule?!ruleNames.includes(rule):!(patch.medium<patch.high&&patch.high<patch.critical)))
        fail(400,'antiFraudInvalid');
    await mutate(actor,rule?'anti_fraud_rule':'anti_fraud_policy',0,rule||'Anti-Fraud',randomUUID(),async conn=>{
        const [[prior]]=await conn.query('SELECT * FROM anti_fraud_policy WHERE id=1 FOR UPDATE');
        if(!prior||prior.version!==expected)fail(409,'antiFraudConflict');
        if(rule){
            const override=typeof prior.overrides==='string'?JSON.parse(prior.overrides):prior.overrides||{};
            await conn.execute('UPDATE anti_fraud_policy SET version=version+1,overrides=? WHERE id=1',[JSON.stringify({...override,[rule]:patch})]);
            return {before:{version:prior.version,rule,value:fraudPolicy(prior,rule)},after:{version:expected+1,rule,value:patch}};
        }
        await conn.execute('UPDATE anti_fraud_policy SET version=version+1,enabled=?,retention_days=?,medium=?,high=?,critical=? WHERE id=1',
            [patch.enabled,patch.retention_days,patch.medium,patch.high,patch.critical]);
        const before=Object.fromEntries(Object.keys(patch).map(key=>[key,prior[key]]));
        return {before:{...before,version:prior.version},after:{...patch,version:expected+1}};
    });
    fraud.invalidate();
    res.redirect(303,path+'?tab='+(rule?'rules':'settings'));
}
function fraudPolicy(row,rule){
    const overrides=typeof row.overrides==='string'?JSON.parse(row.overrides):row.overrides;
    const {kinds,...value}=require('../services/antiFraudRules').effective(overrides||{})[rule];
    return value;
}

module.exports={page,decide,settings};

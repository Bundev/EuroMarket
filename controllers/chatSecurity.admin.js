const {randomUUID}=require('node:crypto');
const db=require('../config/db');
const {mutate}=require('../models/admin.model');
const {createCache}=require('../services/publicCache');
const {translate}=require('../services/i18n');
const security=require('../services/chatSecurity');
const {bits,redacted,warningKeys}=require('../services/chatContentSafety');

const cache=createCache('chat security overview',{limit:1,ttl:15000});
const base='/admin/security/anti-fraud';
const fault=security.fault;
async function stats(){
    return cache.get('messages',async()=>{
        const [[signals]]=await db.query('SELECT SUM(event_id IS NULL) AS pending,SUM((flags & ?)>0) AS links,'+
            'SUM(JSON_VALUE(evaluated_facts,\'$.recipients\')>=6 AND JSON_VALUE(evaluated_facts,\'$.similar\')>=3 AND (flags & ?)<>0) AS broadcasts,'+
            'SUM(JSON_VALUE(evaluated_facts,\'$.previous\')>0) AS repeated FROM chat_message_signals WHERE created_at>=UTC_DATE()-INTERVAL 6 DAY',
            [bits.link,bits.promo|bits.link|bits.credentials|bits.offsite|bits.app|bits.payment|bits.impersonation|bits.denied]);
        const [[reports]]=await db.query("SELECT COUNT(*) AS n,SUM(c.status='open') AS open,SUM(c.review_result='false_positive') AS falsePositive "+
            "FROM chat_message_reports r JOIN anti_fraud_cases c ON c.event_id=r.event_id");
        return {...signals,reports:reports.n,open:reports.open,falsePositive:reports.falsePositive};
    });
}

async function showEvidence(req,res){
    if(!await security.enabled()||!/^[1-9]\d{0,9}$/.test(req.params.id))throw fault(404,'notFound');
    const event=Number(req.params.id);
    const actor=res.locals.admin.id;
    let evidence;
    await mutate(actor,'chat_evidence_access',event,'Message evidence',randomUUID(),async conn=>{
        const row=await security.auditedEvidence(conn,actor,event);
        if(!row)throw fault(404,'notFound');
        evidence={id:row.id,body:redacted(row.body)};
        return {before:{event},after:{event,message:row.id}};
    });
    res.locals.adminCounts=await require('../models/admin.model').counters();
    res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex'});
    res.render('admin/chat-evidence',{section:'security/anti-fraud',evidence,back:base+'/events/'+event});
}

async function notifyResolution(conn,event,action){
    if(!['confirmed','false_positive'].includes(action))return;
    const [[row]]=await conn.execute(
        'SELECT r.reporter_id,m.sender_id,m.conversation_id,reporter.preferred_locale AS reporter_language,sender.preferred_locale AS sender_language '+
        'FROM chat_message_reports r JOIN messages m ON m.id=r.message_id JOIN users reporter ON reporter.id=r.reporter_id '+
        'JOIN users sender ON sender.id=m.sender_id WHERE r.event_id=?',[event]);
    if(!row)return;
    const notifications=require('../models/notification.model');
    const reporterKey=action==='confirmed'?'chatReportConfirmed':'chatReportClosed';
    await notifications.insertEvent(conn,row.reporter_id,'chat-report:'+event+':'+action,
        translate(row.reporter_language||'ru',reporterKey),'/messages/'+row.conversation_id,'listing_status');
    if(action==='confirmed')await notifications.insertEvent(conn,row.sender_id,'chat-review:'+event,
        translate(row.sender_language||'ru','chatReportAppeal'),'/support/new','listing_status');
    cache.invalidate();
}

function flags(mask){
    const known=Object.entries(warningKeys).filter(([key])=>mask&bits[key]);
    return known.map(([,label])=>label);
}

module.exports={stats,showEvidence,notifyResolution,flags};

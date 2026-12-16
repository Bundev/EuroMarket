const db=require('../config/db');
const transaction=require('../config/transaction');
const {createCache}=require('./publicCache');
const {inspect,fingerprints,matcher,bits,present}=require('./chatContentSafety');

const schema=createCache('chat security schema',{limit:1,ttl:10000});
const configFallback={allowed_domains:[],denied_domains:[]};
const errors={spam:'reportSpam',fraud:'reportFraud',phishing:'chatRiskOffsite',link:'chatRiskLink',
    personal_data:'chatRiskCredentials',abuse:'reportHarassment',other:'chatReportOther'};
const fault=(status,key)=>Object.assign(new Error(key),{status,key});

function enabled(){
    return schema.get('schema',async()=>{
        try{const [[row]]=await db.query('SELECT id FROM chat_security_settings WHERE id=1');return Boolean(row);}
        catch(error){if(error.code==='ER_NO_SUCH_TABLE')return false;throw error;}
    });
}
const config=()=>require('./antiFraudListings').settings().then(value=>value||configFallback);
const pair=(a,b)=>Number(a)<Number(b)?[a,b]:[b,a];

async function lock(conn,first,second){
    const ids=pair(first,second);
    await conn.execute('INSERT IGNORE INTO chat_peer_controls(low_id,high_id) VALUES (?,?)',ids);
    const [[row]]=await conn.execute('SELECT * FROM chat_peer_controls WHERE low_id=? AND high_id=? FOR UPDATE',ids);
    return row;
}
async function getBlock(user,other){
    const [[row]]=await db.execute(
        'SELECT low_id,low_blocks,high_blocks FROM chat_peer_controls WHERE low_id=? AND high_id=?',pair(user,other));
    return {blocked:Boolean(row?.low_blocks||row?.high_blocks),
        ownBlock:Boolean(row&&(Number(row.low_id)===Number(user)?row.low_blocks:row.high_blocks))};
}

async function setBlock(user,other,value){
    return transaction(async conn=>{
        const [[participant]]=await conn.execute(
            'SELECT id FROM conversations WHERE (buyer_id=? AND seller_id=?) OR (buyer_id=? AND seller_id=?) LIMIT 1',[user,other,other,user]);
        if(!participant)throw fault(404,'conversationNotFound');
        const row=await lock(conn,user,other);
        if(!row)throw fault(404,'conversationNotFound');
        const field=Number(row.low_id)===Number(user)?'low_blocks':'high_blocks';
        await conn.execute('UPDATE chat_peer_controls SET '+field+'=? WHERE low_id=? AND high_id=?',[Number(value),row.low_id,row.high_id]);
    });
}

async function blockedBy(id,page){
    const [rows]=await db.execute(
        'SELECT u.id,u.name FROM users u JOIN ('+
        'SELECT high_id AS peer FROM chat_peer_controls WHERE low_id=? AND low_blocks=1 UNION ALL '+
        'SELECT low_id AS peer FROM chat_peer_controls WHERE high_id=? AND high_blocks=1) b ON b.peer=u.id '+
        'ORDER BY u.id LIMIT 51 OFFSET ?',[id,id,(page-1)*50]);
    return {rows:rows.slice(0,50),next:rows.length>50};
}

async function budget(conn,id){
    await conn.execute('INSERT IGNORE INTO chat_send_windows(sender_id,minute_bucket,sent) VALUES (?,FLOOR(UNIX_TIMESTAMP()/60),0)',[id]);
    const [result]=await conn.execute(
        'UPDATE chat_send_windows SET sent=IF(minute_bucket=FLOOR(UNIX_TIMESTAMP()/60),sent+1,1),minute_bucket=FLOOR(UNIX_TIMESTAMP()/60) '+
        'WHERE sender_id=? AND (minute_bucket<>FLOOR(UNIX_TIMESTAMP()/60) OR sent<30)',[id]);
    if(!result.affectedRows)throw fault(429,'chatSendRetry');
}

async function capture(conn,message,recipient,initiated,metadata){
    await conn.execute(
        'INSERT INTO chat_message_signals(message_id,sender_id,recipient_id,created_at,initiated,exact_hash,similarity_hash,flags) VALUES (?,?,?,?,?,?,?,?)',
        [message.id,message.sender_id,recipient,message.created_at,Number(initiated),metadata.exact,metadata.similar,metadata.flags]);
}
async function captureOpening(conn,user,id){
    const fraud=require('./antiFraud');
    const row=fraud.makeEvent('chat_open',{account:user,object:id,key:id});
    if(!row)return;
    const [[policy]]=await conn.query('SELECT enabled FROM anti_fraud_policy WHERE id=1 FOR UPDATE');
    if(!policy?.enabled)return;
    const [[pending]]=await conn.query('SELECT COUNT(*) AS n FROM anti_fraud_events WHERE evaluated_at IS NULL');
    if(Number(pending.n)>=fraud.state().maxPending)return;
    await conn.query('INSERT IGNORE INTO anti_fraud_events(dedupe,kind,object_type,object_id,account_id,source_hash,subject_hash,title_hash,content_hash,risky_link,created_at) VALUES (?)',[row]);
}

async function metadata(body){
    const [policy,domains]=await Promise.all([require('./antiFraud').policy(),config()]);
    return policy?.enabled&&process.env.SESSION_SECRET?{...fingerprints(body),flags:inspect(body,domains)}:null;
}
function display(message,domains){
    return {...message,...present(message.body,domains)};
}

async function ingest(conn,makeEvent,capacity){
    if(!capacity||!process.env.SESSION_SECRET)return 0;
    const [rows]=await conn.query(
        'SELECT s.message_id,s.sender_id,s.created_at,s.exact_hash,s.flags,m.conversation_id FROM chat_message_signals s '+
        'JOIN messages m ON m.id=s.message_id WHERE s.event_id IS NULL ORDER BY s.message_id LIMIT '+Math.min(16,capacity)+' FOR UPDATE');
    for(const message of rows){
        const row=makeEvent('message',{account:message.sender_id,object:message.conversation_id,key:'guarded:'+message.message_id});
        row[8]=message.exact_hash;
        row[9]=Boolean(message.flags&bits.link);
        row[10]=message.created_at;
        const [result]=await conn.query('INSERT INTO anti_fraud_events(dedupe,kind,object_type,object_id,account_id,source_hash,subject_hash,title_hash,content_hash,risky_link,created_at) VALUES (?)',[row]);
        await conn.execute('UPDATE chat_message_signals SET event_id=? WHERE message_id=?',[result.insertId,message.message_id]);
    }
    return rows.length;
}

async function measure(conn,event,rules){
    const [[current]]=await conn.execute('SELECT * FROM chat_message_signals WHERE event_id=?',[event.id]);
    if(!current)return null;
    const names=['repeatedMessage','chatTemplate','chatBroadcast','chatAutomation','chatAfterSignup'];
    const span=Math.max(...names.map(name=>rules[name]?.minutes||0));
    const [recent]=await conn.execute(
        'SELECT message_id,recipient_id,created_at,initiated,exact_hash,similarity_hash FROM chat_message_signals '+
        'WHERE sender_id=? AND created_at>=TIMESTAMPADD(MINUTE,-?,?) AND created_at<=? AND message_id<=? '+
        'ORDER BY created_at DESC,message_id DESC LIMIT 150',
        [current.sender_id,span,current.created_at,current.created_at,current.message_id]);
    const [[account]]=await conn.execute('SELECT created_at FROM users WHERE id=?',[current.sender_id]);
    const counts={};
    const stamp=new Date(current.created_at).getTime();
    const comparable=matcher(current.similarity_hash);
    const initiated=recent.filter(row=>row.initiated).map(row=>{
        const exact=Boolean(current.exact_hash&&row.exact_hash?.equals(current.exact_hash));
        return {recipient:row.recipient_id,stamp:new Date(row.created_at).getTime(),exact,
            similar:exact||comparable(row.similarity_hash)};
    });
    for(const name of names){
        const rows=initiated.filter(row=>stamp-row.stamp<=(rules[name]?.minutes||30)*60000);
        const recipients=new Set(),exact=new Set(),similar=new Set(),rapid=new Set();
        for(const [index,row] of rows.entries()){
            recipients.add(row.recipient);
            if(row.exact)exact.add(row.recipient);
            if(row.similar)similar.add(row.recipient);
            if(rows[index+1]&&row.stamp-rows[index+1].stamp<2000)rapid.add(row.recipient);
        }
        counts[name]={recipients:recipients.size,exact:exact.size,similar:similar.size,rapid:rapid.size};
    }
    const suspicious=Boolean(current.flags&(bits.promo|bits.link|bits.credentials|bits.offsite|bits.app|bits.payment|bits.impersonation|bits.denied));
    let previous=0;
    if(current.exact_hash&&current.initiated){
        const [[known]]=await conn.execute(
            "SELECT COUNT(*) AS n FROM (SELECT s.message_id FROM chat_message_signals s WHERE s.exact_hash=? AND s.message_id<? AND EXISTS ("+
            "SELECT 1 FROM anti_fraud_cases c WHERE c.review_result='confirmed' AND c.resolution_at BETWEEN TIMESTAMPADD(MINUTE,-?,?) AND ? "+
            "AND (c.event_id=s.event_id OR c.event_id IN (SELECT r.event_id FROM chat_message_reports r WHERE r.message_id=s.message_id))) "+
            "ORDER BY s.created_at DESC,s.message_id DESC LIMIT 20) confirmed",
            [current.exact_hash,current.message_id,rules.chatRecidivism.minutes,current.created_at,current.created_at]);
        previous=Number(known.n);
    }
    const max=(key)=>Math.max(0,...Object.values(counts).map(value=>value[key]));
    const facts={recipients:max('recipients'),exact:max('exact'),similar:max('similar'),rapid:max('rapid'),flags:current.flags,previous};
    const context=counts.chatBroadcast,rapid=counts.chatAutomation,repeated=counts.repeatedMessage,template=counts.chatTemplate;
    const recentAccount=account&&stamp-new Date(account.created_at).getTime()<(rules.chatAfterSignup.minutes||1440)*60000;
    const sensitive=current.flags&(bits.credentials|bits.advance|bits.impersonation|bits.offsite|bits.app|bits.payment);
    return {facts,values:{
        repeatedMessage:suspicious||repeated.rapid>=5?repeated.exact:0,
        chatTemplate:suspicious||template.rapid>=5?template.similar:0,
        chatBroadcast:suspicious&&context.similar>=3?context.recipients:0,
        chatAutomation:rapid.similar>=3||suspicious?rapid.rapid:0,
        chatAfterSignup:recentAccount&&suspicious?counts.chatAfterSignup.recipients:0,
        chatRecidivism:previous,
        chatDenied:Number(Boolean(current.flags&bits.denied)),
        chatSensitive:Number(Boolean(sensitive&(bits.credentials|bits.impersonation|bits.offsite|bits.app|bits.payment))),
        chatAdvance:Number(Boolean(sensitive&bits.advance)),
        suspiciousLink:Number(Boolean(current.flags&bits.link))
    }};
}

async function saveFacts(conn,eventId,facts){
    await conn.execute('UPDATE chat_message_signals SET evaluated_facts=? WHERE event_id=?',[JSON.stringify(facts),eventId]);
}
async function prune(days){
    if(await enabled())await db.execute('DELETE FROM chat_message_signals WHERE event_id IS NULL AND created_at<UTC_TIMESTAMP(3)-INTERVAL ? DAY LIMIT 500',[days]);
}

async function reportTarget(conversationId,messageId,user,conn=db,lock=false){
    const [[row]]=await conn.execute(
        'SELECT m.id,m.sender_id,m.created_at,c.id AS conversation_id FROM messages m JOIN conversations c ON c.id=m.conversation_id '+
        'WHERE c.id=? AND m.id=? AND m.sender_id<>? AND (c.buyer_id=? OR c.seller_id=?)'+(lock?' FOR UPDATE':''),
        [conversationId,messageId,user,user,user]);
    return row;
}

async function report(conversationId,messageId,user,reason){
    if(typeof reason!=='string'||!Object.hasOwn(errors,reason))throw fault(400,'checkRequestParameters');
    await transaction(async conn=>{
        const message=await reportTarget(conversationId,messageId,user,conn,true);
        if(!message)throw fault(404,'conversationNotFound');
        const [[prior]]=await conn.execute('SELECT event_id FROM chat_message_reports WHERE message_id=? AND reporter_id=?',[message.id,user]);
        if(prior)return;
        const [event]=await conn.execute(
            "INSERT INTO anti_fraud_events(dedupe,kind,object_type,object_id,account_id,created_at,evaluated_at,policy_version,score,risk,reasons) "+
            "SELECT UNHEX(SHA2(CONCAT('chat-report:',?,':',?),256)),'message_report','message',?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),version,0,'low','[]' "+
            "FROM anti_fraud_policy WHERE id=1",[message.id,user,message.conversation_id,message.sender_id]);
        if(!event.insertId)throw fault(503,'tryLater');
        await conn.execute('INSERT INTO chat_message_reports(message_id,reporter_id,reason,event_id) VALUES (?,?,?,?)',[message.id,user,reason,event.insertId]);
        await conn.execute('INSERT INTO anti_fraud_cases(event_id,account_id) VALUES (?,?)',[event.insertId,message.sender_id]);
    });
}

async function eventContext(event){
    if(!await enabled())return null;
    const [[row]]=await db.execute(
        'SELECT s.message_id,COALESCE(s.evaluated_facts,related.evaluated_facts) AS evaluated_facts,r.message_id AS reported_message,r.reason '+
        'FROM anti_fraud_events e LEFT JOIN chat_message_signals s ON s.event_id=e.id LEFT JOIN chat_message_reports r ON r.event_id=e.id '+
        'LEFT JOIN chat_message_signals related ON related.message_id=r.message_id WHERE e.id=?',
        [event]);
    if(!row?.message_id&&!row?.reported_message)return null;
    return {message:row.message_id||row.reported_message,reason:row.reason||null,
        facts:typeof row.evaluated_facts==='string'?JSON.parse(row.evaluated_facts):row.evaluated_facts};
}

async function auditedEvidence(conn,actor,event){
    const [[policy]]=await conn.query('SELECT retention_days FROM anti_fraud_policy WHERE id=1');
    const days=policy?.retention_days||30;
    const [[row]]=await conn.execute(
        "SELECT m.id,m.body FROM anti_fraud_events e JOIN anti_fraud_cases c ON c.event_id=e.id "+
        "LEFT JOIN chat_message_signals s ON s.event_id=e.id LEFT JOIN chat_message_reports r ON r.event_id=e.id "+
        "JOIN messages m ON m.id=COALESCE(s.message_id,r.message_id) AND m.conversation_id=e.object_id "+
        "WHERE e.id=? AND (c.owner_id IS NULL OR c.owner_id=?) AND e.created_at>=UTC_TIMESTAMP(3)-INTERVAL ? DAY FOR UPDATE",
        [event,actor,days]);
    return row;
}

module.exports={enabled,config,lock,getBlock,setBlock,blockedBy,budget,capture,captureOpening,metadata,display,ingest,measure,saveFacts,prune,reportTarget,report,eventContext,auditedEvidence,errors,fault};

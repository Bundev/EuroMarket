const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const express=require('express');
const session=require('express-session');
const content=require('../services/chatContentSafety');

async function run(){
    await require('./test-environment')();
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    const migrate=require('./apply-migrations');
    const [previousRollout]=await db.query('SELECT id FROM email_verification_rollout WHERE id=1').catch(error=>{
        if(error.code==='ER_NO_SUCH_TABLE')return [[]];
        throw error;
    });
    await migrate(db,['049_email_verification.sql','059_anti_fraud.sql','060_listing_protection.sql']);
    const [[before]]=await db.query('SELECT version FROM anti_fraud_policy WHERE id=1');
    await migrate(db,['062_message_security.sql']);
    await migrate(db,['062_message_security.sql']);
    const [[version]]=await db.query('SELECT version FROM anti_fraud_policy WHERE id=1');
    assert.equal(version.version,before.version+1);
    const fraud=require('../services/antiFraud');
    const metrics=require('../services/performanceMetrics');
    const general=require('../services/chatSecurity');
    const accounts=[],threads=[];
    const data={allowed_domains:['dhl.com','inpost.pl'],denied_domains:['blocked.example.invalid']};
    const labels=[];
    let server,listingId,categoryId,createdCountry;
    function expected(rule,truth,observed){
        assert.equal(Boolean(observed),truth,rule);
        labels.push({rule,truth,observed:Boolean(observed)});
    }
    try{
        await db.execute('UPDATE anti_fraud_listing_settings SET allowed_domains=?,denied_domains=?,backfill_done=1 WHERE id=1',
            [JSON.stringify(data.allowed_domains),JSON.stringify(data.denied_domains)]);
        const samples=[
            ['Good morning, could I collect this on Tuesday?',false,'ordinary'],
            ['Please pay an advance payment before shipping.',true,'advance'],
            ['A deposit is possible after viewing the item.',false,'advance'],
            ['Please send your CVV.',true,'credentials en'],
            ['Надішліть одноразовий код.',true,'credentials uk'],
            ['Wyślij kod jednorazowy.',true,'credentials pl'],
            ['Bitte Einmalcode eingeben.',true,'credentials de'],
            ['Введите банковский пароль.',true,'credentials ru'],
            ['Veuillez saisir le mot de passe bancaire.',true,'credentials fr'],
            ['Introduzca la contraseña bancaria.',true,'credentials es'],
            ['Inserisci il codice monouso.',true,'credentials it'],
            ['Do not provide your CVV to anybody.',false,'credentials warning'],
            ['Tracking on https://www.dhl.com/track',false,'legitimate delivery'],
            ['Track through https://inpost.pl/track',false,'legitimate delivery'],
            ['Confirm tracking through https://www.dhl.com/track',false,'legitimate tracking confirmation'],
            ['Confirm at https://avizo.pay-check.example.invalid/claim',true,'marketplace impersonation'],
            ['Pay at https://privatbank-verify.example.invalid/pay',true,'bank impersonation'],
            ['Go to https://раураl.example.invalid/pay',true,'Unicode lookalike'],
            ['Install the app at https://package.example.invalid/client.apk',true,'application'],
            ['I am AVIZO support. Please provide the verification code.',true,'support impersonation'],
            ['Confirm payment at hxxps://pay[.]example[.]invalid',true,'obfuscated payment'],
            ['See https://bit.ly/fixture',true,'shortener'],
            ['Please visit https://blocked.example.invalid/path',true,'local blocked domain'],
            ['Receipt confirmed, thanks for shopping.',false,'ordinary confirmation']
        ];
        for(const [sample,truth,label] of samples)expected(label,truth,content.present(sample,data).warning);
        const unsafe=content.present('javascript:alert(1) data:text/html,<img src=x> https://blocked.example.invalid/',data);
        assert.ok(unsafe.parts.some(part=>part.denied));
        assert.ok(unsafe.parts.every(part=>!part.href));
        const clean=content.present('Track https://www.dhl.com/test',data).parts.find(part=>part.href);
        assert.equal(clean.host,'www.dhl.com');
        assert.equal(clean.caution,false);
        for(let index=0;index<11;index++){
            const [row]=await db.execute('INSERT INTO users(name,email,password_hash,role,email_verified_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
                ['Chat fixture',randomUUID()+'@example.invalid','fixture',index===0?'admin':'user']);
            accounts.push(row.insertId);
        }
        const [admin,sender,first,outsider,legit]=accounts;
        const [category]=await db.execute("INSERT INTO categories(slug,name) VALUES (?,'Message fixture')",['chat-'+randomUUID()]);
        categoryId=category.insertId;
        let [[country]]=await db.query('SELECT id,currency FROM countries WHERE is_active=1 ORDER BY id LIMIT 1');
        if(!country){
            const [market]=await db.query("INSERT INTO countries(code,name,currency,language) VALUES ('XZ','Message fixture country','EUR','en')");
            createdCountry=market.insertId;
            country={id:createdCountry,currency:'EUR'};
        }
        const [product]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status) VALUES (?,?,?,'Bicycle','Fixture listing',20,?,'active')",
            [first,categoryId,country.id,country.currency]);
        listingId=product.insertId;
        async function thread(buyer,seller){
            const [row]=await db.execute("INSERT INTO conversations(buyer_id,seller_id,listing_title) VALUES (?,?,'Fixture chat')",[buyer,seller]);
            threads.push(row.insertId);
            return row.insertId;
        }
        const fixture=await thread(sender,first);
        const app=express(),sessions=session({secret:randomBytes(32).toString('hex'),resave:false,saveUninitialized:false});
        app.get('/chat-safety-fixture/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            if(!accounts.includes(id))return res.sendStatus(404);
            req.session.user={id,role:id===admin?'admin':'user'};
            req.session.favoritesCsrfToken=randomBytes(32).toString('hex');
            res.json({csrf:req.session.favoritesCsrfToken});
        });
        const handler=require('../middleware/httpErrors');
        const defaultError=handler.handleError;
        handler.handleError=(error,req,res,next)=>{
            console.error('Fixture HTTP error',error.code||error.name,error.stack?.split('\n').filter(line=>line.trim().startsWith('at ')).slice(0,5).join('\n'));
            defaultError(error,req,res,next);
        };
        app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://chat.example.invalid'},
            trustedProxies:false,sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const out=app.listen(0,'127.0.0.1',()=>resolve(out));});
        const origin='http://127.0.0.1:'+server.address().port;
        async function client(id){
            const initial=await fetch(origin+'/chat-safety-fixture/'+id);
            const cookie=initial.headers.getSetCookie()[0].split(';')[0];
            const {csrf}=await initial.json();
            return {cookie,async call(route,status,body,token=csrf){
                const response=await fetch(origin+route,{redirect:'manual',headers:{cookie,'X-CSRF-Token':token},
                    ...(body===undefined?{}:{method:'POST',body:new URLSearchParams(body)})});
                const actual=await response.text();
                assert.equal(response.status,status,route+' responded '+response.status);
                return actual;
            }};
        }
        const [s,p,o,a,l]=await Promise.all([client(sender),client(first),client(outsider),client(admin),client(legit)]);
        async function send(who,chat,text,key=randomUUID()){
            const body=await who.call('/api/messages/'+chat,200,{body:text,client_key:key});
            return JSON.parse(body).message;
        }
        const suspicious='Exclusive offer: confirm payment now at https://blocked.example.invalid/pay. Please send your CVV. <script>alert(42)</script> test@example.invalid';
        const key=randomUUID();
        const flagged=await send(s,fixture,suspicious,key);
        assert.equal((await send(s,fixture,suspicious,key)).id,flagged.id);
        const [[dedupe]]=await db.execute('SELECT COUNT(*) AS n FROM chat_message_signals WHERE message_id=?',[flagged.id]);
        assert.equal(Number(dedupe.n),1);
        assert.equal(flagged.warning,'chatRiskDenied');
        assert.ok(flagged.parts.filter(item=>item.host).every(item=>!item.href));
        await o.call('/api/messages/'+fixture,404);
        const html=await p.call('/messages/'+fixture,200);
        assert.match(html,/data-chat-warning="chatRiskDenied"/);
        assert.doesNotMatch(html,/href="https:\/\/blocked\.example\.invalid/);
        assert.doesNotMatch(html,/<script>alert\(42\)<\/script>/);
        const getReport='/messages/'+fixture+'/report/'+flagged.id;
        await o.call(getReport,404);
        await s.call(getReport,404);
        await p.call(getReport,200);
        await p.call('/messages/'+fixture+'/block',403,{blocked:'1'},'bad-csrf');
        await p.call('/messages/'+fixture+'/block',303,{blocked:'1'});
        await s.call('/api/messages/'+fixture,409,{body:'Retry after block',client_key:randomUUID()});
        await p.call('/api/messages/'+fixture,409,{body:'Blocked conversation',client_key:randomUUID()});
        await p.call('/api/messages/'+fixture,200);
        await p.call('/messages/blocked',200);
        await s.call('/messages/start',404,{listing_id:listingId});
        await p.call(getReport,403,{reason:'fraud'},'invalid');
        await p.call(getReport,400,{reason:'unknown'});
        await p.call(getReport,303,{reason:'phishing'});
        await p.call(getReport,303,{reason:'spam'});
        const [[report]]=await db.execute('SELECT event_id,reason FROM chat_message_reports WHERE message_id=? AND reporter_id=?',[flagged.id,first]);
        assert.equal(report.reason,'phishing');
        await p.call('/messages/blocked/'+sender,303,{blocked:'0'});
        await s.call('/messages/start',303,{listing_id:listingId});
        await s.call('/messages/start',303,{listing_id:listingId});
        const [[opens]]=await db.execute("SELECT COUNT(*) AS n FROM anti_fraud_events WHERE account_id=? AND kind='chat_open'",[sender]);
        assert.equal(Number(opens.n),1);
        await send(s,fixture,'Thank you for your reply.');
        const evidenceUrl='/admin/security/anti-fraud/events/'+report.event_id+'/message';
        await o.call(evidenceUrl,403,{});
        await a.call(evidenceUrl,403,{},'wrong');
        const evidence=await a.call(evidenceUrl,200,{});
        assert.doesNotMatch(evidence,/https:\/\/blocked\.example\.invalid|test@example\.invalid|<script>alert\(42\)/);
        const [[audit]]=await db.execute("SELECT COUNT(*) AS n FROM admin_logs WHERE admin_id=? AND action='chat_evidence_access'",[admin]);
        assert.equal(Number(audit.n),1);
        await a.call('/admin/security/anti-fraud?tab=messages&kind=message_report',200);
        await a.call('/admin/reports',200);
        await a.call('/admin/security/anti-fraud/events/'+report.event_id,200);
        await a.call('/admin/security/anti-fraud/events/'+report.event_id,303,{action:'confirmed',revision:'1'});
        const [[appeal]]=await db.execute('SELECT id,link FROM notifications WHERE user_id=? AND event_key=?',[sender,'chat-review:'+report.event_id]);
        assert.equal(appeal.link,'/support/new');
        await s.call('/notifications/'+appeal.id+'/open',302);
        await s.call('/support/new',200);
        for(let index=5;index<=10;index++){
            const it=await thread(sender,accounts[index]);
            await send(s,it,suspicious.replace('Exclusive offer','Exclusive offer today'));
            const reply=await thread(accounts[index],legit);
            const beginner=await client(accounts[index]);
            await send(beginner,reply,'Would it be possible to see this item this weekend?');
            await send(l,reply,'Thanks for the enquiry, you can collect on Saturday morning.');
        }
        const retry=await thread(sender,outsider);
        const repeated=await send(s,retry,suspicious);
        const status=metrics.poolStatus;
        try{
            metrics.poolStatus=()=>[{queued:1}];
            assert.equal(await fraud.tick(),0);
            const [[queued]]=await db.execute('SELECT event_id FROM chat_message_signals WHERE message_id=?',[repeated.id]);
            assert.equal(queued.event_id,null);
        }finally{metrics.poolStatus=status;}
        delete require.cache[require.resolve('../services/antiFraud')];
        const restarted=require('../services/antiFraud');
        for(let step=0;step<20;step++)if(!await restarted.tick())break;
        const [[result]]=await db.execute('SELECT s.evaluated_facts,e.score,e.reasons FROM chat_message_signals s JOIN anti_fraud_events e ON e.id=s.event_id WHERE s.message_id=?',[repeated.id]);
        assert.ok(result);
        const facts=typeof result.evaluated_facts==='string'?JSON.parse(result.evaluated_facts):result.evaluated_facts;
        expected('previously confirmed template',true,facts.previous);
        expected('multi-recipient near-duplicate',true,facts.similar>=5);
        expected('broadcast analysis',true,JSON.stringify(result.reasons).includes('chatBroadcast'));
        const [[legitimate]]=await db.execute("SELECT MAX(e.score) AS score FROM chat_message_signals s JOIN anti_fraud_events e ON e.id=s.event_id WHERE s.sender_id=?",[legit]);
        expected('lawful bulk replies',false,Number(legitimate.score)>=30);
        const [[safe]]=await db.execute('SELECT status FROM users WHERE id=?',[sender]);
        assert.equal(safe.status,'active');
        assert.doesNotMatch(JSON.stringify(result),/blocked\.example\.invalid|test@example\.invalid|confirm payment/i);
        const [[pending]]=await db.query('SELECT COUNT(*) AS n FROM chat_message_signals WHERE event_id IS NULL');
        assert.equal(Number(pending.n),0);
        if(process.env.CHAT_SECURITY_SCREENSHOTS==='1'){
            const dir=path.resolve('docs/message-security-screenshots');
            await fs.mkdir(dir,{recursive:true});
            const cookie=p.cookie.split('=');
            const demo=await thread(sender,first);
            await db.execute('UPDATE conversations SET listing_title=? WHERE id=?',['City bicycle',demo]);
            await send(s,demo,'Payment confirmed. Confirm pickup and receive payment at https://avizo.payment.example.invalid/');
            await p.call('/messages/'+demo,200);
            await require('./capture-admin-screens')(origin+'/messages/'+demo,dir,'.chat-thread',{
                desktopHeight:1050,mobileHeight:880,cookie:{name:cookie.shift(),value:cookie.join('=')}
            });
        }
        console.log(JSON.stringify({messageSecurityScenarios:labels}));
    }finally{
        if(server)await new Promise(resolve=>server.close(resolve));
        if(listingId)await db.execute('DELETE FROM listings WHERE id=?',[listingId]);
        if(categoryId)await db.execute('DELETE FROM categories WHERE id=?',[categoryId]);
        if(createdCountry)await db.execute('DELETE FROM countries WHERE id=?',[createdCountry]);
        if(accounts.length){
            await db.query('DELETE FROM admin_logs WHERE admin_id IN (?)',[accounts]);
            await db.query('DELETE FROM anti_fraud_events WHERE account_id IN (?)',[accounts]);
            await db.query('DELETE FROM users WHERE id IN (?)',[accounts]);
        }
        await db.query("UPDATE anti_fraud_listing_settings SET allowed_domains='[]',denied_domains='[]',backfill_done=0 WHERE id=1");
        await db.query('DELETE FROM chat_security_settings WHERE id=1');
        if(!previousRollout.length)await db.query('DELETE FROM email_verification_rollout WHERE id=1');
        await db.execute('UPDATE anti_fraud_policy SET version=? WHERE id=1',[before.version]);
        await db.end();
    }
}

run().catch(error=>{console.error(error.code==='ERR_ASSERTION'?error.message:error.code||error.name,error.stack?.split('\n').filter(line=>line.trim().startsWith('at ')).slice(0,8).join('\n'));process.exitCode=1;});

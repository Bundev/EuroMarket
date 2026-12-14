const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {mkdirSync}=require('node:fs');
const {join}=require('node:path');
const express=require('express');
const session=require('express-session');

const basePath='/admin/security/anti-fraud';

async function run(){
    await require('./test-environment')();
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    await require('./apply-migrations')(db,['059_anti_fraud.sql']);
    const [[{count:existing}]]=await db.query('SELECT COUNT(*) AS count FROM anti_fraud_events');
    assert.equal(Number(existing),0,'Use an isolated test schema without Anti-Fraud events');
    let fraud=require('../services/antiFraud');
    const metrics=require('../services/performanceMetrics');
    const users=[];
    const privateText='Private fixture detail with https://bit.ly/fixture';
    let server,listingId,categoryId,createdCountry;
    try{
        for(const role of ['admin','user','user']){
            const [row]=await db.execute('INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,?)',
                ['Anti-Fraud fixture','fraud-'+randomUUID()+'@example.invalid','fixture',role]);
            users.push(row.insertId);
        }
        const [admin,ordinary,subject]=users;
        const [category]=await db.execute("INSERT INTO categories(slug,name) VALUES (?,'Anti-Fraud category')",['anti-fraud-'+randomUUID()]);
        categoryId=category.insertId;
        const [[market]]=await db.query("SELECT id,currency FROM countries WHERE is_active=1 ORDER BY id LIMIT 1");
        let country=market;
        if(!country){
            const [fixture]=await db.query("INSERT INTO countries(code,name,currency,language) VALUES ('XJ','Anti-Fraud country','UAH','uk')");
            createdCountry=fixture.insertId;
            country={id:createdCountry,currency:'UAH'};
        }
        const [listing]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status) "+
            "VALUES (?,?,?,'Anti-Fraud operational fixture','Safe description',45,?,'draft')",[subject,categoryId,country.id,country.currency]);
        listingId=listing.insertId;
        const input=(kind,data)=>assert.equal(fraud.observe(kind,data),true);
        input('login_ok',{account:ordinary});
        input('report',{object:listingId,key:'claim-1'});
        for(let n=0;n<7;n++){
            input('register',{account:100000+n,key:n,ip:'192.0.2.8'});
            input('login_failed',{login:'private-login@example.invalid',ip:'192.0.2.9'});
        }
        for(let n=0;n<4;n++){
            input('listing_create',{object:listingId+n,account:subject,key:'listing-'+n,
                title:'Repeated product fixture',content:'Repeated item description on the marketplace'});
            input('message',{object:44,account:subject,key:'chat-'+n,content:privateText});
        }
        input('message',{object:44,account:subject,key:'chat-3',content:privateText});
        assert.equal(await fraud.flush(),24);
        delete require.cache[require.resolve('../services/antiFraud')];
        fraud=require('../services/antiFraud');
        const status=metrics.poolStatus;
        try{
            metrics.poolStatus=()=>[{queued:1}];
            assert.equal(await fraud.tick(),0);
        }finally{metrics.poolStatus=status;}
        let count=0,step=0;
        do{step=await fraud.tick();count+=step;}while(step);
        assert.equal(count,24);
        const [events]=await db.query('SELECT id,kind,risk,score,reasons,policy_version FROM anti_fraud_events ORDER BY id');
        assert.equal(events.find(x=>x.kind==='login_ok').score,0);
        assert.equal(events.find(x=>x.kind==='report').score,0);
        assert.ok(events.some(x=>x.kind==='register'&&x.risk==='medium'));
        assert.ok(events.some(x=>x.kind==='login_failed'&&x.risk==='medium'));
        assert.ok(events.some(x=>x.kind==='listing_create'&&JSON.stringify(x.reasons).includes('duplicateListing')));
        const message=events.filter(x=>x.kind==='message').at(-1);
        assert.equal(message.risk,'high');
        assert.equal(message.policy_version,1);
        assert.doesNotMatch(JSON.stringify(events),/bit\.ly|Private fixture detail|private-login|192\.0\.2/);
        const [[notified]]=await db.execute("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND event_key LIKE 'anti-fraud:%'",[admin]);
        assert.ok(Number(notified.n)>=1&&Number(notified.n)<=3);
        const [[safe]]=await db.execute('SELECT status FROM users WHERE id=?',[subject]);
        assert.equal(safe.status,'active');
        const [[same]]=await db.execute('SELECT status FROM listings WHERE id=?',[listingId]);
        assert.equal(same.status,'draft');

        const sessions=session({secret:randomBytes(32).toString('hex'),resave:false,saveUninitialized:false});
        const app=express();
        app.get('/anti-fraud-fixture/:id',sessions,(req,res)=>{
            const index=users.indexOf(Number(req.params.id));
            if(index<0)return res.sendStatus(404);
            req.session.user={id:users[index],role:index===0?'admin':'user'};
            if(req.query.tab==='overview')return res.redirect(basePath);
            if(req.query.tab==='detail')return res.redirect(basePath+'/events/'+message.id);
            return res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://anti-fraud.example.invalid'},
            trustedProxies:false,sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const sessionCookie=async id=>(await fetch(origin+'/anti-fraud-fixture/'+id)).headers.get('set-cookie').split(';')[0];
        const adminCookie=await sessionCookie(admin),userCookie=await sessionCookie(ordinary);
        const get=(url,cookie=adminCookie)=>fetch(origin+url,{redirect:'manual',headers:{cookie}});
        assert.equal((await get(basePath,'')).status,302);
        assert.equal((await get(basePath,userCookie)).status,403);
        const page=await get(basePath+'?tab=rules');
        assert.equal(page.status,200);
        const html=await page.text();
        const csrf=html.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)?.[1];
        assert.ok(csrf);
        assert.equal((await get(basePath+'?tab=messages')).status,200);
        assert.equal((await get(basePath+'/events/'+message.id)).status,200);
        const post=(url,params,token=csrf)=>fetch(origin+url,{method:'POST',redirect:'manual',headers:{cookie:adminCookie},
            body:new URLSearchParams({_csrf:token,...params})});
        const item=basePath+'/events/'+message.id;
        assert.equal((await post(item,{action:'note',note:'fixture note',revision:'1'},'bad-csrf')).status,403);
        assert.equal((await post(item,{action:'assign',owner:String(ordinary),revision:'1'})).status,400);
        assert.equal((await post(item,{action:'assign',owner:String(admin),revision:'1'})).status,303);
        assert.equal((await post(item,{action:'note',note:'<b>Internal fixture note</b>',revision:'2'})).status,303);
        assert.equal((await post(item,{action:'false_positive',revision:'3'})).status,303);
        const details=await (await get(item)).text();
        assert.match(details,/&lt;b&gt;Internal fixture note&lt;\/b&gt;/);
        assert.doesNotMatch(details,/<b>Internal fixture note<\/b>|Private fixture detail/);
        assert.equal((await post(item,{action:'open',revision:'2'})).status,409);
        assert.equal((await post(item,{action:'open',revision:'4'})).status,303);
        assert.equal((await post(item,{action:'confirmed',revision:'5'})).status,303);
        assert.equal((await post(item,{action:'closed',revision:'6'})).status,303);
        const [[final]]=await db.execute('SELECT status,review_result FROM anti_fraud_cases WHERE event_id=?',[message.id]);
        assert.deepEqual(final,{status:'closed',review_result:'confirmed'});
        const [[journal]]=await db.execute("SELECT COUNT(*) AS n FROM admin_logs WHERE admin_id=? AND action LIKE 'anti_fraud_%'",[admin]);
        assert.equal(Number(journal.n),6);
        assert.equal((await post(basePath+'/settings',{rule:'repeatedMessage',weight:'61',threshold:'4',minutes:'30',enabled:'1',version:'1'})).status,303);
        const [[config]]=await db.query('SELECT version FROM anti_fraud_policy WHERE id=1');
        assert.equal(config.version,2);
        assert.equal((await get(basePath+'?tab=history')).status,200);
        if(process.env.ANTI_FRAUD_SCREENSHOTS==='1'){
            const directory=join(__dirname,'../docs/anti-fraud-screenshots');
            mkdirSync(directory,{recursive:true});
            const capture=require('./capture-admin-screens');
            await capture(origin+'/anti-fraud-fixture/'+admin+'?tab=overview',directory,'.seo-workspace');
        }
        await db.execute('UPDATE anti_fraud_events SET created_at=UTC_TIMESTAMP(3)-INTERVAL 31 DAY WHERE id=?',[message.id]);
        await fraud.maintain();
        const [[expired]]=await db.execute('SELECT id FROM anti_fraud_events WHERE id=?',[message.id]);
        assert.equal(expired,undefined);
        const [[removedCase]]=await db.execute('SELECT id FROM anti_fraud_cases WHERE event_id=?',[message.id]);
        assert.equal(removedCase,undefined);
        console.log('Anti-Fraud: durable queue, bounded processing, signals, permissions, CSRF, review history, retention and notifications passed.');
    }finally{
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        const [fixtureEvents]=await db.query('SELECT id FROM anti_fraud_events');
        if(fixtureEvents.length)await db.query('DELETE FROM anti_fraud_events WHERE id IN (?)',[fixtureEvents.map(row=>row.id)]);
        await db.query('UPDATE anti_fraud_policy SET version=1,overrides=NULL WHERE id=1');
        if(listingId)await db.execute('DELETE FROM listings WHERE id=?',[listingId]);
        if(categoryId)await db.execute('DELETE FROM categories WHERE id=?',[categoryId]);
        if(createdCountry)await db.execute('DELETE FROM countries WHERE id=?',[createdCountry]);
        for(const id of users){
            await db.execute("DELETE FROM admin_logs WHERE admin_id=? AND action LIKE 'anti_fraud_%'",[id]);
            await db.execute("DELETE FROM notifications WHERE user_id=? AND event_key LIKE 'anti-fraud:%'",[id]);
            await db.execute('DELETE FROM users WHERE id=?',[id]);
        }
        await db.end();
    }
}
run().catch(error=>{console.error(error.stack);process.exitCode=1;});

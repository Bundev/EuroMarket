const assert=require('node:assert/strict');
const {randomBytes,randomUUID,createHmac}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const express=require('express');
const session=require('express-session');

const agent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

async function main() {
    await require('./test-environment')();
    process.env.ANALYTICS_TEST_TRACKING='1';
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    await require('./apply-migrations')(db,['044_seller_conversion.sql']);
    const insert=async(sql,args)=>(await db.execute(sql,args))[0].insertId;
    const funnel=require('../models/sellerConversion.model');
    const parse=require('../models/siteVisitReport.model').parsePeriod;
    const visits=[], users=[], listings=[], jobs=[];
    const stamp=randomUUID();
    const oldImport=process.env.LISTING_IMPORT_ENABLED;
    let server,country,city,category,manual,initialSettings,deal;
    async function wait(work,expected) {
        for(let i=0;i<80;i++){
            if(await work()===expected)return;
            await delay(30);
        }
        assert.equal(await work(),expected);
    }
    const account=async(role='user',domain='example.net')=>{
        const id=await insert("INSERT INTO users(name,email,password_hash,role) VALUES ('Conversion fixture',?,'fixture',?)",
            [randomUUID()+'@'+domain,role]);
        users.push(id);
        return id;
    };
    const idCookie=()=>{
        const raw=randomBytes(16).toString('hex');
        const hash=createHmac('sha256',process.env.SESSION_SECRET).update(raw).digest();
        visits.push(hash);
        return {hash,cookie:'em_analytics_consent=v2; em_analytics_id='+raw};
    };
    const size=async(table,hash)=>Number((await db.execute('SELECT COUNT(*) AS n FROM '+table+' WHERE visitor_hash=?',[hash]))[0][0].n);
    function read(period='today',extra={}) {
        funnel.invalidate();
        return funnel.report(parse({period}),funnel.filters(extra));
    }
    try {
        const before=await read();
        assert.equal(before.metrics.visitors,0,'Use a fresh isolated test database');
        const admin=await account('admin'), existing=await account(), importer=await account(), demo=await account('user','euromarket-demo.invalid');
        country=await insert("INSERT INTO countries(code,name,currency,language) VALUES ('QX','Seller destination','EUR','de')");
        city=await insert("INSERT INTO cities(country_id,name) VALUES (?,'Destination city')",[country]);
        category=await insert("INSERT INTO categories(slug,name) VALUES (?,'Seller category')",['seller-cohort-'+stamp]);
        const app=express(), sessions=session({secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false});
        app.get('/seller-funnel-fixture/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            if(![existing,admin,importer,demo].includes(id))return res.sendStatus(404);
            req.session.user={id,role:id===admin?'admin':'user'};
            if(['ru','uk','pl','de'].includes(req.query.lang))req.session.adminLocale=req.query.lang;
            if(id===admin&&req.query.screen==='1')return res.redirect('/admin?period=7&seller_open=1');
            return res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},
            trustedProxies:['127.0.0.1/32'],sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const request=(path,cookie='',options={})=>fetch(origin+path,{...options,redirect:'manual',
            headers:{'User-Agent':agent,Cookie:cookie,Origin:origin,...options.headers}});
        const sid=async id=>(await request('/seller-funnel-fixture/'+id)).headers.get('set-cookie').split(';')[0];
        const token=async(path,cookie)=>{
            const response=await request(path,cookie);
            assert.equal(response.status,200);
            return (await response.text()).match(/name="favorites-csrf-token" content="([0-9a-f]{64})"/)?.[1];
        };
        const post=(path,cookie,csrf,fields)=>request(path,cookie,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,'Sec-Fetch-Mode':'same-origin','Sec-Fetch-Dest':'empty'},
            body:JSON.stringify(fields)});
        const sellerVisit=idCookie(), visitorNoConsent=idCookie(), rejectedVisit=idCookie(), importVisit=idCookie();
        const excludedVisit=idCookie(), duplicate=idCookie(), bot=idCookie(), withdrawn=idCookie();
        const live=await request('/',sellerVisit.cookie,{headers:{Referer:'https://www.google.com/search','CF-IPCountry':'DE'}});
        assert.equal(live.status,200);
        const publicSid=live.headers.get('set-cookie').split(';')[0];
        const guest=publicSid+'; '+sellerVisit.cookie;
        const homeToken=(await live.text()).match(/name="favorites-csrf-token" content="([0-9a-f]{64})"/)?.[1];
        assert.ok(homeToken);
        await wait(()=>size('site_visitors',sellerVisit.hash),1);
        assert.equal((await post('/api/seller-conversion',guest,'',{step:'click'})).status,403);
        for(let n=0;n<3;n++)assert.equal((await post('/api/seller-conversion',guest,homeToken,{step:'click'})).status,204);
        assert.equal(await size('seller_editor_steps',sellerVisit.hash),1);
        const email='seller-'+stamp+'@example.net',password='Seller-'+stamp;
        const registerToken=await token('/register',guest);
        assert.equal((await post('/register',guest,registerToken,{name:'New seller',email,password})).status,201);
        const [[accountRow]]=await db.execute('SELECT id FROM users WHERE email=?',[email]);
        manual=accountRow.id;users.push(manual);
        await wait(()=>size('seller_visitor_links',sellerVisit.hash),1);
        const loginToken=await token('/login',guest);
        const authenticated=await post('/login',guest,loginToken,{email,password});
        assert.equal(authenticated.status,302);
        const authenticatedSid=authenticated.headers.get('set-cookie').split(';')[0];
        const sellerCookie=authenticatedSid+'; '+sellerVisit.cookie;
        const editorToken=await token('/listings/create',sellerCookie);
        assert.ok(editorToken);
        for(const step of ['start','category','location','content','price','attributes','photos','preview','submit']){
            assert.equal((await post('/api/seller-conversion',sellerCookie,editorToken,{step})).status,204);
        }
        await request('/',authenticatedSid+'; '+duplicate.cookie);
        await wait(()=>size('seller_visitor_links',duplicate.hash),1);
        await request('/',(await sid(existing))+'; '+rejectedVisit.cookie);
        await wait(()=>size('seller_visitor_links',rejectedVisit.hash),1);
        await request('/',(await sid(importer))+'; '+importVisit.cookie,{headers:{Referer:'https://facebook.com/'}});
        await wait(()=>size('seller_visitor_links',importVisit.hash),1);
        await request('/',visitorNoConsent.cookie.replace('consent=v2','consent=no'));
        await request('/',bot.cookie,{headers:{'User-Agent':'Googlebot'}});
        assert.equal(await size('site_visitors',visitorNoConsent.hash),0);
        assert.equal(await size('site_visitors',bot.hash),0);
        const adminCookie=await sid(admin);
        await request('/',withdrawn.cookie);
        await wait(()=>size('site_visitors',withdrawn.hash),1);
        await request('/',(await sid(existing))+'; '+withdrawn.cookie);
        await wait(()=>size('seller_visitor_links',withdrawn.hash),1);
        const withdrawalCookie=(await sid(existing))+'; '+withdrawn.cookie;
        const revokeToken=await token('/',withdrawalCookie);
        assert.equal((await post('/api/registration-attribution',withdrawalCookie,revokeToken,{withdraw:true})).status,204);
        assert.equal(await size('seller_visitor_links',withdrawn.hash),0);
        assert.equal((await post('/api/seller-conversion',withdrawalCookie,revokeToken,{step:'start'})).status,204);
        assert.equal(await size('seller_editor_steps',withdrawn.hash),0);
        await request('/',excludedVisit.cookie);
        await wait(()=>size('site_visitors',excludedVisit.hash),1);
        await request('/',(await sid(demo))+'; '+excludedVisit.cookie);
        await wait(async()=>Number((await db.execute('SELECT seller_analytics_excluded AS excluded FROM site_visitors WHERE visitor_hash=?',[excludedVisit.hash]))[0][0].excluded),1);
        assert.equal(await size('seller_visitor_links',excludedVisit.hash),0);
        const listingModel=require('../models/listing.model');
        const data={countryId:country,cityId:city,categoryId:category,title:'Conversion fixture',description:'Conversion fixture description',
            price:25,currency:'EUR',attributes:new Map()};
        async function draft(userId){
            const id=await listingModel.createListing({...data,userId});
            listings.push(id);
            return id;
        }
        async function decision(id,mode){
            const [[row]]=await db.execute('SELECT review_version FROM listings WHERE id=?',[id]);
            await require('../models/admin.model').decideListing(admin,id,Number(row.review_version),mode,'Fixture',randomUUID(),true);
        }
        const first=await draft(manual);
        assert.equal((await read()).metrics.published,0);
        assert.ok(await listingModel.publishListing(first,manual));
        assert.equal((await read()).metrics.published,0);
        await decision(first,'approve');
        const [[published]]=await db.execute('SELECT published_at FROM listings WHERE id=?',[first]);
        assert.ok(published.published_at);
        assert.ok(await listingModel.unpublishListing(first,manual));
        assert.ok(await listingModel.publishListing(first,manual));
        await decision(first,'approve');
        const [[again]]=await db.execute('SELECT published_at FROM listings WHERE id=?',[first]);
        assert.equal(again.published_at.getTime(),published.published_at.getTime());
        const second=await draft(manual);
        assert.ok(await listingModel.publishListing(second,manual));
        await decision(second,'approve');
        const rejected=await draft(existing);
        assert.ok(await listingModel.publishListing(rejected,existing));
        await decision(rejected,'reject');
        [[initialSettings]]=await db.query('SELECT enabled FROM listing_import_settings WHERE id=1');
        await db.query('UPDATE listing_import_settings SET enabled=1 WHERE id=1');
        process.env.LISTING_IMPORT_ENABLED='1';
        const job=randomUUID();jobs.push(job);
        const payload={output:[{line:2,state:'ready',external:stamp,errors:[],data:{...data,attributes:[]}}]};
        await db.execute("INSERT INTO listing_import_jobs(id,user_id,filename,status,mode,payload) VALUES (?,?,'fixture.csv','queued','review',?)",
            [job,importer,JSON.stringify(payload)]);
        await require('../services/listingImport').processOne();
        const [[ref]]=await db.execute('SELECT listing_id FROM listing_import_refs WHERE user_id=? AND external_id=?',[importer,stamp]);
        listings.push(ref.listing_id);
        await decision(ref.listing_id,'approve');
        const thread=await insert("INSERT INTO conversations(listing_id,buyer_id,seller_id,listing_title) VALUES (?,?,?,'Fixture')",[first,existing,manual]);
        await insert("INSERT INTO messages(conversation_id,sender_id,body,client_key,created_at) VALUES (?,?,'Fixture message',?,UTC_TIMESTAMP(3))",[thread,existing,randomUUID()]);
        deal=await insert("INSERT INTO deals(listing_id,buyer_id,seller_id,price,currency,status,completed_at) VALUES (?,?,?,25,'EUR','completed',CURRENT_TIMESTAMP(3))",[first,existing,manual]);
        const report=await read();
        assert.equal(report.metrics.messaged,1);
        assert.equal(report.metrics.dealt,1);
        assert.equal(report.metrics.visitors,3);
        assert.equal(report.metrics.registered,1);
        assert.equal(report.metrics.clicked,1);
        assert.equal(report.metrics.started,3);
        assert.equal(report.metrics.drafts,3);
        assert.equal(report.metrics.submitted,3);
        assert.equal(report.metrics.published,2);
        assert.equal(report.metrics.second,1);
        assert.equal(report.metrics.mature,0);
        assert.equal(report.metrics.rate,2/3);
        assert.equal(report.segments.traffic.find(row=>row.id==='search').sellers,1);
        assert.equal(report.segments.listing_city.find(row=>row.id===String(city)).sellers,2);
        assert.equal((await read('today',{seller_city:String(city),seller_category:String(category)})).metrics.visitors,3);
        assert.equal((await read('today',{seller_city:'999999'})).metrics.published,0);
        assert.equal((await read('today',{seller_source:'social'})).metrics.published,1);
        assert.equal(await size('seller_editor_steps',sellerVisit.hash),10);
        assert.equal((await request('/admin/seller-conversion/csv',sellerCookie)).status,403);
        const csv=await request('/admin/seller-conversion/csv?period=today',adminCookie);
        assert.equal(csv.status,200);
        const reportText=await csv.text();
        assert.match(reportText,/"3","2"/);
        assert.doesNotMatch(reportText,/@example|conversion fixture description/i);
        const xlsx=await request('/admin/seller-conversion/xlsx?period=today',adminCookie);
        assert.equal(xlsx.status,200);
        assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0,2).toString(),'PK');
        const overview=await request('/admin?seller_open=1',adminCookie);
        assert.equal(overview.status,200);
        assert.match(await overview.text(),/id="seller-conversion".*open/);
        if(process.env.SELLER_SCREENSHOTS==='1')await require('./seller-conversion-browser')(origin,admin);

        // Rehearse expiry on the rejected seller's cohort, without changing the application clock.
        await db.execute('UPDATE site_visitors SET first_seen=first_seen-INTERVAL 35 DAY,last_seen=last_seen-INTERVAL 35 DAY WHERE visitor_hash=?',[rejectedVisit.hash]);
        await db.execute('UPDATE site_visits SET started_at=started_at-INTERVAL 35 DAY,last_seen=last_seen-INTERVAL 35 DAY WHERE visitor_hash=?',[rejectedVisit.hash]);
        await db.execute('UPDATE site_presence SET last_seen=last_seen-INTERVAL 35 DAY WHERE visitor_hash=?',[rejectedVisit.hash]);
        await db.execute('UPDATE listings SET created_at=created_at-INTERVAL 35 DAY,review_submitted_at=review_submitted_at-INTERVAL 35 DAY,review_decided_at=review_decided_at-INTERVAL 35 DAY WHERE id=?',[rejected]);
        const maturePeriod=parse({period:'custom',from:new Date(Date.now()-40*86400000).toISOString().slice(0,10),to:parse({period:'today'}).last});
        funnel.invalidate();
        const mature=await funnel.report(maturePeriod,funnel.filters({}));
        assert.equal(mature.metrics.mature,1);
        assert.equal(mature.metrics.drop_submit_rejected,1);
        await db.execute('UPDATE site_visitors SET first_seen=first_seen-INTERVAL 40 DAY,last_seen=last_seen-INTERVAL 40 DAY WHERE visitor_hash=?',[sellerVisit.hash]);
        await db.execute('UPDATE site_visits SET started_at=started_at-INTERVAL 40 DAY,last_seen=last_seen-INTERVAL 40 DAY WHERE visitor_hash=?',[sellerVisit.hash]);
        await db.execute('UPDATE listings SET created_at=created_at-INTERVAL 40 DAY,published_at=published_at-INTERVAL 40 DAY WHERE id IN (?,?)',[first,second]);
        for(const offset of [7,30]){
            await db.execute(`INSERT INTO site_visits(visitor_hash,started_at,last_seen,authenticated,locale)
                SELECT ?,DATE_ADD(published_at,INTERVAL ? DAY),DATE_ADD(published_at,INTERVAL ? DAY),1,'uk' FROM listings WHERE id=?`,
            [sellerVisit.hash,offset,offset,first]);
        }
        funnel.invalidate();
        const retained=await funnel.report(maturePeriod,funnel.filters({}));
        assert.equal(retained.metrics.returned7,1);
        assert.equal(retained.metrics.returned30,1);
        console.log('Seller conversion passed: consent, real registration/login, repeat visits, draft, review, approval, republishing, rejections, import, cohort filters and protected exports.');
    } finally {
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        for(const hash of visits){
            await db.execute('DELETE FROM site_presence WHERE visitor_hash=?',[hash]);
            await db.execute('DELETE FROM site_visits WHERE visitor_hash=?',[hash]);
            await db.execute('DELETE FROM site_visitors WHERE visitor_hash=?',[hash]);
            await db.execute('DELETE FROM registration_touches WHERE visitor_hash=?',[hash]);
        }
        for(const id of jobs)await db.execute('DELETE FROM listing_import_jobs WHERE id=?',[id]);
        if(deal)await db.execute('DELETE FROM deals WHERE id=?',[deal]);
        for(const id of listings)await db.execute('DELETE FROM listings WHERE id=?',[id]);
        if(users.length)await db.query('DELETE FROM users WHERE id IN (?)',[users]);
        if(category)await db.execute('DELETE FROM categories WHERE id=?',[category]);
        if(city)await db.execute('DELETE FROM cities WHERE id=?',[city]);
        if(country)await db.execute('DELETE FROM countries WHERE id=?',[country]);
        if(initialSettings)await db.execute('UPDATE listing_import_settings SET enabled=? WHERE id=1',[initialSettings.enabled]);
        if(oldImport===undefined)delete process.env.LISTING_IMPORT_ENABLED;else process.env.LISTING_IMPORT_ENABLED=oldImport;
        await db.end();
    }
}

main().catch(error=>{console.error(error.stack||error.code);process.exitCode=1;});

const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const express=require('express');
const session=require('express-session');
const {spawn}=require('node:child_process');
const {existsSync,mkdirSync,readFileSync,writeFileSync}=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const verify=require('./test-environment');

async function run() {
    await verify();
    process.env.ANALYTICS_TEST_TRACKING='1';
    const db=require('../config/db');
    assert.equal((await db.query('SELECT DATABASE() AS name'))[0][0].name,'euromarket_test');
    const [[installed]]=await db.query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='site_visits'");
    if(!installed.n)await require('./apply-migrations')(db,['039_site_visits.sql']);
    await require('./apply-migrations')(db,['046_anonymous_site_traffic.sql']);
    const visits=require('../services/siteVisits');visits.invalidate();
    const report=require('../models/siteVisitReport.model');
    const users=[],identities=[];
    let expiredHash;
    let server;
    let lastPageId;
    const agent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';
    try {
        for(const role of ['admin','user']){
            const [created]=await db.execute('INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,?)',
                ['Visit Fixture','visit-'+randomUUID()+'@example.invalid','fixture',role]);
            users.push(created.insertId);
        }
        const sessions=session({secret:randomBytes(48).toString('hex'),resave:false,saveUninitialized:false});
        const app=express();
        app.get('/fixture-visit/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            if(!users.includes(id))return res.sendStatus(404);
            req.session.user={id};res.sendStatus(204);
        });
        app.get('/fixture-visit-screen/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);if(id!==users[0])return res.sendStatus(404);
            req.session.user={id};res.redirect('/admin?period=7');
        });
        app.use(require('../config/app')({settings:{production:false,csp:'off',publicOrigin:'http://127.0.0.1'},
            trustedProxies:['127.0.0.1/32'],sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener))});
        const origin='http://127.0.0.1:'+server.address().port;
        const makeId=()=>randomBytes(16).toString('hex');
        const id1=makeId(),id2=makeId();identities.push(id1,id2);
        const [[prior]] = await db.query('SELECT COALESCE(MAX(id),0) AS last FROM site_page_views');
        lastPageId=prior.last;
        const period=report.parsePeriod({period:'7'});
        const initial=await report.report(period,{snapshot:true});
        const initialToday=await report.totals(period.today,new Date(Date.parse(period.today)+86400000).toISOString().slice(0,10));
        const analyticsCookies=id=>'em_analytics_consent=v2; em_analytics_id='+id;
        const get=(path,cookie,headers={})=>fetch(origin+path,{headers:{'User-Agent':agent,cookie,...headers},redirect:'manual'});
        async function waitFor(count){for(let i=0;i<30;i++){
            const [[row]]=await db.execute('SELECT COUNT(*) AS n FROM site_page_views WHERE id>?',[lastPageId]);
            if(Number(row.n)>=count)return;
            await new Promise(resolve=>setTimeout(resolve,50));
        }throw new Error('Analytics write timed out')}
        const guest=analyticsCookies(id1);
        assert.equal((await get('/',guest,{'CF-IPCountry':'UA','Referer':'https://www.google.com/search?q=private'})).status,200);
        await waitFor(1);
        assert.equal((await get('/',guest)).status,200);
        const [[once]]=await db.execute('SELECT COUNT(*) AS n FROM site_page_views WHERE id>?',[lastPageId]);
        assert.equal(Number(once.n),1,'same page refresh is rate limited');
        assert.equal((await get('/category/smartphones',guest)).status,200);
        await waitFor(2);
        const [[first]]=await db.query('SELECT source,country,device,browser,os FROM site_visits ORDER BY id LIMIT 1');
        assert.deepEqual([first.source,first.country,first.device,first.browser,first.os],['search','UA','desktop','Chrome','Windows']);
        assert.equal((await get('/',analyticsCookies(id2),{'User-Agent':'Googlebot'})).status,200);
        const [[afterBot]]=await db.execute('SELECT COUNT(*) AS n FROM site_page_views WHERE id>?',[lastPageId]);
        assert.equal(Number(afterBot.n),2);
        const adminLogin=await get('/fixture-visit/'+users[0],guest);
        const adminSession=adminLogin.headers.get('set-cookie').split(';')[0];
        const adminCookie=adminSession+'; '+guest;
        assert.equal((await get('/admin',adminCookie)).status,200);
        assert.equal((await get('/admin/visits/online',adminCookie)).status,200);
        const adminHtml=await (await get('/admin',adminCookie)).text();
        const csrf=adminHtml.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)?.[1];
        assert.ok(csrf);
        assert.equal((await fetch(origin+'/api/site-presence',{method:'POST',headers:{cookie:adminCookie,
            'User-Agent':agent,'X-CSRF-Token':'invalid','Content-Type':'application/json'},body:'{}'})).status,403);
        assert.equal((await fetch(origin+'/api/site-presence',{method:'POST',headers:{cookie:adminCookie,
            'User-Agent':agent,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:'{}'})).status,204);
        const customerLogin=await get('/fixture-visit/'+users[1],analyticsCookies(id2));
        const customerCookie=customerLogin.headers.get('set-cookie').split(';')[0]+'; '+analyticsCookies(id2);
        assert.equal((await get('/admin/visits/online',customerCookie)).status,403);
        assert.equal((await get('/',customerCookie)).status,200);
        await waitFor(3);
        const [[counts]]=await db.query('SELECT COUNT(*) AS visits,COUNT(DISTINCT visitor_hash) AS visitors FROM site_visits');
        assert.equal(Number(counts.visits),2);
        assert.equal(Number(counts.visitors),2);
        assert.ok(period&&report.parsePeriod({period:'yesterday'})&&report.parsePeriod({period:'month'}));
        assert.equal(report.parsePeriod({period:'custom',from:'2025-01-01',to:'2025-01-02'}),null);
        const cached=await report.report(period,{snapshot:true});
        assert.equal(cached.current.page_views,initial.current.page_views);
        assert.equal(cached.online.total,2);
        const result=await report.report(period);
        assert.equal(result.current.visits-initial.current.visits,2);
        assert.equal(result.current.visitors,2);
        assert.equal(result.current.page_views-initial.current.page_views,3);
        assert.equal(result.online.total,2);
        assert.equal(result.country.find(row=>row.label==='UA').visitors,1);
        const csv=await get('/admin/visits/export.csv?period=7',adminCookie);
        assert.equal(csv.status,200);assert.match(csv.headers.get('content-type'),/text\/csv/);
        const csvText=await csv.text();assert.doesNotMatch(csvText,/visitor_hash|em_analytics_id|google.com/);
        const xlsx=await get('/admin/visits/export.xlsx?period=7',adminCookie);
        assert.equal(xlsx.status,200);assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0,2).toString(),'PK');
        const today=new Date().toISOString().slice(0,10);
        await visits.rollup(today);
        const [[rollup]]=await db.execute('SELECT visits,page_views FROM site_daily_rollups WHERE day=?',[today]);
        assert.equal(Number(rollup.visits)-initialToday.visits,2);
        assert.equal(Number(rollup.page_views)-initialToday.page_views,3);

        const guestResponse=await get('/','',{'CF-IPCountry':'PL','Referer':'https://www.google.com/search?q=email@example.invalid'});
        assert.equal(guestResponse.status,200);
        const guestHtml=await guestResponse.text();
        assert.match(guestHtml,/<footer[\s\S]*?href="[^"]*\/privacy#optional-traffic"[^>]*data-open-privacy-settings[\s\S]*?<\/footer>/);
        assert.match(guestHtml,/<dialog class="site-privacy-dialog"[^>]*data-privacy-dialog>/);
        assert.doesNotMatch(guestHtml,/<dialog[^>]*\bopen\b|visit-consent-settings|api\/site-presence/);
        assert.ok(!guestResponse.headers.getSetCookie().some(cookie=>cookie.startsWith('em_analytics_')));
        const signedInOnly=customerCookie.split('; em_analytics_consent')[0];
        const phone='Mozilla/5.0 (iPhone) Mobile Safari/605.1.15';
        assert.equal((await get('/category/smartphones',signedInOnly,{'User-Agent':phone,'Referer':origin+'/'})).status,200);
        assert.equal((await get('/search?search=iphone','',{'Referer':origin+'/'})).status,200);
        assert.equal((await get('/search?search=maria%40example.invalid','',{'Referer':origin+'/'})).status,200);
        assert.equal((await get('/',analyticsCookies(makeId()).replace('consent=v2','consent=yes'),{'Referer':origin+'/'})).status,200);
        await waitFor(8);
        const updated=await report.report(period);
        assert.equal(updated.current.visits-result.current.visits,1);
        assert.equal(updated.current.page_views-result.current.page_views,5);
        assert.equal(updated.current.visitors,result.current.visitors);
        assert.equal(updated.country.find(row=>row.label==='PL').visits-(result.country.find(row=>row.label==='PL')?.visits||0),1);
        assert.equal(updated.country.find(row=>row.label==='PL').visitors,0);
        assert.ok(updated.top.categories.some(row=>row.slug==='smartphones' && Number(row.views)===2 && Number(row.visitors)===1));
        const [unlinked]=await db.execute('SELECT * FROM site_page_views WHERE id>? AND visit_id IS NULL ORDER BY id',[lastPageId]);
        assert.equal(unlinked.length,5);
        assert.ok(unlinked.every(row=>new Date(row.viewed_at).getMinutes()===0));
        assert.ok(unlinked.some(row=>row.catalog_search_text==='iphone'));
        assert.ok(unlinked.some(row=>row.page_kind==='search' && row.catalog_search_key && row.catalog_search_text===null && row.catalog_replay===null));
        assert.doesNotMatch(JSON.stringify(unlinked),/google.com|example.invalid/);
        const [[linkedAfter]]=await db.query('SELECT COUNT(*) AS n FROM site_visitors');
        assert.equal(Number(linkedAfter.n),2);
        const policy=await get('/uk/privacy','');
        assert.equal(policy.status,200);
        assert.match(await policy.text(),/data-analytics-controls/);
        expiredHash=randomBytes(32);
        await db.execute(`INSERT INTO site_visitors(visitor_hash,first_seen,last_seen)
            VALUES (?,UTC_TIMESTAMP(3)-INTERVAL 100 DAY,UTC_TIMESTAMP(3)-INTERVAL 100 DAY)`,[expiredHash]);
        const [oldVisit]=await db.execute(`INSERT INTO site_visits(visitor_hash,started_at,last_seen,locale)
            VALUES (?,UTC_TIMESTAMP(3)-INTERVAL 100 DAY,UTC_TIMESTAMP(3)-INTERVAL 100 DAY,'uk')`,[expiredHash]);
        await db.execute(`INSERT INTO site_page_views(visit_id,page_path,page_kind,locale,viewed_at)
            VALUES (?,'/','home','uk',UTC_TIMESTAMP(3)-INTERVAL 100 DAY)`,[oldVisit.insertId]);
        const claimant=await db.getConnection();
        try{
            const [[lease]]=await claimant.execute('SELECT GET_LOCK(?,0) AS acquired',['avizo-site-analytics:euromarket_test']);
            assert.equal(Number(lease.acquired),1);
            assert.equal(await visits.maintenance(),false);
        } finally {
            try { await claimant.execute('DO RELEASE_LOCK(?)',['avizo-site-analytics:euromarket_test']); }
            finally { claimant.release(); }
        }
        assert.equal(await visits.maintenance(),true);
        const [[retained]]=await db.execute('SELECT COUNT(*) AS n FROM site_page_views WHERE visit_id=?',[oldVisit.insertId]);
        assert.equal(Number(retained.n),0);
        if(process.env.VISIT_SCREENSHOTS==='1'){
            const browser='C:\\Users\\PC\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
            assert.ok(existsSync(browser),'Chrome is required for screenshots');
            const output=path.resolve(__dirname,'../docs/site-visits-screenshots');mkdirSync(output,{recursive:true});
            for(const width of [320,390,768,1024,1440,1920]){
                const file=path.join(output,'overview-'+width+'.png');
                const profile=path.join(os.tmpdir(),'em-visits-chrome-'+randomUUID());
                const child=spawn(browser,['--headless=new','--no-sandbox','--disable-gpu-sandbox',
                    '--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-first-run','--hide-scrollbars',
                    '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
                let socket;
                try{
                    const portFile=path.join(profile,'DevToolsActivePort');
                    for(let i=0;i<100&&!existsSync(portFile);i++)await new Promise(resolve=>setTimeout(resolve,100));
                    assert.ok(existsSync(portFile),'Chrome DevTools unavailable');
                    const port=Number(readFileSync(portFile,'utf8').split('\n')[0]);
                    const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
                    const page=pages.find(item=>item.type==='page');assert.ok(page);
                    socket=new WebSocket(page.webSocketDebuggerUrl);
                    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true})});
                    let sequence=0;
                    const command=(method,params={})=>new Promise((resolve,reject)=>{
                        const id=++sequence;
                        const listener=event=>{const message=JSON.parse(event.data);
                            if(message.id!==id)return;
                            socket.removeEventListener('message',listener);
                            message.error?reject(new Error(message.error.message)):resolve(message.result);
                        };
                        socket.addEventListener('message',listener);
                        socket.send(JSON.stringify({id,method,params}));
                    });
                    await command('Page.enable');
                    await command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<768});
                    await command('Page.navigate',{url:origin+'/fixture-visit-screen/'+users[0]});
                    await new Promise(resolve=>setTimeout(resolve,1700));
                    const dimensions=await command('Runtime.evaluate',{expression:'({width:innerWidth,scroll:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight})',returnByValue:true});
                    assert.equal(dimensions.result.value.width,width);
                    assert.ok(dimensions.result.value.scroll<=width,'Horizontal overflow at '+width+': '+dimensions.result.value.scroll);
                    const shot=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
                    writeFileSync(file,Buffer.from(shot.data,'base64'));
                }finally{socket?.close();child.kill();}
            }
            console.log('Visit overview screenshots:',output);
        }
        console.log('Site visits: consent, guests, accounts, multi-tab dedup, bots, geography, devices, sources, periods, online, export, admin rights and rollup passed.');
    } finally {
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        if(lastPageId!==undefined)await db.execute('DELETE FROM site_page_views WHERE id>? AND visit_id IS NULL',[lastPageId]);
        const {createHmac}=require('node:crypto');
        const hashes=identities.map(id=>createHmac('sha256',process.env.SESSION_SECRET).update(id).digest());
        for(const hash of hashes){
            await db.execute('DELETE FROM site_visits WHERE visitor_hash=?',[hash]);
            await db.execute('DELETE FROM site_presence WHERE visitor_hash=?',[hash]);
            await db.execute('DELETE FROM site_visitors WHERE visitor_hash=?',[hash]);
        }
        if(expiredHash){await db.execute('DELETE FROM site_visits WHERE visitor_hash=?',[expiredHash]);
            await db.execute('DELETE FROM site_visitors WHERE visitor_hash=?',[expiredHash]);}
        if(identities.length)await db.execute('DELETE FROM site_daily_rollups WHERE day=?',[new Date().toISOString().slice(0,10)]);
        for(const id of users)await db.execute('DELETE FROM users WHERE id=?',[id]);
        await db.end();
    }
}
run().catch(error=>{console.error(error.stack||error.code);process.exitCode=1});

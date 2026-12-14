const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {mkdirSync}=require('node:fs');
const {join}=require('node:path');
const express=require('express');
const session=require('express-session');
const verify=require('./test-environment');
const providerSetup=require('./seo-provider-setup.fixture');
const site='https://avizo-fixture.invalid';
const key='fixture-indexnow-key';

const response=(value,status=200)=>new Response(value===null?null:JSON.stringify(value),{status});

const captureScreens=require('./capture-admin-screens');

async function run(){
    await verify();
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    await require('./apply-migrations')(db,['056_search_engine_integrations.sql','057_seo_finalization.sql','058_seo_connections.sql']);
    const engines=require('../services/searchEngineIntegrations');
    const http=require('../services/searchEngineHttp');
    const ga4=require('../services/seoGa4');
    const seo=require('../services/seo');
    const {fingerprint}=require('../models/translations.model');
    const users=[],listings=[];
    let server,category,organicVisit;
    try{
        assert.deepEqual(await engines.settings(),{google:false,bing:false,indexnow:false,ga4:false});
        assert.equal(http.realAllowed(site),false);
        assert.equal(http.publicOrigin('https://127.0.0.1'),null);
        for(const input of ['https://example.org/','//example.org/','/admin/','/search?q=mail','/listing/1/%2fsecret'])
            assert.equal(http.path(input,site),null);
        assert.equal(http.phrase('private@example.org'),null);
        const gaBodies=[];
        const gaMock={id:'G-FAKE',secret:'fake-secret',transport:async(url,request)=>{
            assert.equal(new URL(url).origin,'https://www.google-analytics.com');
            gaBodies.push(JSON.parse(request.body));
            return response(null,204);
        }};
        const gaReq={res:{locals:{publicOrigin:site}},get:()=>''};
        assert.equal(await ga4.send(gaReq,'sign_up',gaMock),false);
        gaReq.get=()=> 'em_analytics_consent=v2; avizo_ga4_consent=v1.'+'a'.repeat(32);
        for(const event of ['view_item','search','add_to_wishlist','sign_up','listing_published','contact_seller','deal_completed'])
            assert.equal(await ga4.send(gaReq,event,gaMock),true);
        assert.equal(await ga4.send(gaReq,'message@example.org',gaMock),false);
        assert.equal(gaBodies.length,7);
        for(const body of gaBodies){
            assert.deepEqual(Object.keys(body).sort(),['client_id','consent','events']);
            assert.deepEqual(body.consent,{ad_user_data:'DENIED',ad_personalization:'DENIED'});
            assert.deepEqual(Object.keys(body.events[0]),['name']);
        }

        const visits=require('../services/siteVisits');
        const organic=require('../services/seoOrganicConversions');
        process.env.ANALYTICS_TEST_TRACKING='1';
        const agent='Mozilla/5.0 SEO fixture';
        const organicReq={session:{},res:{locals:{}},hostname:'avizo-fixture.invalid',originalUrl:'/',
            get(key){return {Cookie:'em_analytics_consent=v2; em_analytics_id='+'b'.repeat(32),'User-Agent':agent,Referer:this.referrer}[key];},
            referrer:'https://www.google.pl/'};
        assert.equal(visits.sourceOf(organicReq),'search');
        organicReq.referrer='https://google.attacker.invalid/';
        assert.equal(visits.sourceOf(organicReq),'referral');
        const hash=visits.identity(organicReq);
        const [visit]=await db.execute("INSERT INTO site_visits(visitor_hash,started_at,last_seen,source,locale) VALUES (?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),'search','uk')",[hash]);
        organicVisit=visit.insertId;
        await db.execute("INSERT INTO site_presence(visitor_hash,visit_id,last_seen,authenticated) VALUES (?,?,UTC_TIMESTAMP(3),0)",[hash,organicVisit]);
        assert.equal(await organic.record(organicReq,'favorite'),true);
        assert.equal(await organic.record(organicReq,'favorite'),false);
        await db.execute('UPDATE site_visits SET last_seen=UTC_TIMESTAMP(3)-INTERVAL 45 MINUTE WHERE id=?',[organicVisit]);
        assert.equal(await organic.record(organicReq,'registration'),true);
        const [actions]=await db.execute('SELECT action,attribution FROM seo_organic_actions WHERE visit_id=? ORDER BY action',[organicVisit]);
        assert.deepEqual(actions.map(row=>[row.action,row.attribution]),[['favorite','direct'],['registration','assisted']]);
        const declined={...organicReq,get:key=>key==='User-Agent'?agent:''};
        assert.equal(await organic.record(declined,'contact'),false);
        assert.equal(await ga4.send(organicReq,'contact_seller',gaMock),false);
        delete process.env.ANALYTICS_TEST_TRACKING;

        const calls=[],notified=[];
        let blocked=true;
        const mocks={
            google:{config:{property:'sc-domain:avizo-fixture.invalid',token:'fixture',canSubmit:true},transport:async(address,opts)=>{
                const url=new URL(address);
                assert.ok(['www.googleapis.com','searchconsole.googleapis.com'].includes(url.hostname));
                if(opts.method==='PUT'){calls.push('google-sitemap');return response(null,204);}
                if(url.pathname.includes('urlInspection')){
                    const {inspectionUrl}=JSON.parse(opts.body);
                    assert.equal(inspectionUrl,site+'/uk/');
                    return response({inspectionResult:{indexStatusResult:{verdict:'PASS',coverageState:'Submitted and indexed',googleCanonical:inspectionUrl}}});
                }
                if(url.pathname.endsWith('/sitemaps'))return response({sitemap:[{path:site+'/sitemap.xml',errors:0,warnings:1}]});
                if(!url.pathname.endsWith('/query'))return response({permissionLevel:'siteFullUser'});
                const {dimensions,startDate}=JSON.parse(opts.body);
                const keys={query:'Гірський велосипед',page:site+'/uk/market/ua',date:startDate,country:'ukr',device:'MOBILE'};
                const row={impressions:20,clicks:2,ctr:0.1,position:4.2};
                return response({rows:dimensions.length?[{...row,keys:[keys[dimensions[0]]]},...(dimensions[0]==='query'?[{...row,keys:['private@example.org']}]:[])]:[row]});
            }},
            bing:{config:{key:'fixture_bing'},transport:async(address,opts)=>{
                const url=new URL(address);
                assert.equal(url.hostname,'ssl.bing.com');
                const action=url.pathname.split('/').at(-1);
                const metrics={Impressions:12,Clicks:3,Date:'/Date(1781568000000)/'};
                if(action==='SubmitFeed'){
                    assert.deepEqual(JSON.parse(opts.body),{siteUrl:site+'/',feedUrl:site+'/sitemap.xml'});
                    calls.push('bing-sitemap');
                    return response({d:null});
                }
                const data={
                    GetUserSites:[{Url:site+'/',IsVerified:true}],GetRankAndTrafficStats:[metrics],
                    GetQueryStats:[{...metrics,Query:'Rower górski'}],GetPageStats:[{...metrics,Query:site+'/uk/market/ua'}],
                    GetCrawlStats:[{...metrics,InIndex:9,CrawledPages:10,CrawlErrors:1}],
                    GetCrawlIssues:[{Url:site+'/uk/category/bikes',HttpCode:404,Issues:2}]
                };
                assert.ok(data[action],action);
                return response({d:data[action]});
            }},
            indexnow:{key,transport:async(address,opts)=>{
                assert.equal(address,'https://api.indexnow.org/indexnow');
                const payload=JSON.parse(opts.body);
                assert.equal(payload.keyLocation,site+'/'+key+'.txt');
                assert.equal(payload.host,'avizo-fixture.invalid');
                assert.ok(payload.urlList.every(url=>url.startsWith(site+'/')));
                if(blocked){
                    blocked=false;
                    return new Response(null,{status:429,headers:{'Retry-After':'180'}});
                }
                notified.push(...payload.urlList);
                return new Response('Accepted',{status:202});
            }}
        };
        await db.query('UPDATE seo_engine_settings SET enabled=1');
        // This process already cached the disabled defaults.
        const pause=()=>new Promise(resolve=>setTimeout(resolve,5100));
        await pause();
        for(const provider of ['google','bing']){
            assert.equal(await engines.add(db,site,provider,'sync'),true);
            assert.equal(await engines.add(db,site,provider,'sync'),false);
            assert.equal(await engines.add(db,site,provider,'sitemap'),true);
        }
        assert.equal(await engines.add(db,site,'google','inspect','/uk/'),true);
        assert.equal(await engines.add(db,site,'indexnow','notify','/uk/'),true);
        assert.equal(await engines.tick(site),false);
        const metrics=require('../services/performanceMetrics');
        const samplePools=metrics.poolStatus;
        metrics.poolStatus=()=>[{queued:1}];
        try{
            assert.equal(await engines.tick(site,{mocks,schedule:false}),false);
        }finally{metrics.poolStatus=samplePools;}
        const tick=()=>engines.tick(site,{mocks,schedule:false});
        assert.equal((await Promise.all([tick(),tick()])).filter(Boolean).length,1);
        for(let i=0;i<5;i++)assert.equal(await tick(),true);
        const [[retry]]=await db.query("SELECT id,attempts,error_code,TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(3),due_at) AS delay FROM seo_engine_jobs WHERE provider='indexnow'");
        assert.equal(retry.error_code,'http_429');
        assert.equal(retry.attempts,1);
        assert.ok(retry.delay>=170);
        assert.equal(await tick(),false);
        await db.execute('UPDATE seo_engine_jobs SET due_at=UTC_TIMESTAMP(3) WHERE id=?',[retry.id]);
        delete require.cache[require.resolve('../services/searchEngineIntegrations')];
        const restarted=require('../services/searchEngineIntegrations');
        assert.equal(await restarted.tick(site,{mocks,schedule:false}),true);
        const dash=await engines.dashboard(site);
        assert.deepEqual(calls,['google-sitemap','bing-sitemap']);
        assert.equal(dash.google.total?.impressions,20);
        assert.equal(dash.google.previous?.clicks,2);
        assert.deepEqual(dash.google.queries.map(row=>row.key),['гірський велосипед']);
        assert.equal(dash.google.countries[0].key,'ukr');
        assert.equal(dash.google.devices[0].key,'MOBILE');
        assert.equal(dash.bing.pages[0].key,'/uk/market/ua');
        assert.equal(dash.bing.issues[0].status,404);
        assert.equal(dash.bing.issues[0].flags,2);
        assert.equal(dash.bing.crawl[0].indexed,9);
        assert.equal(dash.inspections[0].report.canonical,'/uk/');
        assert.equal(dash.jobs.filter(row=>row.error_code).length,0);
        assert.equal(dash.indexnowPending,0);

        for(const role of ['admin','user']){
            const [insert]=await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES ('Search engine fixture',?,'fixture',?)",
                ['engine-'+randomUUID()+'@example.invalid',role]);
            users.push(insert.insertId);
        }
        const [[country]]=await db.query("SELECT id FROM countries WHERE code='UA' AND is_active=1");
        const [created]=await db.execute("INSERT INTO categories(slug,name) VALUES (?,'Search engine fixture')",['seo-engine-'+randomUUID()]);
        category=created.insertId;
        const prior={title:'Новий велосипед',description:'Велосипед з Польщі'};
        const [listing]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status,published_at) "+
            "VALUES (?,?,?,?,?,100,'UAH','active',UTC_TIMESTAMP(3))",[users[1],category,country.id,prior.title,prior.description]);
        const id=listing.insertId;
        listings.push(id);
        const oldPath=seo.listingPath({...prior,id});
        await db.execute("INSERT INTO listing_translations(listing_id,locale,source_locale,title,description,status,source_hash) VALUES (?,'pl','uk','Rower','Dobry rower','ready',?)",
            [id,fingerprint(prior)]);
        assert.equal(await tick(),true);
        assert.ok(notified.includes(site+'/pl'+oldPath));
        assert.ok(notified.includes(site+'/uk'+oldPath));
        notified.length=0;
        await db.execute("INSERT INTO listing_images(listing_id,image_path,sort_order) VALUES (?,'/uploads/listings/indexnow-fixture.webp',0),(?,'/uploads/listings/indexnow-second.webp',1)",[id,id]);
        await db.execute("INSERT INTO listing_attributes(listing_id,field_key,text_value) VALUES (?,'fixture_color','black')",[id]);
        assert.equal(await tick(),true);
        assert.equal(notified.filter(url=>url===site+'/pl'+oldPath).length,1);
        notified.length=0;
        await db.execute("UPDATE listing_images SET sort_order=1-sort_order WHERE listing_id=?",[id]);
        assert.equal(await tick(),true);
        assert.ok(notified.includes(site+'/pl'+oldPath));
        notified.length=0;
        await db.execute('UPDATE listings SET price=150 WHERE id=?',[id]);
        assert.equal(await tick(),true);
        assert.ok(notified.includes(site+'/pl'+oldPath));
        await db.execute("UPDATE listing_attributes SET text_value='black' WHERE listing_id=? AND field_key='fixture_color'",[id]);
        assert.equal(await tick(),false);
        notified.length=0;
        await db.execute('DELETE FROM listing_images WHERE listing_id=?',[id]);
        await db.execute("UPDATE listing_attributes SET text_value='green' WHERE listing_id=? AND field_key='fixture_color'",[id]);
        assert.equal(await tick(),true);
        assert.ok(notified.includes(site+'/uk'+oldPath));
        const title='Велосипед зі шоломом';
        await db.execute('UPDATE listings SET title=? WHERE id=?',[title,id]);
        const newPath=seo.listingPath({id,title});
        notified.length=0;
        assert.equal(await tick(),true);
        assert.ok(notified.includes(site+'/pl'+oldPath));
        await db.execute("UPDATE listing_translations SET source_hash=? WHERE listing_id=? AND locale='pl'",[fingerprint({...prior,title}),id]);
        assert.equal(await tick(),true);
        assert.ok(notified.includes(site+'/pl'+newPath));
        notified.length=0;
        await db.execute("UPDATE listings SET status='archived' WHERE id=?",[id]);
        assert.equal(await tick(),true);
        assert.ok(notified.includes(site+'/pl'+newPath));
        notified.length=0;
        await require('../config/transaction')(async conn=>{
            await conn.execute("UPDATE listings SET status='pending_review' WHERE id=?",[id]);
            await conn.execute('SET @euromarket_actor_user_id=?',[users[0]]);
            await conn.execute("UPDATE listings SET status='active' WHERE id=?",[id]);
        });
        assert.equal(await tick(),true);
        assert.ok(notified.includes(site+'/pl'+newPath));
        notified.length=0;
        await db.execute('DELETE FROM listings WHERE id=?',[id]);
        assert.equal(await tick(),true);
        assert.ok(notified.includes(site+'/pl'+newPath));

        const app=express(),sessions=session({secret:randomBytes(32).toString('hex'),resave:false,saveUninitialized:false});
        app.get('/engine-test-login/:id',sessions,(req,res)=>{
            if(!users.includes(Number(req.params.id)))return res.sendStatus(404);
            req.session.user={id:Number(req.params.id)};
            req.session.language='ru';
            res.redirect(req.query.panel==='providers'?'/provider-setup/admin/seo?tab=console#seo-connection-google':'/admin/seo?tab=console');
        });
        const createApp=require('../config/app');
        const options={settings:{production:false,csp:'off',publicOrigin:site},trustedProxies:false,sessionMiddleware:sessions};
        app.use('/staging-fixture',createApp({...options,settings:{...options.settings,seoNoindex:true}}));
        app.use('/provider-setup',createApp({...options,settings:{...options.settings,publicOrigin:providerSetup.origin}}));
        app.use(createApp(options));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const base='http://127.0.0.1:'+server.address().port;
        const open=async id=>{
            const login=await fetch(base+'/engine-test-login/'+id,{redirect:'manual'});
            return login.headers.get('set-cookie').split(';')[0];
        };
        const [admin,buyer]=await Promise.all(users.map(open));
        const staging=await fetch(base+'/staging-fixture/uk/');
        assert.equal(staging.status,200);
        assert.match(staging.headers.get('x-robots-tag'),/noindex/);
        assert.doesNotMatch(await staging.text(),/rel="canonical"|type="application\/ld\+json"/);
        const stagingRobots=await fetch(base+'/staging-fixture/robots.txt');
        assert.match(await stagingRobots.text(),/^User-agent: \*\nDisallow: \/\n$/);
        assert.equal((await fetch(base+'/staging-fixture/sitemap.xml')).status,404);

        const seoRoutes=require('../routes/seo.routes');
        for(const state of ['draft','pending_review','active','sold','archived','blocked','deleted','demo']){
            const title=state==='demo'?'[DEMO] SEO interoperability':'SeoLifecycleReference '+state;
            const [insert]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status,moderation_locked,published_at) "+
                "VALUES (?,?,?,?,?,100,'UAH',?,?,UTC_TIMESTAMP(3))",[users[1],category,country.id,title,'Fixture product details',
                ['blocked','deleted','demo'].includes(state)?'active':state,state==='blocked'?1:0]);
            const fixtureId=insert.insertId;
            listings.push(fixtureId);
            const path=seo.listingPath({id:fixtureId,title});
            if(state==='active'||state==='demo')for(const language of ['uk','pl','de']){
                await db.execute("INSERT INTO listing_translations(listing_id,locale,source_locale,title,description,status,source_hash) VALUES (?,?,'en',?,'Localized product details','ready',?)",
                    [fixtureId,language,'Localized '+state,fingerprint({title,description:'Fixture product details'})]);
            }
            if(state==='deleted')await db.execute('DELETE FROM listings WHERE id=?',[fixtureId]);
            const pathResponse=await fetch(base+'/uk'+path,{redirect:'manual'});
            assert.equal(pathResponse.status,['active','demo'].includes(state)?200:404,state);
            const pageHtml=await pathResponse.text();
            const sitemap=await fetch(base+'/sitemap-listings-'+Math.floor(fixtureId/seoRoutes.chunkSize)+'.xml');
            const xml=await sitemap.text();
            assert.equal(xml.includes('/listing/'+fixtureId+'/'),state==='active',state);
            if(state==='active'){
                assert.match(pageHtml,/rel="canonical"[^>]*href="https:\/\/avizo-fixture\.invalid\/uk\/listing\//);
                for(const language of ['uk','pl','de'])assert.ok(pageHtml.includes('hreflang="'+language+'"'),language);
                assert.match(pageHtml,/"@type":"Product"/);
            }else{
                assert.doesNotMatch(pageHtml,/rel="canonical"|hreflang=/);
                if(state!=='demo'){
                    assert.doesNotMatch(pageHtml,/SeoLifecycleReference/);
                    const search=await fetch(base+'/uk/search?search='+encodeURIComponent(title));
                    assert.doesNotMatch(await search.text(),new RegExp('/listing/'+fixtureId+'/'));
                }
            }
        }
        const get=cookie=>fetch(base+'/admin/seo?tab=console',{headers:{cookie},redirect:'manual'});
        assert.equal((await get('')).status,302);
        assert.equal((await get(buyer)).status,403);
        const screen=await get(admin);
        assert.equal(screen.status,200);
        const html=await screen.text();
        assert.match(html,/Google Search Console/);
        assert.match(html,/Bing Webmaster Tools/);
        assert.match(html,/rower górski/);
        assert.doesNotMatch(html,/private@example.org|fixture_bing/);
        const csrf=html.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)[1];
        const start=(name,values,token)=>fetch(base+'/admin/seo/console/'+name,{redirect:'manual',method:'POST',headers:{cookie:admin},
            body:new URLSearchParams({...values,_csrf:token})});
        assert.equal((await start('settings',{provider:'google',enabled:'0'},'bad')).status,403);
        assert.equal((await start('job',{provider:'google',operation:'inspect',target:'https://outside.invalid/'},csrf)).status,400);
        assert.equal((await start('sitemap',{},csrf)).status,409);
        assert.equal((await start('settings',{provider:'google',enabled:'0'},csrf)).status,303);
        const [[audit]]=await db.query("SELECT COUNT(*) AS n FROM admin_logs WHERE action='seo_engine_setting'");
        assert.ok(Number(audit.n)>0);
        assert.equal((await fetch(base+'/'+key+'.txt')).status,404);

        if(process.env.ENGINE_SCREENSHOTS==='1'){
            const directory=join(__dirname,'../docs/search-engine-screenshots');
            mkdirSync(directory,{recursive:true});
            await captureScreens(base+'/engine-test-login/'+users[0],directory);
        }
        const providerView=await providerSetup.testSetup(db,users[0]);
        await providerView(base,admin,buyer);
        if(process.env.SEO_PROVIDER_SCREENSHOTS_DIR){
            mkdirSync(process.env.SEO_PROVIDER_SCREENSHOTS_DIR,{recursive:true});
            await captureScreens(base+'/engine-test-login/'+users[0]+'?panel=providers',process.env.SEO_PROVIDER_SCREENSHOTS_DIR);
        }
        console.log('Search engines: persistent jobs, quotas, reports, consent, permissions, canonical and translated URLs passed.');
        console.log('Provider setup: encrypted credentials, OAuth state and PKCE, API access, CSRF and disconnection passed.');
    }finally{
        if(server)await new Promise(resolve=>server.close(resolve));
        await providerSetup.cleanSetup(db);
        await db.query('UPDATE seo_engine_settings SET enabled=0,next_sync=NULL');
        for(const id of listings){
            await db.execute('DELETE FROM seo_indexnow_changes WHERE listing_id=?',[id]);
            await db.execute('DELETE FROM seo_indexnow_known WHERE listing_id=?',[id]);
            await db.execute('DELETE FROM listings WHERE id=?',[id]);
        }
        await db.execute('DELETE FROM seo_engine_inspections WHERE origin=?',[site]);
        await db.execute('DELETE FROM seo_engine_reports WHERE origin=?',[site]);
        await db.execute('DELETE FROM seo_engine_jobs WHERE origin=?',[site]);
        if(organicVisit){
            await db.execute('DELETE FROM site_presence WHERE visit_id=?',[organicVisit]);
            await db.execute('DELETE FROM site_visits WHERE id=?',[organicVisit]);
        }
        if(category)await db.execute('DELETE FROM categories WHERE id=?',[category]);
        for(const id of users){
            await db.execute("DELETE FROM admin_logs WHERE admin_id=? AND action='seo_engine_setting'",[id]);
            await db.execute('DELETE FROM users WHERE id=?',[id]);
        }
        await db.end();
    }
}
run().catch(error=>{console.error(error.stack);process.exitCode=1;});

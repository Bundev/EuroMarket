const assert = require('node:assert/strict');
const {createHmac,randomBytes,randomUUID} = require('node:crypto');
const {setTimeout:delay} = require('node:timers/promises');
const express = require('express');
const session = require('express-session');
const verify = require('./test-environment');

const agent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const testKey = randomUUID();

async function run() {
    await verify();
    process.env.ANALYTICS_TEST_TRACKING='1';
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    const apply=require('./apply-migrations');
    await apply(db,['041_catalog_analytics.sql']);
    await apply(db,['041_catalog_analytics.sql']);
    await apply(db,['042_catalog_zero_results.sql','043_catalog_search_text.sql']);
    await apply(db,['043_catalog_search_text.sql']);
    const catalog=require('../models/catalogAnalytics.model');
    const report=require('../models/catalogReport.model');
    const period=require('../models/siteVisitReport.model').parsePeriod;
    const yesterday=period({period:'yesterday'}).start;
    const today=period({period:'today'}).start;
    const [[original]]=await db.query("SELECT DATE_FORMAT(first_day,'%Y-%m-%d') AS first FROM catalog_analytics_state WHERE id=1");
    const [[savedDay]]=await db.execute('SELECT activity_at,supply_at FROM catalog_analytics_days WHERE day=?',[yesterday]);
    assert.ok(!savedDay?.activity_at,'Use an isolated test database without an existing rollup for yesterday');
    let server, country, other, city, parent, child, item, hidden, seller, buyer, admin, deal;
    const hashes=[];
    const begin=performance.now();
    async function insert(sql,args) { return (await db.execute(sql,args))[0].insertId; }
    async function waitFor(find, expected) {
        for(let attempt=0;attempt<60;attempt++){
            if(await find()===expected)return;
            await delay(25);
        }
        assert.equal(await find(), expected);
    }
    try{
        const [phraseColumns]=await db.query(`SELECT table_name AS name, character_set_name AS charset, collation_name AS collation
            FROM information_schema.columns WHERE table_schema=DATABASE() AND (
                (table_name='site_page_views' AND column_name='catalog_phrase') OR
                (table_name='catalog_terms_daily' AND column_name='phrase')
            ) ORDER BY table_name`);
        assert.deepEqual(phraseColumns,[
            {name:'catalog_terms_daily',charset:'utf8mb4',collation:'utf8mb4_unicode_ci'},
            {name:'site_page_views',charset:'utf8mb4',collation:'utf8mb4_unicode_ci'}
        ]);
        country=await insert("INSERT INTO countries(code,name,currency,language) VALUES ('QX','Nordland','EUR','de')");
        other=await insert("INSERT INTO countries(code,name,currency,language) VALUES ('QY','Southland','EUR','de')");
        city=await insert("INSERT INTO cities(country_id,name) VALUES (?,'Lindenstadt')",[country]);
        parent=await insert('INSERT INTO categories(slug,name) VALUES (?,?)',['catalog-root-'+testKey,'Electronics fixture']);
        child=await insert('INSERT INTO categories(parent_id,slug,name) VALUES (?,?,?)',[parent,'catalog-child-'+testKey,'Phones fixture']);
        async function account(name,role) {
            return insert("INSERT INTO users(name,email,password_hash,role) VALUES (?,?,'fixture',?)",[name,randomUUID()+'@example.invalid',role]);
        }
        seller=await account('Catalogue seller','user');
        buyer=await account('Catalogue buyer','user');
        admin=await account('Catalogue admin','admin');
        const listing=(title,status)=>insert(`INSERT INTO listings(user_id,category_id,country_id,city_id,title,description,price,currency,status)
            VALUES (?,?,?,?,?,'Fixture catalogue entry',150,'EUR',?)`,[seller,child,country,city,title,status]);
        item=await listing('iPhone 15 Pro','active');
        hidden=await listing('Samsung Galaxy','draft');
        const conversation=await insert("INSERT INTO conversations(listing_id,buyer_id,seller_id,listing_title) VALUES (?,?,?,'Fixture')",[item,buyer,seller]);
        for(const user of [seller,buyer,buyer]) await db.execute(
            "INSERT INTO messages(conversation_id,sender_id,body,client_key,created_at) VALUES (?,?,'Fixture',?,UTC_TIMESTAMP(3))",[conversation,user,randomUUID()]);
        await db.execute("INSERT INTO listing_analytics_events(listing_id,visitor_id,event_type,occurred_at) VALUES (?,?,'favorite_add',UTC_TIMESTAMP(3))",[item,buyer]);
        deal=await insert(`INSERT INTO deals(listing_id,buyer_id,seller_id,price,currency,status,completed_at)
            VALUES (?,?,?,150,'EUR','completed',CURRENT_TIMESTAMP(3))`,[item,buyer,seller]);

        const app=express(), sessions=session({secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false});
        app.get('/catalog-fixture/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            if(![seller,buyer,admin].includes(id))return res.sendStatus(404);
            req.session.user={id};
            if(['uk','pl','de','ru'].includes(req.query.lang))req.session.adminLocale=req.query.lang;
            if(id===admin && req.query.screen==='1') {
                return res.redirect('/admin?period=custom&from='+yesterday+'&to='+today+'&catalog_country='+country);
            }
            return res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},
            trustedProxies:['127.0.0.1/32'],sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const get=(path,cookie='',headers={})=>fetch(origin+path,{redirect:'manual',headers:{'User-Agent':agent,Cookie:cookie,...headers}});
        const sign=async id=>(await get('/catalog-fixture/'+id)).headers.get('Set-Cookie').split(';')[0];
        function consent() {
            const id=randomBytes(16).toString('hex');
            hashes.push(createHmac('sha256',process.env.SESSION_SECRET).update(id).digest());
            return 'em_analytics_consent=v2; em_analytics_id='+id;
        }
        const guest=consent(), administrator=await sign(admin), buyerSession=await sign(buyer);
        const categoryPath='/category/catalog-root-'+testKey+'?country_id='+country;
        const place=new URLSearchParams({ country_id:country, city_id:city, category_id:child });
        const hits='/search?'+place+'&search=iPhone';
        const misses='/search?'+place+'&search=Samsung';
        const listingPath=require('../services/seo').listingPath({id:item,title:'iPhone 15 Pro'});
        assert.equal((await get(categoryPath,guest)).status,200);
        assert.equal((await get(listingPath,guest)).status,200);
        for(let i=0;i<3;i++)assert.equal((await get(hits,guest)).status,200);
        assert.equal((await get(misses,guest)).status,200);
        for(let i=0;i<4;i++)assert.equal((await get(hits,consent())).status,200);
        await get(misses,consent(),{'User-Agent':'Googlebot'});
        await get(misses,consent(),{'Sec-Purpose':'prefetch'});
        await get(misses,consent(),{'Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty'});
        await get(misses,administrator+'; '+consent());
        await get(misses+'&page=2',consent());
        await get('/search?'+place+'&search=fixture%40example.invalid',consent());
        await get('/search?'+place+'&search=%2B380999990003',consent());
        const measured=async()=>Number((await db.execute(
            'SELECT COUNT(*) AS n FROM site_page_views WHERE catalog_country_id=? AND catalog_search_key IS NOT NULL',[country]))[0][0].n);
        await waitFor(measured,6);
        assert.equal((await db.execute('SELECT COUNT(*) n FROM site_page_views WHERE catalog_country_id=? AND catalog_phrase=?',[country,'iPhone']))[0][0].n,5);
        assert.equal((await get('/admin/catalog-analytics/cities/csv',buyerSession)).status,403);
        assert.equal((await get('/admin/catalog-analytics/cities/csv')).status,302);

        const scope=report.filters({catalog_country:String(country)});
        const now=await report.report(period({period:'today'}),scope);
        const row=now.categories.find(entry=>entry.id===parent);
        assert.equal(row.current.active,1);
        assert.equal(row.current.new_listings,2);
        assert.equal(row.current.category_views,1);
        assert.equal(row.current.listing_views,1);
        assert.equal(row.current.visitors,1,'Same visitor across parent and child is counted once');
        assert.equal(row.current.searches,6);
        assert.equal(row.current.empty_searches,1);
        assert.equal(row.current.favorites,1);
        assert.equal(row.current.conversations,1,'Only the first buyer message is counted');
        assert.equal(row.current.deals,1);
        assert.equal(row.current.completed,1);
        assert.equal(now.cities.find(entry=>entry.id===city).current.sellers,1);
        assert.equal(now.phrases.length,1,'Five matching public phrases meet the display threshold');
        assert.ok(!row.gap);
        assert.equal(await report.report(period({period:'today'}),scope),now,'Identical selection uses cached group report');
        const filtered=await report.report(period({period:'today'}),report.filters({
            catalog_country:String(country),catalog_city:String(city),catalog_category:String(parent),catalog_subcategory:String(child)
        }));
        assert.equal(filtered.categories.length,1);
        assert.equal(filtered.categories[0].id,child);
        assert.equal(filtered.categories[0].current.category_views,0);
        const empty=await report.report(period({period:'today'}),report.filters({catalog_country:String(other)}));
        assert.equal(empty.cities.length,0);

        // The collector maps public suggestions in different languages to one stored phrase.
        for(const search of ['ноутбук','laptop','portátil']){
            const params=new URLSearchParams(place);
            params.set('search',search);
            assert.equal((await get('/search?'+params,consent())).status,200);
        }
        await waitFor(measured,9);
        const [[localized]]=await db.execute('SELECT COUNT(*) AS searches FROM site_page_views WHERE catalog_country_id=? AND catalog_phrase=?',[country,'ноутбук']);
        assert.equal(localized.searches,3);

        // Yesterday's synthetic events and recorded snapshot are independent of today's stock.
        const [[oldVisit]]=await db.execute('SELECT id FROM site_visits WHERE visitor_hash=?',[hashes[0]]);
        await db.execute(`UPDATE site_visits SET started_at=UTC_TIMESTAMP(3)-INTERVAL 1 DAY WHERE id=?`,[oldVisit.id]);
        const europeanPhrase='Łódź café Größe';
        const event=(day,phrase)=>[oldVisit.id,'/search','search','ru',day+' 00:00:00',child,country,city,randomBytes(32),1,phrase];
        const values=[
            ...Array.from({length:24},()=>event(yesterday,'iPhone')),
            ...Array.from({length:2},()=>event(yesterday,'ноутбук')),
            ...Array.from({length:2},()=>event(yesterday,europeanPhrase)),
            ...Array.from({length:3},()=>event(today,europeanPhrase))
        ];
        await db.query(`INSERT INTO site_page_views
            (visit_id,page_path,page_kind,locale,viewed_at,catalog_category_id,catalog_country_id,catalog_city_id,catalog_search_key,catalog_empty,catalog_phrase)
            VALUES ?`,[values]);
        await db.execute('UPDATE catalog_analytics_state SET first_day=? WHERE id=1',[yesterday]);
        await db.execute('INSERT INTO catalog_analytics_days(day,supply_at) VALUES (?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE supply_at=VALUES(supply_at)',[yesterday]);
        await db.execute('INSERT INTO catalog_supply_daily (day,category_id,country_id,city_id,listings) VALUES (?,?,?,?,4)',[yesterday,child,country,city]);
        await catalog.closeDay(yesterday);
        await catalog.closeDay(yesterday);
        const mixed=await report.report(period({period:'custom',from:yesterday,to:today}),report.filters({
            catalog_country:String(country),catalog_city:String(city),catalog_category:String(parent),catalog_subcategory:String(child)
        }));
        assert.equal(mixed.phrases.length,3);
        assert.deepEqual(new Map(mixed.phrases.map(row=>[row.phrase,Number(row.searches)])),new Map([
            ['iPhone',29],['ноутбук',5],[europeanPhrase,5]
        ]));
        assert.ok(mixed.phrases.every(row=>Number(row.category_id)===child && Number(row.city_id)===city));
        await db.execute('UPDATE countries SET is_active=0 WHERE id=?',[country]);
        await db.execute('UPDATE categories SET is_active=0 WHERE id=?',[child]);
        const before=await report.report(period({period:'yesterday'}),{...scope,metric:'searches'});
        const previous=before.cities.find(entry=>entry.id===city);
        assert.equal(previous.current.active,0);
        assert.equal(previous.current.searches,28);
        assert.equal(previous.current.supply,4);
        assert.equal(previous.perListing,7);
        assert.equal(previous.noResults,1);
        assert.ok(previous.gap);
        assert.equal(before.coverage.compare,false);
        const change=await report.report(period({period:'today'}),{...scope,metric:'searches'});
        assert.equal(change.categories.find(entry=>entry.id===child).change.value,-16);
        const missingDay=catalog.dayKey(Date.parse(yesterday)-catalog.dayMs);
        const missing=await report.report(period({period:'custom',from:missingDay,to:missingDay}),
            report.filters({catalog_city:String(city)}));
        assert.equal(missing.coverage.any,false);
        assert.equal(missing.coverage.supply,false);
        assert.equal(missing.cities[0].current.supply,null);
        assert.equal(missing.cities[0].change,null);
        const csv=await get('/admin/catalog-analytics/demand/csv?period=yesterday&catalog_country='+country,administrator);
        assert.equal(csv.status,200);
        assert.match(csv.headers.get('content-type'),/text\/csv/);
        assert.match(await csv.text(),/Lindenstadt/);
        const excel=await get('/admin/catalog-analytics/cities/xlsx?period=yesterday',administrator);
        assert.equal(excel.status,200);
        assert.equal(Buffer.from(await excel.arrayBuffer()).subarray(0,2).toString(),'PK');
        const keywords=await get('/admin/catalog-analytics/queries/csv?period=today&catalog_country='+country,administrator);
        assert.equal(keywords.status,200);
        const csvText=await keywords.text();
        assert.match(csvText,/iPhone/);
        assert.doesNotMatch(csvText,/example\.invalid|380999990003|visitor_hash/);
        const categories=await get('/admin/catalog-analytics/categories/csv?period=today&catalog_country='+country,administrator);
        assert.equal(categories.status,200);
        assert.match(await categories.text(),/Phones fixture/);
        assert.equal((await get('/admin/catalog-analytics/categories/csv?catalog_city='+city+'&catalog_country='+other,administrator)).status,400);

        await db.execute('UPDATE countries SET is_active=1 WHERE id=?',[country]);
        await db.execute('UPDATE categories SET is_active=1 WHERE id=?',[child]);
        await catalog.snapshot();
        const [[snapshot]]=await db.execute('SELECT listings FROM catalog_supply_daily WHERE day=? AND country_id=? AND city_id=?',[today,country,city]);
        assert.equal(snapshot.listings,1);
        const page=await get('/admin?period=today&catalog_country='+country+'&catalog_metric=new_listings',administrator);
        assert.equal(page.status,200);
        const overviewHtml=await page.text();
        assert.match(overviewHtml,/catalog-analytics-title/);
        assert.match(overviewHtml,/id="catalog-zero-results"[^>]+data-overview-url=/);
        const zeroFragment='/admin?period=today&overview_block=catalog-zero-results';
        assert.notEqual((await get(zeroFragment)).status,200);
        const fragment=await get(zeroFragment,administrator);
        assert.equal(fragment.status,200);
        assert.match(fragment.headers.get('cache-control'),/private, no-store/);
        const fragmentHtml=await fragment.text();
        assert.match(fragmentHtml,/^\s*<details[^>]+id="catalog-zero-results"/);
        assert.doesNotMatch(fragmentHtml,/<html/);

        // The expanded report uses actual successful searches, public phrases and the original safe filters.
        const zeroReport=require('../models/catalogZeroResults.model');
        const zeroQuery=new URLSearchParams(place);
        zeroQuery.set('search','  SaMsUnG  ');
        zeroQuery.set('max_price','1');
        zeroQuery.set('currency','EUR');
        const zeroPath='/uk/search?'+zeroQuery;
        const repeated=consent();
        for(let index=0;index<3;index++) assert.equal((await get(zeroPath,repeated)).status,200);
        for(let index=0;index<5;index++)assert.equal((await get(zeroPath,consent())).status,200);
        await get(zeroPath,consent(),{'User-Agent':'Googlebot'});
        await get(zeroPath,consent(),{'Sec-Purpose':'prefetch'});
        await get(zeroPath+'&page=2',consent());
        await get(zeroPath+'&min_price=10',consent());
        const recorded=async()=>Number((await db.execute("SELECT COUNT(*) AS n FROM site_page_views WHERE catalog_country_id=? AND catalog_empty_hint='price'",[country]))[0][0].n);
        await waitFor(recorded,6);
        const selection={zero_country:String(country),zero_city:String(city),zero_category:String(child),zero_language:'uk',zero_q:' SAMsUNG ',zero_min:'5'};
        const reportStarted=performance.now();
        const noResults=await zeroReport.report(period({period:'today'}),zeroReport.filters(selection));
        assert.ok(performance.now()-reportStarted<5000,'Bounded no-results fixture query');
        assert.equal(noResults.current.searches,6);
        assert.equal(noResults.current.misses,6);
        assert.equal(noResults.unique,1);
        assert.equal(noResults.rows[0].phrase,'Samsung');
        assert.equal(noResults.rows[0].hint,'price');
        assert.equal(noResults.rows[0].locale,'uk');
        assert.match(require('../services/catalogSearchMeasurement').replayPath(noResults.rows[0].replay,'Samsung'),/max_price=1/);
        assert.equal(noResults.repeat.length,1);
        assert.equal(noResults.growing.length,1);
        const tooFew=await zeroReport.report(period({period:'today'}),zeroReport.filters({...selection,zero_min:'7'}));
        assert.equal(tooFew.rows.length,0);
        const wrongLanguage=await zeroReport.report(period({period:'today'}),zeroReport.filters({...selection,zero_language:'fr'}));
        assert.equal(wrongLanguage.current.searches,0);
        const download='/admin/catalog-analytics/no-results/';
        const downloadParams=new URLSearchParams({period:'today',...selection});
        assert.equal((await get(download+'csv?'+downloadParams,buyerSession)).status,403);
        assert.equal((await get(download+'xlsx?'+downloadParams)).status,302);
        assert.equal((await get(download+'csv?zero_min=bad',administrator)).status,400);
        const zeroCsv=await get(download+'csv?'+downloadParams,administrator);
        assert.equal(zeroCsv.status,200);
        assert.match(await zeroCsv.text(),/Samsung/);
        const zeroXlsx=await get(download+'xlsx?'+downloadParams,administrator);
        assert.equal(zeroXlsx.status,200);
        assert.equal(Buffer.from(await zeroXlsx.arrayBuffer()).subarray(0,2).toString(),'PK');

        const paging= ['uk','pl'].flatMap(locale=>require('../services/smartSearch').popular.flatMap(phrase=>
            Array.from({length:5},()=>[oldVisit.id,'/search','search',locale,today+' 00:00:00',child,country,city,randomBytes(32),1,phrase])));
        await db.query("INSERT INTO site_page_views (visit_id,page_path,page_kind,locale,viewed_at,catalog_category_id,catalog_country_id,catalog_city_id,catalog_search_key,catalog_empty,catalog_phrase) VALUES ?",[paging]);
        const pageScope=zeroReport.filters({zero_country:String(country),zero_sort:'phrase'});
        const firstPage=await zeroReport.report(period({period:'today'}),pageScope);
        const secondPage=await zeroReport.report(period({period:'today'}),{...pageScope,page:2});
        assert.equal(firstPage.rows.length,25);
        assert.ok(secondPage.rows.length>0);
        assert.ok(secondPage.rows.every(item=>!firstPage.rows.some(other=>item.phrase===other.phrase && item.locale===other.locale)));

        {
            const queryReport=require('../models/catalogSearchQueries.model');
            const reportPeriod=period({period:'today'});
            const selectionQueries={sq_country:String(country),sq_city:String(city),sq_category:String(parent)};
            const searchStats=(extra={})=>queryReport.report(reportPeriod,queryReport.filters({...selectionQueries,...extra}));
            const measuredText=async()=>Number((await db.execute(
                'SELECT COUNT(*) AS n FROM site_page_views WHERE catalog_country_id=? AND catalog_search_text IS NOT NULL',[country]))[0][0].n);
            const known=await measuredText();
            const examples=[['ru','  \u0413\u043e\u0440\u043d\u044b\u0439  \u0412\u0435\u043b\u043e\u0441\u0438\u043f\u0435\u0434  '],
                ['uk','\u0414\u0438\u0442\u044f\u0447\u0438\u0439 \u0432\u0456\u0437\u043e\u043a'],['pl','Rower g\u00f3rski'],['de','K\u00fchlschrank'],['en','LAPTOP Lenovo']];
            function searchUrl(search,language,extra={}){
                const query=new URLSearchParams(place);
                if(search!==null)query.set('search',search);
                for(const [key,value] of Object.entries(extra))query.set(key,value);
                return '/'+language+'/search?'+query;
            }
            for(const [language,phrase] of examples){
                assert.equal((await get(searchUrl(phrase,language),consent())).status,200);
            }
            const mixedQueryUrl=searchUrl('iPhone 15','uk');
            const price={currency:'EUR',max_price:'1'};
            assert.equal((await get(mixedQueryUrl,buyerSession+'; '+consent())).status,200);
            assert.equal((await get(searchUrl('iPhone 15','uk',price),consent())).status,200);
            assert.equal((await get(searchUrl(null,'uk',price),consent())).status,200);
            await get(searchUrl('iPhone 15 Pro Max','uk'));
            await get(searchUrl('iphone Maria Fiction','uk'),consent());
            await get(searchUrl('iphone synthetic@example.invalid','uk'),consent());
            await get(searchUrl('iphone +380999990003','uk'),consent());
            await get(searchUrl('iphone \uff20private','uk'),consent());
            await waitFor(measuredText,known+9);
            const [[anonymous]]=await db.execute("SELECT visit_id,catalog_search_key FROM site_page_views WHERE catalog_country_id=? AND catalog_search_text='iphone 15 pro max'",[country]);
            assert.equal(anonymous.visit_id,null);
            assert.ok(anonymous.catalog_search_key.equals(Buffer.alloc(32)));

            const visible=await searchStats();
            for(const [,phrase] of examples){
                const normalized=require('../services/smartSearch').normalize(phrase);
                assert.equal(visible.rows.find(row=>row.term===normalized)?.searches,1,normalized);
            }
            const [[signedIn]]=await db.execute(
                "SELECT COUNT(*) AS n FROM site_page_views p JOIN site_visits v ON v.id=p.visit_id WHERE p.catalog_country_id=? AND p.catalog_search_text='iphone 15' AND v.authenticated=1",[country]);
            assert.equal(signedIn.n,1);
            const german=await searchStats({sq_language:'de',sq_q:'K\u00dcHLSCH'});
            assert.deepEqual(german.rows.map(row=>row.term),['k\u00fchlschrank']);
            for(const sq_tab of ['all','results','empty']){
                const matches=await searchStats({sq_tab,sq_q:'iphone 15'});
                const row=matches.rows.find(row=>row.term==='iphone 15');
                assert.deepEqual([row.searches,row.results,row.misses,row.share],[2,1,1,0.5]);
                const link=require('../services/catalogSearchMeasurement').replayPath(row.replay,row.term,true);
                assert.ok(link?.includes('city_id='+city));
            }
            assert.ok(!(await searchStats({sq_tab:'results'})).rows.some(row=>row.term==='k\u00fchlschrank'));
            assert.equal((await searchStats({sq_type:'filters'})).rows[0].term,'');
            assert.ok(!visible.rows.some(row=>row.term?.includes('maria')||row.term?.includes('@')||row.term?.includes('999990003')));
            const [[leaked]]=await db.execute(
                "SELECT COUNT(*) AS n FROM site_page_views WHERE catalog_country_id=? AND CONCAT_WS(' ',catalog_search_text,catalog_phrase,catalog_replay) REGEXP 'fiction|example.invalid|999990003|private'",[country]);
            assert.equal(leaked.n,0);

            const queryUrl='/admin/catalog-analytics/searches/';
            const paramsForQueries=new URLSearchParams({period:'today',...selectionQueries,sq_q:'rower',sq_tab:'empty'});
            const dashboard=await get('/admin?'+paramsForQueries,administrator);
            assert.equal(dashboard.status,200);
            const overview=await dashboard.text();
            assert.match(overview,/catalog-search-queries-title/);
            assert.match(overview,/rower g\u00f3rski/);
            assert.match(overview,/search\?search=rower\+g%C3%B3rski/);
            assert.equal((await get(queryUrl+'csv?'+paramsForQueries,buyerSession)).status,403);
            assert.equal((await get(queryUrl+'csv?sq_sort=invalid',administrator)).status,400);
            const csv=await get(queryUrl+'csv?'+paramsForQueries,administrator);
            assert.equal(csv.status,200);
            const csvText=await csv.text();
            assert.match(csvText,/rower g\u00f3rski/);
            assert.doesNotMatch(csvText,/iphone|fiction|example.invalid/i);
            const excel=await get(queryUrl+'xlsx?'+paramsForQueries,administrator);
            assert.equal(excel.status,200);
            assert.equal(Buffer.from(await excel.arrayBuffer()).subarray(0,2).toString(),'PK');

            const queryPaging=Array.from({length:29},(_,i)=>[oldVisit.id,'/search','search','de',today+' 00:00:00',
                child,country,city,randomBytes(32),1,'fahrrad m'+i]);
            await db.query("INSERT INTO site_page_views (visit_id,page_path,page_kind,locale,viewed_at,catalog_category_id,catalog_country_id,catalog_city_id,catalog_search_key,catalog_empty,catalog_search_text) VALUES ?",[queryPaging]);
            const queryPage=await searchStats({sq_q:'fahrrad',sq_sort:'phrase'});
            const nextQueryPage=await searchStats({sq_q:'fahrrad',sq_sort:'phrase',sq_page:'2'});
            assert.deepEqual([queryPage.totalRows,queryPage.rows.length,nextQueryPage.rows.length],[29,25,4]);
            assert.ok(nextQueryPage.rows.every(row=>!queryPage.rows.some(first=>first.term===row.term)));
            console.log('Buyer search queries: one-off phrases, localized text, privacy, signed-in and guest searches, filters-only, tabs, replay, export and pagination passed.');
        }

        if(process.env.CATALOG_SCREENSHOTS==='1') await require('./catalog-analytics-browser')(origin,admin,country);
        console.log('Catalogue analytics: consent, deduplication, filters, rollups, historical stock, exports, access and cache passed ('+
            Math.round(performance.now()-begin)+' ms for the complete scenario).');
    }finally{
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        for(const hash of hashes){
            await db.execute('DELETE FROM site_visits WHERE visitor_hash=?',[hash]);
            await db.execute('DELETE FROM site_presence WHERE visitor_hash=?',[hash]);
            await db.execute('DELETE FROM site_visitors WHERE visitor_hash=?',[hash]);
            await db.execute('DELETE FROM registration_touches WHERE visitor_hash=?',[hash]);
        }
        if(country)await db.execute('DELETE FROM site_page_views WHERE visit_id IS NULL AND catalog_country_id=?',[country]);
        if(country)for(const table of ['catalog_activity_daily','catalog_terms_daily','catalog_supply_daily'])await db.execute('DELETE FROM '+table+' WHERE country_id=?',[country]);
        await db.execute('UPDATE catalog_analytics_state SET first_day=? WHERE id=1',[original.first]);
        if(savedDay)await db.execute('UPDATE catalog_analytics_days SET activity_at=NULL,supply_at=? WHERE day=?',[savedDay.supply_at,yesterday]);
        else await db.execute('DELETE FROM catalog_analytics_days WHERE day=?',[yesterday]);
        if(deal)await db.execute('DELETE FROM deals WHERE id=?',[deal]);
        for(const id of [item,hidden].filter(Boolean))await db.execute('DELETE FROM listings WHERE id=?',[id]);
        for(const id of [seller,buyer,admin].filter(Boolean))await db.execute('DELETE FROM users WHERE id=?',[id]);
        for(const id of [child,parent].filter(Boolean))await db.execute('DELETE FROM categories WHERE id=?',[id]);
        if(city)await db.execute('DELETE FROM cities WHERE id=?',[city]);
        for(const id of [country,other].filter(Boolean))await db.execute('DELETE FROM countries WHERE id=?',[id]);
        await db.end();
    }
}

run().catch(error=>{console.error(error.stack||error.code);process.exitCode=1;});

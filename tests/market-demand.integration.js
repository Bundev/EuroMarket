const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const express=require('express');
const session=require('express-session');
const verify=require('./test-environment');
const {spawn}=require('node:child_process');
const {existsSync,mkdirSync}=require('node:fs');
const {join}=require('node:path');

async function run(){
    await verify();
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    await require('./apply-migrations')(db,['055_market_demand_analytics.sql']);
    const model=require('../models/marketDemand.model');
    const service=require('../services/marketDemandReport');
    const {parsePeriod}=require('../models/siteVisitReport.model');
    const catalog=require('../models/catalogAnalytics.model');
    const ids={users:[],categories:[],listings:[],deals:[],visits:[]};
    const days=new Map();
    let server,city,originalFirst;
    try{
        const [[country]]=await db.query("SELECT id,currency FROM countries WHERE code='UA' AND is_active=1");
        for(const role of ['admin','user','user','user']){
            const [added]=await db.execute('INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,?)',
                ['Market fixture','market-'+randomUUID()+'@example.invalid','fixture',role]);
            ids.users.push(added.insertId);
        }
        const [added]=await db.execute("INSERT INTO cities(country_id,name) VALUES (?,'Market fixture city')",[country.id]);
        city=added.insertId;
        for(const label of ['Market fixture electronics','Market fixture tools']){
            const [category]=await db.execute('INSERT INTO categories(slug,name) VALUES (?,?)',['market-fixture-'+randomUUID(),label]);
            ids.categories.push(category.insertId);
        }
        require('../models/category.model').invalidate();
        const day=(distance)=>catalog.dayKey(Date.now()-distance*catalog.dayMs);
        const period=parsePeriod({period:'custom',from:day(3),to:day(1)});
        for(let n=1;n<=30;n++){
            const date=day(n);
            const [[old]]=await db.execute('SELECT activity_at,supply_at FROM catalog_analytics_days WHERE day=?',[date]);
            days.set(date,old);
            await db.execute("INSERT INTO catalog_analytics_days(day,activity_at,supply_at) VALUES (?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)) "+
                "ON DUPLICATE KEY UPDATE activity_at=VALUES(activity_at),supply_at=VALUES(supply_at)",[date]);
        }
        [[{first:originalFirst}]]=await db.query("SELECT DATE_FORMAT(first_day,'%Y-%m-%d') AS first FROM catalog_analytics_state WHERE id=1");
        await db.query("UPDATE catalog_analytics_state SET first_day=LEAST(first_day,UTC_DATE()-INTERVAL 30 DAY) WHERE id=1");
        for(let i=0;i<10;i++){
            const price=i===0?55:i===1?900:1200;
            const [item]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,city_id,title,description,price,currency,status,published_at) "+
                "VALUES (?,?,?,?,?,?,?,?,'active',?)",
                [ids.users[i<2?1:i%2?2:3],ids.categories[Number(i>=2)],country.id,city,'Market fixture '+i,'Fixture',price,i===1?'EUR':'UAH',day(i===0?1:7)+' 08:00:00']);
            ids.listings.push(item.insertId);
        }
        for(let n=1;n<=6;n++)for(const [i,category] of ids.categories.entries()){
            const searches=n<=3?(i===0?20:5):i===0?8:5;
            await db.execute("INSERT INTO catalog_activity_daily(day,country_id,city_id,category_id,category_views,listing_views,searches,empty_searches,favorites,conversations,new_listings,deals,completed) VALUES (?,?,?,?,0,0,?,?,0,0,0,0,0)",
                [day(n),country.id,city,category,searches,i===0?Math.floor(searches/2):0]);
            await db.execute("INSERT INTO catalog_supply_daily(day,country_id,city_id,category_id,listings) VALUES (?,?,?,?,?)",[day(n),country.id,city,category,i===0?2:8]);
            await db.execute("INSERT INTO catalog_terms_daily(day,country_id,city_id,category_id,phrase,searches,empty_searches) VALUES (?,?,?,?,?,?,?)",
                [day(n),country.id,city,category,i===0?'laptop':'private.fixture@example.invalid',i===0?searches:21,0]);
        }
        const supply=await model.snapshot();
        assert.equal(supply,true);
        const when=day(1)+' 10:00:00.000';
        const [visit]=await db.execute("INSERT INTO site_visits(visitor_hash,started_at,last_seen,locale) VALUES (?,?,?,'uk')",[randomBytes(32),when,when]);
        ids.visits.push(visit.insertId);
        await db.execute("INSERT INTO site_page_views(visit_id,page_path,page_kind,locale,viewed_at,catalog_country_id,catalog_city_id,catalog_category_id,catalog_search_key) VALUES (?,'/search','search','uk',?,?,?,?,?)",
            [visit.insertId,when,country.id,city,ids.categories[0],randomBytes(32)]);
        await db.execute("INSERT INTO site_page_views(visit_id,page_path,page_kind,locale,viewed_at,target_id) VALUES (?,'/listing/fixture','listing','uk',?,?)",
            [visit.insertId,day(1)+' 10:05:00.000',ids.listings[0]]);
        for(const [type,clock] of [['view','10:05'],['phone_reveal','10:11']]){
            await db.execute('INSERT INTO listing_analytics_events(listing_id,visitor_id,event_type,occurred_at) VALUES (?,?,?,?)',
                [ids.listings[0],ids.users[2],type,day(1)+' '+clock+':00.000']);
        }
        await db.execute("INSERT INTO listing_analytics_events(listing_id,visitor_id,event_type,occurred_at) VALUES (?,?,'view',?)",
            [ids.listings[0],ids.users[0],day(1)+' 10:06:00.000']);
        const [sale]=await db.execute("INSERT INTO deals(listing_id,buyer_id,seller_id,price,currency,status,completed_at) VALUES (?,?,?,?,?,'completed',FROM_UNIXTIME(?))",
            [ids.listings[1],ids.users[2],ids.users[1],900,'EUR',Date.parse(day(1)+'T12:00:00Z')/1000]);
        ids.deals.push(sale.insertId);
        assert.equal(await model.closeDay(day(1)),true);
        assert.equal(await model.closeDay(day(1)),false);
        const [[checks]]=await db.execute('SELECT tracked_searches,after_search,tracked_views,after_view,published,sold,sale_samples FROM catalog_market_daily WHERE day=? AND city_id=? AND category_id=?',[day(1),city,ids.categories[0]]);
        assert.deepEqual(Object.values(checks).map(Number),[1,1,1,1,1,1,1]);
        await model.closeDay(day(2));
        await model.closeDay(day(3));
        const scope={country:country.id,city,group:'category',sort:'priority',page:1};
        const data=await service.load(period,scope);
        const primary=data.rows.find(row=>row.id===ids.categories[0]);
        assert.equal(primary.searches,60);assert.equal(primary.previous,24);
        assert.equal(primary.demandIndex,80);assert.equal(primary.supplyIndex,20);
        assert.equal(primary.missRate,0.5);assert.equal(primary.priority,45);
        assert.equal(primary.sellers,1);
        assert.equal(data.totalStock.listings,10);
        assert.equal(data.totalStock.sellers,3);
        assert.equal(data.trackedDays,3);
        assert.equal(data.tracked.published,1);
        assert.ok(data.prices.some(row=>row.currency==='UAH')&&data.prices.some(row=>row.currency==='EUR'));
        assert.deepEqual(data.phrases.map(row=>row.phrase),['laptop']);
        const app=express(),sessions=session({secret:randomBytes(32).toString('hex'),resave:false,saveUninitialized:false});
        app.get('/market-fixture-login/:id',sessions,(req,res)=>{
            if(!ids.users.includes(Number(req.params.id)))return res.sendStatus(404);
            req.session.user={id:Number(req.params.id)};
            if(req.query.next==='market')return res.redirect('/admin/catalog-analytics/market?'+query);
            if(req.query.next==='seller')return res.redirect('/analytics?country=UA');
            if(req.query.next==='seo')return res.redirect('/admin/seo?tab=regions');
            res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'off',publicOrigin:'https://market-fixture.invalid'},sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const actor=async id=>(await fetch(origin+'/market-fixture-login/'+id)).headers.get('set-cookie').split(';')[0];
        const [admin,seller]=await Promise.all(ids.users.slice(0,2).map(actor));
        const query=new URLSearchParams({period:'custom',from:period.start,to:period.last,market_country:country.id,market_city:city});
        const path='/admin/catalog-analytics/market?'+query;
        const request=(path,cookie)=>fetch(origin+path,{headers:{cookie}});
        const page=await request(path,admin);
        assert.equal(page.status,200);
        assert.match(await page.text(),/Market fixture electronics/);
        assert.equal((await request(path,seller)).status,403);
        const csv=await request('/admin/catalog-analytics/market/csv?'+query,admin);
        assert.equal(csv.status,200);assert.match(await csv.text(),/Market fixture electronics[^\r\n]*45/);
        const xlsx=await request('/admin/catalog-analytics/market/xlsx?'+query,admin);
        assert.equal(xlsx.status,200);assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0,2).toString(),'PK');
        assert.equal((await request('/admin/seo?tab=regions',admin)).status,200);
        const own=await request('/analytics?country=UA',seller);
        assert.equal(own.status,200);
        assert.match(await own.text(),/Market fixture electronics/);
        if(process.env.MARKET_SCREENSHOTS==='1'){
            const directory=join(__dirname,'../docs/market-demand-screenshots');
            const chrome=process.env.CHROME_BIN||'C:\\Users\\PC\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
            mkdirSync(directory,{recursive:true});
            for(const [name,id] of [['market',ids.users[0]],['seller',ids.users[1]],['seo',ids.users[0]]]){
                const output=join(directory,name+'.png');
                await new Promise((resolve,reject)=>{
                    const child=spawn(chrome,['--headless=new','--no-sandbox','--disable-gpu-sandbox','--no-first-run','--window-size=1440,1450',
                        '--user-data-dir='+join(require('node:os').tmpdir(),'market-screenshot-'+randomUUID()),
                        '--screenshot='+output,origin+'/market-fixture-login/'+id+'?next='+name],{windowsHide:true,stdio:'ignore'});
                    const timer=setTimeout(()=>{child.kill();reject(new Error('Chrome timeout'));},30000);
                    child.on('error',error=>{clearTimeout(timer);reject(error);});
                    child.on('exit',code=>{clearTimeout(timer);code===0&&existsSync(output)?resolve():reject(new Error('Chrome screenshot failed'));});
                });
            }
        }
        console.log('Market demand: shares, comparison, distinct sellers, currencies, funnels, sales, phrase suppression, authorization and exports passed.');
    }finally{
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        for(const id of ids.deals)await db.execute('DELETE FROM deals WHERE id=?',[id]);
        for(const id of ids.visits)await db.execute('DELETE FROM site_visits WHERE id=?',[id]);
        for(const id of ids.listings)await db.execute('DELETE FROM listings WHERE id=?',[id]);
        if(city){
            for(const table of ['catalog_activity_daily','catalog_supply_daily','catalog_terms_daily','catalog_market_daily'])
                await db.execute('DELETE FROM '+table+' WHERE city_id=?',[city]);
            await db.execute('DELETE FROM cities WHERE id=?',[city]);
        }
        for(const id of ids.categories)await db.execute('DELETE FROM categories WHERE id=?',[id]);
        for(const id of ids.users)await db.execute('DELETE FROM users WHERE id=?',[id]);
        if(originalFirst)await db.execute('UPDATE catalog_analytics_state SET first_day=? WHERE id=1',[originalFirst]);
        for(const [day,row] of days){
            if(row)await db.execute('UPDATE catalog_analytics_days SET activity_at=?,supply_at=? WHERE day=?',[row.activity_at,row.supply_at,day]);
            else await db.execute('DELETE FROM catalog_analytics_days WHERE day=?',[day]);
        }
        await db.end();
    }
}
run().catch(error=>{console.error(error.stack||error.code);process.exitCode=1});

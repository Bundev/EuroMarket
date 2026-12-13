const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const express = require('express');
const session = require('express-session');
const verify = require('./test-environment');

async function run() {
    await verify();
    const db = require('../config/db');
    const [[selected]] = await db.query('SELECT DATABASE() AS name');
    assert.equal(selected.name,'euromarket_test');
    const [[table]] = await db.query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='seo_global_settings'");
    if (!table.n) await require('./apply-migrations')(db,['038_seo_management.sql']);
    await require('./apply-migrations')(db,['052_seo_audit_automation.sql','053_regional_seo.sql']);
    const users=[];
    const regionalPaths=[];
    const regionalCategoryIds=[];
    const regionalCities=[];
    let server,stopAudit;
    try {
        for (const role of ['admin','user']) {
            const [result]=await db.execute('INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,?)',
                ['SEO Fixture','seo-'+randomUUID()+'@example.invalid','fixture',role]);
            users.push(result.insertId);
        }
        const sessions=session({secret:randomBytes(48).toString('hex'),resave:false,saveUninitialized:false});
        const app=express();
        app.get('/fixture-seo/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            if(!users.includes(id))return res.sendStatus(404);
            req.session.user={id};res.sendStatus(204);
        });
        app.get('/fixture-seo-screen/:id/:tab',sessions,(req,res)=>{
            const id=Number(req.params.id);
            if(id!==users[0])return res.sendStatus(404);
            req.session.user={id};res.redirect('/admin/seo?tab='+encodeURIComponent(req.params.tab));
        });
        const targetApp=require('../config/app')({settings:{production:false,csp:'off',publicOrigin:'https://example.invalid'},
            trustedProxies:false,sessionMiddleware:sessions});
        app.use(targetApp);
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        async function actor(id) {
            const login=await fetch(origin+'/fixture-seo/'+id);
            const cookie=login.headers.get('set-cookie').split(';')[0];
            const html=await (await fetch(origin+'/',{headers:{cookie}})).text();
            return {cookie,csrf:html.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)[1]};
        }
        const admin=await actor(users[0]),ordinary=await actor(users[1]);
        const request=(path,who,body,csrf=who.csrf)=>fetch(origin+path,{method:body?'POST':'GET',redirect:'manual',
            headers:{cookie:who.cookie,...(body&&csrf?{'X-CSRF-Token':csrf}:{})},body:body&&new URLSearchParams(body)});
        assert.equal((await request('/admin/seo',ordinary)).status,403);
        assert.equal((await request('/admin/seo',admin)).status,200);
        assert.equal((await request('/admin/seo/global',admin,{locale:'uk',site_name:'Fixture SEO'},'bad')).status,403);
        assert.equal((await request('/admin/seo/global',admin,{locale:'uk',site_name:'Fixture SEO',meta_description:'Fixture description'})).status,303);
        assert.equal((await request('/admin/seo/page',admin,{locale:'uk',target_path:'/',meta_title:'Fixture home',index_mode:'noindex'})).status,303);
        const home=await (await request('/uk/',admin)).text();
        assert.match(home,/<title>Fixture home<\/title>/);
        assert.doesNotMatch(home,/rel="canonical"/);
        const polish=await (await request('/pl/',admin)).text();
        const german=await (await request('/de/',admin)).text();
        assert.match(polish,/hreflang="de"/);
        assert.match(german,/hreflang="pl"/);
        assert.doesNotMatch(polish,/hreflang="uk"/);
        const map=await (await request('/sitemap.xml',admin)).text();
        assert.match(map,/<loc>https:\/\/[^<]+\/pl\/<\/loc>/);
        assert.doesNotMatch(map,/<loc>https:\/\/[^<]+\/uk\/<\/loc>/);
        assert.equal((await request('/admin/seo/redirect',admin,{source_path:'/fixture-old',target_path:'https://evil.invalid',code:'301',is_active:'1'})).status,400);
        assert.equal((await request('/admin/seo/redirect',admin,{source_path:'/fixture-old',target_path:'/category/smartphones',code:'301',is_active:'1'})).status,303);
        assert.equal((await request('/fixture-old',admin)).headers.get('location'),'/category/smartphones');
        assert.equal((await request('/admin/seo/robots',admin,{path:'/fixture-private',is_active:'1'})).status,303);
        assert.match(await (await request('/robots.txt',admin)).text(),/Disallow: \/fixture-private/);
        assert.equal((await request('/admin/seo/audit',admin,{mode:'full',url:'https://outside.invalid/'})).status,400);
        const started=await request('/admin/seo/audit',admin,{mode:'quick'});
        assert.equal(started.status,303);
        const job=Number(new URL(started.headers.get('location'),origin).searchParams.get('run'));
        assert.ok(job>0);
        assert.equal((await request('/admin/seo/audit',admin,{mode:'full'})).status,409);
        assert.equal((await request('/admin/seo/audit/'+job+'/control',ordinary,{action:'pause'})).status,403);
        assert.equal((await request('/admin/seo/audit/'+job+'/control',admin,{action:'pause'})).status,303);
        assert.equal((await (await request('/admin/seo/audit/'+job+'/status',admin)).json()).state,'paused');
        const startAudit=()=>require('../services/seoAuditAutomation').start(targetApp,'https://example.invalid');
        stopAudit=startAudit();
        assert.equal((await request('/admin/seo/audit/'+job+'/control',admin,{action:'resume'})).status,303);
        assert.equal((await request('/admin/seo?tab=audit',admin)).status,200);
        const readProgress=async()=>{
            const [[row]]=await db.execute('SELECT automation_state AS state,automation_checked AS checked,automation_started AS started FROM seo_audit_runs WHERE id=?',[job]);
            return row;
        };
        let progress;
        for(let tries=0;tries<240;tries++){
            progress=await readProgress();
            if(progress.checked>0 || progress.state==='failed')break;
            await new Promise(resolve=>setTimeout(resolve,50));
        }
        assert.equal(progress?.state,'running');
        assert.ok(progress.checked>0);
        await stopAudit();
        stopAudit=null;
        const halted=await readProgress();
        assert.equal(halted.state,'running');
        assert.ok(halted.checked>=progress.checked);
        stopAudit=startAudit();
        let audit;
        for(let tries=0;tries<240;tries++){
            const [[row]]=await db.execute('SELECT id,findings FROM seo_audit_runs WHERE actor_id=? ORDER BY id DESC LIMIT 1',[users[0]]);
            const report=typeof row?.findings==='string'?JSON.parse(row.findings):row?.findings;
            if(report?.state==='failed')assert.fail('SEO background audit failed');
            if(report?.state==='done'){audit={...report,id:row.id};break;}
            await new Promise(resolve=>setTimeout(resolve,200));
        }
        assert.ok(audit?.checked>=halted.checked);
        assert.deepEqual((await readProgress()).started,halted.started);
        const [[notice]]=await db.execute('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND event_key=?',[users[0],'seo:audit:'+job]);
        assert.equal(Number(notice.n),1);
        assert.equal((await request('/admin/seo/audit/schedule',admin,{mode:'quick',minutes:'1440',enabled:'1'})).status,303);
        assert.equal((await request('/admin/seo/audit/schedule',admin,{mode:'quick',minutes:'1440',enabled:'0'})).status,303);
        await stopAudit(); stopAudit=null;
        const cancelled=await request('/admin/seo/audit',admin,{mode:'full',url:'/de/'});
        const cancelledId=Number(new URL(cancelled.headers.get('location'),origin).searchParams.get('run'));
        assert.equal((await request('/admin/seo/audit/'+cancelledId+'/control',admin,{action:'cancel'})).status,303);
        assert.equal((await (await request('/admin/seo/audit/'+cancelledId+'/status',admin)).json()).state,'cancelled');
        assert.equal((await request('/admin/seo/audit/'+cancelledId+'/control',admin,{action:'resume'})).status,409);
        assert.ok(audit.findings.some(row=>row.path==='/uk/' && row.code==='seoExcludedFromSitemap'));
        assert.equal((await request('/admin/seo/audit.csv?run='+audit.id,ordinary)).status,403);
        const exported=await request('/admin/seo/audit.csv?run='+audit.id,admin);
        assert.equal(exported.status,200);
        assert.match(exported.headers.get('content-type'),/text\/csv/);
        const [[market]]=await db.query("SELECT id,currency FROM countries WHERE code='UA' AND is_active=1");
        assert.ok(market,'Ukraine must be active in the SEO fixture');
        const regional=require('../services/regionalSeo');
        for(const [slug,name,parent] of [['regional-fixture','Regional fixture',null],['regional-fixture-child','Regional fixture child',0],['regional-fixture-other','Regional fixture other',null]]){
            const [category]=await db.execute('INSERT INTO categories(slug,name,parent_id) VALUES (?,?,?)',[slug,name,parent===0?regionalCategoryIds[0]:null]);
            regionalCategoryIds.push(category.insertId);
            for(const [language,label] of Object.entries({uk:'Тестова категорія',pl:'Kategoria testowa',de:'Testkategorie'}))
                await require('../models/translations.model').save(users[0],'category',category.insertId,language,
                    {name:label+(parent===0?' A':' B'),description:'',seoTitle:'',seoDescription:''},randomUUID());
        }
        for(const name of ['Київ SEO','Львів SEO']){
            const [city]=await db.execute('INSERT INTO cities(country_id,name) VALUES (?,?)',[market.id,name]);
            regionalCities.push(city.insertId);
        }
        for(const [city,category,count] of [[0,0,3],[0,1,12],[0,2,4],[1,1,11],[1,2,3]]){
            for(let n=0;n<count;n++)await db.execute("INSERT INTO listings(user_id,category_id,country_id,city_id,title,description,price,currency,status,published_at) VALUES (?,?,?,?,?,?,1,?,'active',UTC_TIMESTAMP())",
                [users[n%2],regionalCategoryIds[category],market.id,regionalCities[city],'SEO fixture '+city+' '+category+' '+n,'Regional fixture description '+city+' '+category+' '+n,market.currency]);
        }
        require('../models/category.model').invalidate();
        assert.equal(await regional.refresh(),true);
        assert.equal((await regional.details(market.id,regionalCities[0],regionalCategoryIds[1])).admitted,1);
        const landing=regional.pathFor('UA',regionalCities[0],'regional-fixture-child');
        regionalPaths.push(landing);
        assert.equal((await request('/admin/seo/regions',ordinary,{min_open:'11',min_keep:'8'})).status,403);
        assert.equal((await request('/admin/seo/regions',admin,{min_open:'11',min_keep:'8'},'bad')).status,403);
        assert.equal((await request('/admin/seo/regions',admin,{min_open:'8',min_keep:'8'})).status,400);
        assert.equal((await request('/admin/seo/page',admin,{locale:'uk',target_path:landing,meta_title:'{category} · {city}',seo_text:'Регіональна вибірка: {country}.',index_mode:'inherit'})).status,303);
        const metadata={};
        for(const [language,label] of Object.entries({uk:'Тестова категорія',pl:'Kategoria testowa',de:'Testkategorie'})){
            const url='/'+language+landing;
            const response=await request(url,admin);
            assert.equal(response.status,200);
            assert.equal(response.headers.get('x-robots-tag'),'index, follow');
            const html=await response.text();
            assert.ok(html.includes(label) && html.includes('Київ SEO'));
            assert.ok(html.includes('rel="canonical" href="https://example.invalid'+url+'"'));
            assert.ok(html.includes('hreflang="de"')&&html.includes('hreflang="pl"'));
            assert.ok(html.includes('BreadcrumbList')&&html.includes('CollectionPage'));
            const page=require('../services/seoAudit').parseDocument(html,response.headers);
            assert.ok(page.headings[0].includes(label));
            metadata[language]={url,title:page.title,description:page.description,h1:page.headings[0],canonical:page.canonical[0],alternates:page.alternates};
        }
        const filtered=await request('/uk'+landing+'?sort=newest',admin);
        assert.equal(filtered.headers.get('x-robots-tag'),'noindex, follow');
        assert.equal((await request('/uk/market/pl/city/'+regionalCities[0],admin)).status,404);
        const regionalMap=await (await request('/sitemap.xml',admin)).text();
        assert.ok(regionalMap.includes('https://example.invalid/de'+landing));
        assert.equal((await request('/admin/seo?tab=regions&locale=uk',admin)).status,200);
        const scoped=await request('/admin/seo/audit',admin,{mode:'full',category:String(regionalCategoryIds[1]),country:'UA'});
        assert.equal(scoped.status,303);
        const scopedId=Number(new URL(scoped.headers.get('location'),origin).searchParams.get('run'));
        stopAudit=startAudit();
        let scopedStatus;
        for(let tries=0;tries<180;tries++){
            scopedStatus=await (await request('/admin/seo/audit/'+scopedId+'/status',admin)).json();
            if(['done','failed'].includes(scopedStatus.state))break;
            await new Promise(resolve=>setTimeout(resolve,200));
        }
        assert.equal(scopedStatus?.state,'done');
        const [[regionalAudit]]=await db.execute('SELECT status,result,html_edges FROM seo_audit_urls WHERE run_id=? AND path=?',
            [scopedId,'/uk'+landing]);
        assert.equal(regionalAudit?.status,200);
        const decoded=value=>typeof value==='string'?JSON.parse(value):value;
        assert.ok(decoded(regionalAudit.html_edges).alternates.includes('/de'+landing));
        assert.ok(!decoded(regionalAudit.result).includes('seoHreflangIssue'));
        await stopAudit();
        stopAudit=null;
        const [[stock]]=await db.execute('SELECT COUNT(*) AS n FROM listings WHERE city_id=? AND category_id=?',
            [regionalCities[0],regionalCategoryIds[1]]);
        assert.equal(Number(stock.n),12);
        const [candidateRows]=await db.execute('SELECT id FROM listings WHERE city_id=? AND category_id=? ORDER BY id LIMIT 5',
            [regionalCities[0],regionalCategoryIds[1]]);
        const fixtureIds=candidateRows.map(row=>row.id);
        await db.query("UPDATE listings SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 DAY WHERE id IN (?)",[fixtureIds.slice(0,3)]);
        assert.equal(await regional.refresh(),true);
        assert.equal((await regional.details(market.id,regionalCities[0],regionalCategoryIds[1])).admitted,1);
        await db.query("UPDATE listings SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 DAY WHERE id IN (?)",[fixtureIds.slice(3)]);
        assert.equal(await regional.refresh(),true);
        assert.equal((await regional.details(market.id,regionalCities[0],regionalCategoryIds[1])).admitted,0);
        await db.query("UPDATE listings SET expires_at=UTC_TIMESTAMP(3)+INTERVAL 1 DAY WHERE id IN (?)",[fixtureIds]);
        assert.equal(await regional.refresh(),true);
        assert.equal((await regional.details(market.id,regionalCities[0],regionalCategoryIds[1])).admitted,1);
        assert.equal((await request('/admin/seo?tab=console',admin)).status,200);
        assert.equal((await request('/admin/seo/console/sitemap',admin,{})).status,409);
        const [[log]]=await db.execute("SELECT COUNT(*) AS n FROM admin_logs WHERE admin_id=? AND action LIKE 'seo_%'",[users[0]]);
        assert.ok(log.n>=4);
        if(process.env.SEO_SCREENSHOTS==='1'){
            await require('./seo-regional-browser')({origin,admin:admin.cookie,landing});
            const output=require('node:path').resolve(__dirname,'../docs/seo-stage3-metadata.json');
            await require('node:fs/promises').writeFile(output,JSON.stringify({metadata,audit:scopedStatus},null,2)+'\n');
        }
        console.log('SEO admin: auth, CSRF, metadata, noindex, redirects, robots, audit and journal passed.');
    } finally {
        await stopAudit?.();
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        await db.query("DELETE FROM seo_redirects WHERE source_path='/fixture-old'");
        await db.query("DELETE FROM seo_robots_rules WHERE path='/fixture-private'");
        await db.query("DELETE FROM seo_page_settings WHERE target_path='/' AND locale='uk'");
        await db.query("DELETE FROM seo_global_settings WHERE locale='uk' AND site_name='Fixture SEO'");
        await db.execute('DELETE FROM seo_change_history WHERE actor_id=?',[users[0]]);
        await db.execute('DELETE FROM seo_audit_runs WHERE actor_id=?',[users[0]]);
        for(const path of regionalPaths)await db.execute('DELETE FROM seo_page_settings WHERE target_path=?',[path]);
        for(const id of users)await db.execute('DELETE FROM listings WHERE user_id=?',[id]);
        for(const id of regionalCategoryIds.reverse())await db.execute('DELETE FROM categories WHERE id=?',[id]);
        for(const id of regionalCities)await db.execute('DELETE FROM cities WHERE id=?',[id]);
        for(const id of users){await db.execute('DELETE FROM admin_logs WHERE admin_id=?',[id]);await db.execute('DELETE FROM users WHERE id=?',[id]);}
        await db.end();
    }
}
run().catch(error=>{console.error(error.stack||error.code);process.exitCode=1});

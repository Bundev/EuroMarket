const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const express = require('express');
const session = require('express-session');
const sharp = require('sharp');

async function main() {
    await require('./test-environment')();
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    let server, originalLocales;
    try {
        [[originalLocales]]=await db.query('SELECT public_languages,public_default FROM market_locale_settings WHERE id=1');
        await db.execute('UPDATE market_locale_settings SET public_languages=? WHERE id=1',[JSON.stringify(require('../services/i18n').keys)]);
        const [[schema]]=await db.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='site_commercial_requests'");
        if (!Number(schema.n)) await require('./apply-migrations')(db,['047_site_information_and_commercial.sql']);
        await db.execute("INSERT INTO countries(code,name,currency,language,is_active) VALUES ('DE','Germany','EUR','de',1) ON DUPLICATE KEY UPDATE is_active=1");
        const roles={};
        for (const role of ['admin','user']) {
            const [row]=await db.execute('INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,?)',
                ['Commercial fixture',randomUUID()+'@example.invalid','fixture',role]);
            roles[role]=row.insertId;
        }
        const sessions=session({secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false});
        const app=express();
        app.get('/fixture/:role',sessions,(req,res)=>{
            if (roles[req.params.role]) req.session.user={id:roles[req.params.role]};
            res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const get=(path,cookie='',options={})=>fetch(origin+path,{redirect:'manual',...options,headers:{Cookie:cookie,'User-Agent':'Mozilla/5.0 Chrome/131.0.0.0',...options.headers}});
        const guestResponse=await get('/contacts');
        assert.equal(guestResponse.status,200);
        const guest=guestResponse.headers.get('set-cookie').split(';')[0];
        const admin=(await get('/fixture/admin')).headers.get('set-cookie').split(';')[0];
        const user=(await get('/fixture/user')).headers.get('set-cookie').split(';')[0];
        async function html(path,cookie,status=200) {
            const response=await get(path,cookie);
            const body=await response.text();
            assert.equal(response.status,status,path+' '+body.slice(0,150));
            return body;
        }
        const csrf=body=>body.match(/name="favorites-csrf-token" content="([a-f0-9]+)"/)?.[1];
        async function post(path,cookie,key,fields,multipart) {
            const body=multipart || new URLSearchParams({_csrf:key,...fields});
            return get(path,cookie,{method:'POST',body,headers:multipart?{'X-CSRF-Token':key,Accept:'application/json'}:{}});
        }
        const guestKey=csrf(await guestResponse.text()), adminKey=csrf(await html('/admin/information-pages',admin));
        const userKey=csrf(await html('/partners',user));
        assert.ok(guestKey && userKey && adminKey);
        for (const label of ['about','contacts','advertising','partners']) {
            for (const locale of ['uk','pl','de','ru']) {
                const page=await html('/'+locale+'/'+label,guest);
                assert.equal((page.match(/class="container site-breadcrumbs"/g)||[]).length,1);
                assert.match(page,/rel="canonical"/);
            }
        }
        assert.match(await html('/sitemap.xml',guest),/\/about/);
        await html('/admin/advertising',user,403);
        assert.equal((await post('/partners',guest,'bad',{})).status,403);
        const base={name:'Test Contact',email:'contact@example.invalid',phone:'',company:'Fixture Company',country:'DE',
            message:'Integration test application.'};
        const webp=await sharp({create:{width:80,height:50,channels:3,background:'#2563eb'}}).webp().toBuffer();
        const contact=new FormData();
        for (const [key,value] of Object.entries({name:base.name,email:base.email,category:'contact_general',subject:'Fixture contact ticket',
            body:'A question to the support team.',request_key:randomUUID(),honeypot:''})) contact.append(key,value);
        contact.append('files',new Blob([webp],{type:'image/webp'}),'test.webp');
        const sent=await post('/contacts',guest,guestKey,{},contact);
        assert.equal(sent.status,200,await sent.clone().text());
        const replyTarget=(await sent.json()).redirect;
        assert.match(await html(replyTarget,guest),/Fixture contact ticket/);
        assert.equal((await get(replyTarget,user)).status,404);
        const ticketAdmin='/admin'+replyTarget;
        assert.match(await html(ticketAdmin,admin),/contact@example\.invalid/);
        assert.equal((await post(ticketAdmin,admin,adminKey,{action:'reply',body:'A reply from the support team.',request_key:randomUUID()})).status,303);
        assert.equal((await post(ticketAdmin,admin,adminKey,{action:'note',body:'Private fixture note for staff.',request_key:randomUUID()})).status,303);
        const thread=await html(replyTarget,guest);
        assert.match(thread,/A reply from the support team/);
        assert.doesNotMatch(thread,/Private fixture note/);
        const again=await post('/contacts',guest,guestKey,{},contact);
        assert.equal((await again.json()).redirect,replyTarget);
        assert.equal((await post('/contacts',user,userKey,{name:base.name,email:base.email,category:'technical',
            subject:'Signed-in contact ticket',body:'Signed-in support request.',request_key:randomUUID()})).status,303);

        const adKey=randomUUID();
        assert.equal((await post('/advertising',guest,guestKey,{...base,request_key:adKey})).status,303);
        assert.equal((await post('/advertising',guest,guestKey,{...base,request_key:adKey})).status,303);
        const [[advertiser]]=await db.execute('SELECT id FROM site_commercial_requests WHERE request_key=?',[adKey]);
        const adminAd='/admin/advertising/requests/'+advertiser.id;
        assert.match(await html(adminAd,admin),/Fixture Company/);
        for (const [expected,status] of [['new','review'],['review','approved']]) {
            assert.equal((await post(adminAd,admin,adminKey,{status,expected,note:'Fixture note',request_key:randomUUID()})).status,303);
        }
        const partnerKey=randomUUID();
        assert.equal((await post('/partners',user,userKey,{...base,type:'shop',request_key:partnerKey})).status,303);
        const [[partner]]=await db.execute('SELECT id FROM site_commercial_requests WHERE request_key=?',[partnerKey]);
        assert.equal((await post('/admin/partners/requests/'+partner.id,admin,adminKey,
            {status:'review',expected:'new',request_key:randomUUID()})).status,303);
        assert.match(await html('/partners',user),new RegExp('#'+partner.id));
        const [[notice]]=await db.execute("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND event_key LIKE 'commercial:status:%'",[roles.user]);
        assert.equal(Number(notice.n),1);
        const upload=new FormData();
        upload.append('alt','Fixture banner');
        upload.append('image',new Blob([webp],{type:'image/webp'}),'test.webp');
        const uploaded=await post('/admin/site-info/image',admin,adminKey,{},upload);
        assert.equal(uploaded.status,200,await uploaded.clone().text());
        const [[image]]=await db.query("SELECT id FROM site_public_images WHERE alt_text='Fixture banner' ORDER BY id DESC LIMIT 1");
        assert.equal((await get('/site-info/image/'+image.id)).status,404);
        assert.equal((await post('/admin/advertising/placement',admin,adminKey,{mode:'placements',placement:'home',enabled:'1'})).status,303);
        const day=value=>new Date(Date.now()+value*86400000).toISOString().slice(0,16);
        const campaign={advertiser:advertiser.id,image:image.id,placement:'home',title:'Fixture campaign',destination:'https://example.invalid/advert',
            country:'DE',starts:day(-1),ends:day(1),status:'active',priority:'0'};
        assert.equal((await post('/admin/advertising/campaign',admin,adminKey,{...campaign,destination:'javascript:alert(1)'})).status,400);
        const savedCampaign=await post('/admin/advertising/campaign',admin,adminKey,campaign);
        assert.equal(savedCampaign.status,303,await savedCampaign.clone().text());
        const banner=await html('/?country=DE',guest);
        const token=banner.match(/data-ad-impression="([^"]+)"/)?.[1];
        assert.ok(token);
        assert.doesNotMatch(await html('/?country=all',guest),/data-ad-impression/);
        assert.equal((await get('/advertising/click/'+token,guest)).headers.get('location'),'https://example.invalid/advert');
        assert.equal((await get('/advertising/click/'+token,guest)).status,303);
        for (const _ of [0,1]) assert.equal((await post('/advertising/impression',guest,guestKey,{token})).status,204);
        const [[ad]]=await db.execute('SELECT id FROM site_ad_campaigns WHERE request_id=? AND title=?',[advertiser.id,campaign.title]);
        assert.ok(ad);
        const [[aggregate]]=await db.execute('SELECT SUM(clicks) AS clicks,SUM(impressions) AS impressions FROM site_ad_daily WHERE campaign_id=?',[ad.id]);
        assert.equal(Number(aggregate.clicks),1);
        assert.equal(Number(aggregate.impressions),1);
        for (const format of ['csv','xlsx']) {
            const report=await get('/admin/advertising/export/'+format,admin);
            assert.equal(report.status,200);
            assert.ok((await report.arrayBuffer()).byteLength>20);
        }
        assert.equal((await post('/admin/advertising/campaign',admin,adminKey,{...campaign,id:ad.id,starts:day(-3),ends:day(-1)})).status,303);
        assert.doesNotMatch(await html('/?country=DE',guest),/data-ad-impression/);
        assert.equal((await get('/advertising/click/'+token,guest)).status,404);
        await db.query("INSERT INTO site_traffic_hourly (bucket,dimension,label,entries) VALUES (UTC_DATE()-INTERVAL 1 DAY,'total','all',30),(UTC_DATE()-INTERVAL 1 DAY,'country','DE',25) ON DUPLICATE KEY UPDATE entries=entries+VALUES(entries)");
        assert.equal((await post('/admin/information-pages',admin,adminKey,{page:'advertising',locale:'ru',mode:'published',showTraffic:'1'})).status,303);
        assert.match(await html('/ru/advertising',guest),/Deutschland|География аудитории|Audience geography/);
        const cms={page:'about',locale:'ru',title:'Fixture heading <script>alert(1)</script>',body:'Publication fixture.'};
        assert.equal((await post('/admin/information-pages',admin,adminKey,{...cms,mode:'draft'})).status,303);
        assert.doesNotMatch(await html('/ru/about',guest),/Fixture heading/);
        const preview=await html('/admin/information-pages/preview?page=about&locale=ru',admin);
        assert.match(preview,/Fixture heading &lt;script&gt;/);
        assert.equal((await post('/admin/information-pages',admin,adminKey,{...cms,mode:'published'})).status,303);
        assert.match(await html('/ru/about',guest),/Fixture heading &lt;script&gt;/);
        await html('/admin/advertising?tab=campaigns',admin);
        await html('/admin/partners?tab=statistics',admin);
        if (process.env.SITE_INFO_SCREENSHOTS) {
            assert.equal((await post('/admin/information-pages',admin,adminKey,{...cms,title:'О площадке EuroMarket',body:'Здесь покупатели находят товары и услуги, а продавцы публикуют объявления.',mode:'published'})).status,303);
            await require('./site-commercial-browser')({origin,admin});
        }
        console.log('Commercial pages, guest support, moderation, ad measurements, CSV/XLSX and CMS passed.');
    } finally {
        if (server) {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        if (originalLocales) await db.execute('UPDATE market_locale_settings SET public_languages=?,public_default=? WHERE id=1',
            [typeof originalLocales.public_languages==='string'?originalLocales.public_languages:JSON.stringify(originalLocales.public_languages),originalLocales.public_default]);
        await db.end();
    }
}
main().catch(error=>{ console.error(error.stack); process.exitCode=1; });

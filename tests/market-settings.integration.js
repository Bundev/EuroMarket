const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const session = require('express-session');
const verify = require('./test-environment');

async function run() {
    await verify();
    const db = require('../config/db');
    const users = [], countries = [], listings = [];
    let server, deal, conversation;
    const [originalSettings] = await db.query('SELECT * FROM market_locale_settings WHERE id=1').catch(error=>{
        if (error.code==='ER_NO_SUCH_TABLE') return [[]];
        throw error;
    });
    const [originalCountries] = await db.query('SELECT id,is_active FROM countries');
    try {
        assert.equal((await db.query('SELECT DATABASE() AS name'))[0][0].name,'euromarket_test');
        const ids = {};
        for(const [code,currency,language] of [['DE','EUR','de'],['PL','PLN','pl'],['UA','UAH','uk'],['FR','EUR','fr']]){
            let [[row]] = await db.execute('SELECT id FROM countries WHERE code=?',[code]);
            if(!row){
                const [added] = await db.execute('INSERT INTO countries(code,name,currency,language) VALUES (?,?,?,?)',[code,code,currency,language]);
                row={id:added.insertId};
                countries.push(row.id);
            }
            ids[code]=row.id;
        }
        if(originalSettings.length) await db.query('DELETE FROM market_locale_settings WHERE id=1');
        await require('./apply-migrations')(db,['034_market_settings.sql']);
        const market = require('../services/marketSettings');
        assert.deepEqual((await market.read()).public,['uk','pl','de']);
        assert.deepEqual((await market.read()).admin,['uk','pl','de','ru']);
        const [active] = await db.query('SELECT code FROM countries WHERE is_active=1 ORDER BY code');
        assert.deepEqual(active.map(row=>row.code),['DE','PL','UA']);
        for(const role of ['admin','user','user']){
            const [user] = await db.execute('INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,?)',
                ['Market Fixture','market-'+randomUUID()+'@example.invalid','fixture',role]);
            users.push(user.insertId);
        }
        const [administrator,seller,buyer] = users;
        const [[category]] = await db.query("SELECT id FROM categories WHERE slug='smartphones'");
        const title='Inactive country fixture '+randomUUID();
        const [listing] = await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status) VALUES (?,?,?,?,'Fixture',100,'EUR','active')",
            [seller,category.id,ids.FR,title]);
        listings.push(listing.insertId);
        [deal] = await db.execute("INSERT INTO deals(listing_id,buyer_id,seller_id,price,currency,status) VALUES (?,?,?,100,'EUR','requested')",[listing.insertId,buyer,seller]);
        [conversation] = await db.execute('INSERT INTO conversations(listing_id,buyer_id,seller_id,listing_title) VALUES (?,?,?,?)',[listing.insertId,buyer,seller,title]);
        const sessions=session({secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false});
        const app=express();
        app.get('/fixture-market/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            if(!users.includes(id)) return res.sendStatus(404);
            req.session.user={id};res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'off',publicOrigin:'https://example.invalid'},trustedProxies:false,sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        async function login(id){
            const reply=await fetch(origin+'/fixture-market/'+id);
            const cookie=reply.headers.get('set-cookie').split(';')[0];
            const html=await (await fetch(origin+'/',{headers:{cookie}})).text();
            return {cookie,csrf:html.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)[1]};
        }
        const admin=await login(administrator), owner=await login(seller), customer=await login(buyer);
        function request(path,actor={},body,token=actor.csrf){
            return fetch(origin+path,{method:body?'POST':'GET',redirect:'manual',
                headers:{cookie:actor.cookie||'',...(body&&token?{'X-CSRF-Token':token}:{})},body:body&&new URLSearchParams(body)});
        }
        const panel='/admin/market-settings';
        assert.equal((await request(panel,customer)).status,403);
        assert.equal((await request(panel+'/countries/'+ids.FR,admin,{active:'1'},'bad')).status,403);
        assert.equal((await request(panel,admin)).headers.get('content-language'),'ru');
        assert.equal((await request('/',admin)).headers.get('content-language'),'uk');
        assert.equal((await request('/en/search?search=test')).headers.get('location'),'/uk/search?search=test');
        assert.equal((await request('/locale',admin,{language:'ru',return_to:'/'})).status,400);
        assert.equal((await request('/locale',admin,{language:'de',return_to:panel})).status,303);
        assert.equal((await request(panel,admin)).headers.get('content-language'),'de');
        assert.equal((await request('/',admin)).headers.get('content-language'),'uk');
        assert.equal((await request('/listings/'+listing.insertId)).status,404);
        assert.equal((await request('/listings/'+listing.insertId,owner)).status,200);
        assert.equal((await request('/listings/'+listing.insertId+'/edit',owner)).status,200);
        const listingFields = { title,description:'Fixture',category_id:category.id,country_id:ids.FR,price:'100' };
        assert.equal((await request('/listings',owner,listingFields)).status,400);
        assert.equal((await request('/listings/'+listing.insertId+'/edit',owner,listingFields)).status,302);
        assert.equal((await request('/deals/'+deal.insertId,customer)).status,200);
        assert.equal((await request('/messages/'+conversation.insertId,customer)).status,200);
        assert.doesNotMatch(await (await request('/sitemap.xml')).text(),new RegExp('/listing/'+listing.insertId+'/'));
        assert.ok(!(await (await request('/search?search='+encodeURIComponent(title)+'&country_id=')).text()).includes('href="/uk/listing/'+listing.insertId+'/'));
        await assert.rejects(()=>require('../models/listing.model').createListing({countryId:ids.FR}),{status:400});
        assert.equal((await request('/?country=FR')).headers.get('content-language'),'uk');
        assert.equal((await request(panel+'/countries/'+ids.FR,admin,{active:'1'})).status,303);
        assert.equal((await request('/listings/'+listing.insertId)).status,301);
        // An active country restores public access, but an untranslated listing remains out of localized sitemaps.
        assert.doesNotMatch(await (await request('/sitemap.xml')).text(),new RegExp('/listing/'+listing.insertId+'/'));
        assert.equal((await request(panel+'/countries/'+ids.FR,admin,{active:'0'})).status,303);
        assert.equal((await request('/listings/'+listing.insertId)).status,404);
        assert.equal((await db.execute('SELECT status FROM listings WHERE id=?',[listing.insertId]))[0][0].status,'active');
        for(const code of ['DE','PL']) assert.equal((await request(panel+'/countries/'+ids[code],admin,{active:'0'})).status,303);
        assert.equal((await request(panel+'/countries/'+ids.UA,admin,{active:'0'})).status,400);
        const languages=panel+'/languages';
        assert.equal((await request(languages,admin,{public_languages:'pl',public_default:'uk',admin_languages:'ru',admin_default:'ru'})).status,400);
        assert.equal((await request(languages,admin,{public_languages:'pl',public_default:'pl',admin_languages:'ru',admin_default:'ru'})).status,303);
        assert.equal((await request('/uk/')).headers.get('location'),'/pl/');
        assert.equal((await request('/',admin)).headers.get('content-language'),'pl');
        assert.equal((await request(panel,admin)).headers.get('content-language'),'ru');
        assert.equal((await request(languages,admin,{public_languages:'en',public_default:'en',admin_languages:'ru',admin_default:'ru'})).status,303);
        assert.equal((await request('/en/')).headers.get('content-language'),'en');
        assert.equal((await request(panel,admin)).headers.get('content-language'),'ru');
        const [[log]] = await db.execute("SELECT COUNT(*) AS total FROM admin_logs WHERE admin_id=? AND action IN ('market_country','market_languages')",[administrator]);
        assert.equal(log.total,6);
        console.log('Market settings: migration, scope, CSRF, defaults, public visibility, history and audit passed.');
    } finally {
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        if(conversation) await db.execute('DELETE FROM conversations WHERE id=?',[conversation.insertId]);
        if(deal) await db.execute('DELETE FROM deals WHERE id=?',[deal.insertId]);
        for(const id of listings) await db.execute('DELETE FROM listings WHERE id=?',[id]);
        for(const id of users){
            await db.execute('DELETE FROM admin_logs WHERE admin_id=?',[id]);
            await db.execute('DELETE FROM users WHERE id=?',[id]);
        }
        for(const id of countries) await db.execute('DELETE FROM countries WHERE id=?',[id]);
        for(const row of originalCountries) await db.execute('UPDATE countries SET is_active=? WHERE id=?',[row.is_active,row.id]);
        if(originalSettings.length){
            const row=originalSettings[0];
            await db.execute('UPDATE market_locale_settings SET public_languages=?,admin_languages=?,public_default=?,admin_default=? WHERE id=1',
                [row.public_languages,row.admin_languages,row.public_default,row.admin_default]);
        } else await db.query('DELETE FROM market_locale_settings WHERE id=1');
        await db.end();
    }
}

run().catch(error=>{console.error(error.stack||error.code);process.exitCode=1;});

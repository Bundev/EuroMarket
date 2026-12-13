const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const express=require('express');
const session=require('express-session');
const {spawn}=require('node:child_process');
const {existsSync,mkdirSync}=require('node:fs');
const {join}=require('node:path');
const verify=require('./test-environment');

async function run(){
    await verify();
    const db=require('../config/db');
    const [[schema]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(schema.name,'euromarket_test');
    await require('./apply-migrations')(db,['054_listing_translation_queue.sql']);
    const queue=require('../services/listingTranslationQueue');
    const model=require('../models/translations.model');
    const mock=require('../services/translationProviders').find('mock');
    const translate=mock.translate;
    const users=[],listings=[];
    let server;
    const screenTargets=new Map();
    try{
        const [[country]]=await db.query("SELECT id,currency FROM countries WHERE code='UA' AND is_active=1");
        const [[category]]=await db.query('SELECT id FROM categories WHERE is_active=1 ORDER BY id LIMIT 1');
        assert.ok(country && category,'test catalog required');
        for(const role of ['admin','user','user']){
            const [row]=await db.execute('INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,?)',
                ['Translation fixture','t-'+randomUUID()+'@example.invalid','fixture',role]);
            users.push(row.insertId);
        }
        const sessions=session({secret:randomBytes(36).toString('hex'),resave:false,saveUninitialized:false});
        const app=express();
        app.get('/fixture-translation/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            if(!users.includes(id))return res.sendStatus(404);
            req.session.user={id};
            const target=screenTargets.get(req.query.screen);
            return target?res.redirect(target):res.sendStatus(204);
        });
        const siteOrigin='https://translation.example.invalid';
        app.use(require('../config/app')({settings:{production:false,csp:'off',publicOrigin:siteOrigin},trustedProxies:false,sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        async function actor(id){
            const login=await fetch(origin+'/fixture-translation/'+id);
            const cookie=login.headers.get('set-cookie').split(';')[0];
            const html=await (await fetch(origin+'/',{headers:{cookie}})).text();
            return {cookie,csrf:html.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)[1]};
        }
        const [admin,seller,stranger]=await Promise.all(users.map(actor));
        function request(path,who={},body,csrf=who.csrf){
            return fetch(origin+path,{method:body?'POST':'GET',redirect:'manual',
                headers:{...(who.cookie?{cookie:who.cookie}:{}),...(body&&csrf?{'X-CSRF-Token':csrf}:{})},
                body:body&&new URLSearchParams(body)});
        }
        const original={title:'Portable monitor with cover',description:'Selling the monitor with the original box and cable. Contact private.fixture@example.invalid or +380 97 123 45 67.'};
        async function fixture(){
            const [row]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status,published_at) VALUES (?,?,?,?,?,12,?,'active',UTC_TIMESTAMP(3))",
                [users[1],category.id,country.id,original.title,original.description,country.currency]);
            listings.push(row.insertId);
            return row.insertId;
        }
        async function screenshot(name,actor){
            if(process.env.TRANSLATION_SCREENSHOTS!=='1')return;
            const browser=process.env.CHROME_BIN||'C:\\Users\\PC\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
            const directory=join(__dirname,'../docs/translation-screenshots');
            mkdirSync(directory,{recursive:true});
                const file=join(directory,name+'.png');
                await new Promise((resolve,reject)=>{
                    const child=spawn(browser,['--headless=new','--no-sandbox','--disable-gpu-sandbox','--no-first-run',
                        '--user-data-dir='+join(require('node:os').tmpdir(),'avizo-trans-'+randomUUID()),'--window-size=1440,1000',
                        '--screenshot='+file,origin+'/fixture-translation/'+actor+'?screen='+name],{windowsHide:true,stdio:'ignore'});
                    const timeout=setTimeout(()=>{child.kill();reject(new Error('Chrome screenshot timed out'));},30000);
                    child.on('error',error=>{clearTimeout(timeout);reject(error);});
                    child.on('exit',code=>{clearTimeout(timeout);code===0&&existsSync(file)?resolve():reject(new Error('Chrome screenshot failed: '+name));});
                });
            console.log('Translation screenshot:',file);
        }
        const previous=await fixture();
        assert.equal((await queue.policy()).enabled,0);
        const settings={action:'save',request_key:randomUUID(),enabled:'1',provider:'mock',languages:'de',chars_per_day:'2000',requests_per_day:'1',
            chars_per_month:'5000',requests_per_month:'4',budget_day_micros:'0',budget_month_micros:'0'};
        assert.equal((await request('/admin/translations/automatic',seller,settings)).status,403);
        assert.equal((await request('/admin/translations/automatic',admin,settings,'bad')).status,403);
        assert.equal((await request('/admin/translations/automatic',admin,settings)).status,303);
        const id=await fixture();
        await db.execute("INSERT INTO listing_attributes(listing_id,field_key,text_value) VALUES (?,'device_color','Red')",[id]);
        const sellerPath='/listings/'+id+'/translations';
        const listingPath=require('../services/seo').listingPath({id,title:original.title});
        assert.equal(model.detect(original.title+' '+original.description),'en');
        assert.equal(model.detect('Łóżko w dobrym stanie'),'pl');
        assert.equal(model.detect('Model ABC 1000'),null);
        assert.equal((await request(sellerPath,stranger)).status,404);
        assert.equal((await request(sellerPath,seller)).status,200);
        assert.equal((await request('/de'+listingPath)).status,200);
        assert.ok((await (await request('/de'+listingPath)).text()).includes(original.title));
        await delay(2200);
        assert.equal(await queue.discover(),1);
        assert.notEqual(previous,id);
        const read=async()=> (await db.execute('SELECT * FROM listing_translations WHERE listing_id=? AND locale=?',[id,'de']))[0][0];
        const [[older]]=await db.execute('SELECT COUNT(*) AS n FROM listing_translations WHERE listing_id=?',[previous]);
        assert.equal(Number(older.n),0);
        const before=await read();
        assert.equal(before.status,'pending');
        mock.translate=async({text})=>{
            assert.doesNotMatch(text.description,/private\.fixture|123 45 67/);
            const error=new Error('simulated transient fixture');
            throw error;
        };
        await queue.tick();
        assert.equal((await read()).error_code,'provider_unavailable');
        mock.translate=async({text})=>({...text,title:'Quarzbildschirm mit Schutzhülle',color:text.color?'Rot':''});
        await db.execute("UPDATE listing_translations SET next_attempt_at=UTC_TIMESTAMP(3),lease_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND,lease_id=? WHERE listing_id=?",[randomUUID(),id]);
        await queue.tick();
        assert.equal((await read()).error_code,'limit');
        assert.equal((await request('/admin/translations/automatic',admin,{...settings,request_key:randomUUID(),requests_per_day:'4'})).status,303);
        assert.equal(await queue.tick(),true);
        const completed=await read();
        assert.equal(completed.status,'pending');
        assert.equal(completed.title,'Quarzbildschirm mit Schutzhülle');
        assert.equal(completed.attempts,2);
        const attributeData=typeof completed.attributes_json==='string'?JSON.parse(completed.attributes_json):completed.attributes_json;
        assert.deepEqual(attributeData.device_color,{original:'Red',value:'Rot'});
        assert.equal(await model.listingText({id,...original},'de'),null);
        const form={kind:'listing',id:String(id),language:'de',source_locale:'en',status:'ready',request_key:randomUUID(),
            source_hash:model.fingerprint(original),name:completed.title,description:completed.description};
        assert.equal((await request('/admin/translations',admin,form)).status,303);
        const found=await request('/de/search?search=Quarzbildschirm');
        assert.equal(found.status,200);
        const hits=await found.text();
        assert.ok(hits.includes('Quarzbildschirm'));
        assert.equal((hits.match(new RegExp(listingPath,'g'))||[]).length>=1,true);
        const translated=await request('/de'+listingPath,seller);
        assert.equal(translated.headers.get('x-robots-tag'),'index, follow');
        const html=await translated.text();
        assert.match(html,/<title>Quarzbildschirm/);
        assert.ok(html.includes('hreflang="de"'));
        assert.ok(html.includes('Automatisch übersetzt'));
        screenTargets.set('public','/de'+listingPath);
        await screenshot('public',users[2]);
        const originals=await request('/de'+listingPath+'?original=1',seller);
        assert.equal(originals.headers.get('x-robots-tag'),'noindex, follow');
        assert.ok((await originals.text()).includes(original.title));
        assert.ok((await (await request('/sitemap.xml')).text()).includes('/de'+listingPath));
        const flags=sellerPath+'/report';
        assert.equal((await request(flags,stranger,{language:'de',reason:'meaning'},'bad')).status,403);
        assert.equal((await request(flags,stranger,{language:'de',reason:'meaning'})).status,303);
        assert.equal((await request(flags,stranger,{language:'de',reason:'details'})).status,303);
        assert.equal((await queue.dashboard()).flags[0].n,1);
        const correction={action:'save',language:'de',source_hash:model.fingerprint(original),title:'Korrigierte Anzeige',color:'Dunkelrot',description:'Ein <img src=x onerror=alert(1)> unvertrauenswürdiger Text'};
        assert.equal((await request(sellerPath,seller,correction)).status,303);
        assert.equal((await read()).provider,'manual');
        assert.equal((await read()).status,'pending');
        assert.equal(await queue.requestTranslation(id,'de',{owner:users[1]}),false);
        assert.equal(await model.listingText({id,...original},'de'),null);
        assert.ok((await (await request(sellerPath,seller)).text()).includes('&lt;img'));
        await db.execute("UPDATE listings SET title='Selling the updated monitor with cover' WHERE id=?",[id]);
        assert.equal((await request(sellerPath,seller,correction)).status,409);
        await delay(2200);
        await queue.discover();
        assert.equal((await read()).title,correction.title);
        assert.equal((await read()).provider,'manual');
        await db.execute("UPDATE listings SET description='Selling the revised monitor with original case and cable' WHERE id=?",[previous]);
        assert.equal(await queue.tick(),true);
        const readPrevious=async()=> (await db.execute('SELECT source_hash,auto_hash,title,attempts FROM listing_translations WHERE listing_id=? AND locale=?',[previous,'de']))[0][0];
        const revision=await readPrevious();
        await db.execute("UPDATE listings SET description='Selling the monitor with the replacement cover and cable' WHERE id=?",[previous]);
        assert.equal(await queue.tick(),true);
        const latest=await readPrevious();
        assert.notEqual(latest.auto_hash,revision.auto_hash);
        assert.notEqual(latest.source_hash,revision.source_hash);
        assert.equal(await queue.discover(),0);
        assert.equal((await request('/admin/translations?kind=automatic',admin)).status,200);
        assert.equal((await request('/admin/translations?kind=automatic',stranger)).status,403);
        screenTargets.set('admin','/admin/translations?kind=automatic');
        screenTargets.set('seller',sellerPath+'?language=de');
        await screenshot('admin',users[0]);
        await screenshot('seller',users[1]);
        console.log('Translation: discovery, privacy, mock failure, retry, quotas, lease recovery, approval, search, Sitemap, flags and protected manual edits passed.');
    }finally{
        mock.translate=translate;
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        await db.query('UPDATE listing_translation_policy SET enabled=0 WHERE id=1');
        for(const id of listings)await db.execute('DELETE FROM listings WHERE id=?',[id]);
        for(const id of users){
            await db.execute('DELETE FROM admin_logs WHERE admin_id=?',[id]);
            await db.execute('DELETE FROM users WHERE id=?',[id]);
        }
        await db.end();
    }
}
run().catch(error=>{console.error(error.stack||error.code);process.exitCode=1});

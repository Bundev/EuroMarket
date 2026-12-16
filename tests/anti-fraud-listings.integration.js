const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const express=require('express');
const session=require('express-session');
const sharp=require('sharp');
const rules=require('../services/antiFraudListingRules');

async function run(){
    await require('./test-environment')();
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    const migrations=require('./apply-migrations');
    await migrations(db,['035_listing_import.sql','054_listing_translation_queue.sql','059_anti_fraud.sql','060_listing_protection.sql']);
    await migrations(db,['060_listing_protection.sql']);
    const fraud=require('../services/antiFraud');
    let worker=require('../services/antiFraudListings');
    const metrics=require('../services/performanceMetrics');
    const accounts=[],ids=[],files=[];
    let country,category,createdCountry,server,importJob,importEnabled;
    const importFlag=process.env.LISTING_IMPORT_ENABLED;
    const labels=[];
    const policy=await fraud.policy();
    const verify=(name,expected,observed)=>{
        assert.equal(Boolean(observed),expected,name);
        labels.push({name,expected,observed:Boolean(observed)});
    };
    try{
        await db.query("UPDATE anti_fraud_listing_settings SET backfill_done=1,denied_domains='[\"blocked.example\"]' WHERE id=1");
        [[country]]=await db.query('SELECT id,currency FROM countries WHERE is_active=1 ORDER BY id LIMIT 1');
        if(!country){
            const [result]=await db.query("INSERT INTO countries(code,name,currency,language) VALUES ('XJ','Listing risk country','UAH','uk')");
            createdCountry=result.insertId;
            country={id:createdCountry,currency:'UAH'};
        }
        const [group]=await db.execute("INSERT INTO categories(slug,name) VALUES (?,'Listing risk category')",['listing-risk-'+randomUUID()]);
        category=group.insertId;
        for(let i=0;i<15;i++){
            const [user]=await db.execute('INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,?)',
                ['Fixture seller',randomUUID()+'@example.invalid','fixture',i?'user':'admin']);
            accounts.push(user.insertId);
        }
        const sample=Array.from({length:128*96},(_,i)=>{
            const x=i%128,y=Math.floor(i/128);
            return 128+Math.round(65*Math.sin(x/7+y/15)+48*Math.cos(y/10-x/12));
        });
        const original=await sharp(Buffer.from(sample),{raw:{width:128,height:96,channels:1}}).webp().toBuffer();
        const smaller=await sharp(original).resize(112,84).webp({quality:48}).toBuffer();
        const other=await sharp(Buffer.from(sample.map((_,i)=>128+Math.round(95*Math.sin(i%128/11)*Math.cos(Math.floor(i/128)/8)))),
            {raw:{width:128,height:96,channels:1}}).webp().toBuffer();
        const img=await rules.imageFingerprint(original),resized=await rules.imageFingerprint(smaller),different=await rules.imageFingerprint(other);
        verify('photo exact',true,img.exact.equals((await rules.imageFingerprint(original)).exact));
        verify('photo resized recompressed',true,rules.distance(img.visual,resized.visual)<=6);
        verify('photo different',false,rules.distance(img.visual,different.visual)<=6);

        async function add(seller,price,title,description,bytes){
            const [row]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status,item_condition) VALUES (?,?,?,?,?,?,?,'active','used')",
                [accounts[seller],category,country.id,title,description,price,country.currency]);
            ids.push(row.insertId);
            await db.query("INSERT INTO listing_attributes(listing_id,field_key,text_value) VALUES (?,'device_brand','FixtureBrand'),(?,'device_model','FixtureModel')",
                [row.insertId,row.insertId]);
            if(bytes){
                const root=path.join(process.env.LISTING_IMAGE_STORAGE_ROOT,'listing-images');
                await fs.mkdir(root,{recursive:true});
                const name=randomUUID()+'.webp';
                files.push(path.join(root,name));
                await fs.writeFile(files.at(-1),bytes,{flag:'wx',mode:0o600});
                await db.execute('INSERT INTO listing_images(listing_id,image_path) VALUES (?,?)',[row.insertId,'/uploads/listings/'+name]);
            }
            return row.insertId;
        }
        const description='This monitor works correctly and comes complete with its mounting stand original charger protective bag instructions and receipt. The panel has no dead pixels and the height adjustment works across its full range. Collection available on weekdays after inspection.';
        const base=await add(1,100,'Original monitor including stand',description,original);
        const early=await add(10,20,'Simple monitor for home','Sits neatly on a small desk');
        async function drain(){
            for(let i=0;i<30;i++){
                const [[row]]=await db.query('SELECT COUNT(*) AS n FROM anti_fraud_listing_queue');
                if(!Number(row.n))return;
                await fraud.tick();
            }
            const [rows]=await db.query('SELECT listing_id,attempts FROM anti_fraud_listing_queue');
            assert.fail('Queue did not drain: '+JSON.stringify(rows));
        }
        const get=async id=>{
            const [[row]]=await db.execute(
                'SELECT r.event_id,r.evidence,e.score,e.risk FROM anti_fraud_listing_reports r JOIN anti_fraud_events e ON e.id=r.event_id WHERE r.listing_id=? ORDER BY r.event_id DESC LIMIT 1',[id]);
            assert.ok(row,'Expected evaluated listing '+id);
            return {...row,evidence:typeof row.evidence==='string'?JSON.parse(row.evidence):row.evidence};
        };
        await drain();
        verify('insufficient comparable sellers',false,(await get(early)).evidence.price.outlier);
        for(let i=2;i<=9;i++)await add(i,96+i,'Monitor retail sample '+i,'Used monitor with original power adapter and display cable for a desk',i===2?original:null);
        await drain();
        const translatedText='Monitor in gutem Zustand mit Ständer und Netzteil';
        await db.execute("INSERT INTO listing_translations(listing_id,locale,title,description,status,source_hash) VALUES (?,'de','Monitor mit Zubehör',?,'ready',?)",
            [base,translatedText,rules.sha(Buffer.from(Buffer.byteLength('Original monitor including stand')+':Original monitor including stand'+description)).toString('hex')]);
        await drain();
        const good=await add(11,104,'Identical stock item photo','Available from this shop with an invoice and warranty',smaller);
        const negative=await add(12,100,'Different stock photo fixture','Different photo of an equivalent model',other);
        const copy=await add(13,10,'Original monitor including stand',description+' Please enter CVV. https://blocked.example/',original);
        const duplicates=await add(1,100,'Original monitor including stand',description,original);
        const before=await get(base);
        const batchAt=Date.now();
        const status=metrics.poolStatus;
        try{
            metrics.poolStatus=()=>[{queued:3}];
            assert.equal(await fraud.tick(),0);
            assert.equal((await get(base)).event_id,before.event_id);
        }finally{metrics.poolStatus=status;}
        delete require.cache[require.resolve('../services/antiFraudListings')];
        await drain();
        assert.ok(Date.now()-batchAt<30000);
        verify('manufacturer photo remains low',false,(await get(good)).risk!=='low');
        verify('normal price',false,(await get(good)).evidence.price.outlier);
        verify('different product photo',false,(await get(negative)).evidence.images.length);
        const risky=await get(copy);
        assert.ok(risky.evidence.duplicates.some(item=>item.listing===base&&item.kind==='copy'),JSON.stringify(risky.evidence));
        verify('cross-seller copied listing',true,risky.evidence.duplicates.some(item=>item.listing===base&&item.kind==='copy'));
        verify('outlier with sufficient data',true,risky.evidence.price.outlier);
        verify('local denylist',true,risky.evidence.links.includes('denied'));
        verify('credential request',true,risky.evidence.flags.includes('bankDetails'));
        verify('same-seller republication',true,(await get(duplicates)).evidence.duplicates.some(item=>item.listing===base&&item.kind==='republication'));
        verify('a locale never duplicates its listing',false,(await get(base)).evidence.duplicates.some(item=>item.listing===base));
        verify('copied photo recorded',true,risky.evidence.images.some(item=>item.listing===base&&item.exact));
        assert.doesNotMatch(JSON.stringify(risky.evidence),/blocked\.example|CVV|original charger/);
        for(const [locale,sample] of Object.entries({
            uk:'Введіть код підтвердження.',
            pl:'Proszę podać kod SMS.',
            de:'Bitte den Sicherheitscode eingeben.',
            ru:'Введите код подтверждения.',
            en:'Please send the SMS code.',
            fr:'Veuillez saisir le code de confirmation.',
            es:'Introduzca el código de seguridad.',
            it:'Inserisci il codice di sicurezza.'
        }))verify('credential '+locale,true,rules.textSignals(sample,{denied_domains:[],allowed_domains:[]}).flags.includes('bankDetails'));
        verify('credential warning',false,rules.textSignals('Do not provide your CVV.',{denied_domains:[],allowed_domains:[]}).flags.length);
        verify('masked IP',true,rules.urls('hxxps://192[.]0[.]2[.]1/payment',{denied_domains:[],allowed_domains:[]}).codes.includes('ip'));
        verify('Unicode lookalike',true,rules.urls('https://раураl-login.example',{denied_domains:[],allowed_domains:[]}).codes.includes('lookalike'));
        verify('allowlist',false,rules.urls('https://bit.ly/test',{denied_domains:[],allowed_domains:['bit.ly']}).codes.length);
        verify('advance request with urgency',true,rules.textSignals('Please pay upfront before shipping.',{denied_domains:[],allowed_domains:[]}).flags.includes('advance'));

        [[importEnabled]]=await db.query('SELECT enabled FROM listing_import_settings WHERE id=1');
        await db.query('UPDATE listing_import_settings SET enabled=1 WHERE id=1');
        process.env.LISTING_IMPORT_ENABLED='1';
        importJob=randomUUID();
        const importRows=Array.from({length:5},(_,index)=>({
            line:index+2,state:'ready',external:importJob+'-'+index,errors:[],
            data:{countryId:country.id,categoryId:category,title:'Ordinary imported accessory '+index,
                description:'Available from local stock in retail packaging',price:30+index,attributes:[]}
        }));
        await db.execute("INSERT INTO listing_import_jobs(id,user_id,filename,status,mode,payload) VALUES (?,?,'listing-risk.csv','queued','review',?)",
            [importJob,accounts[14],JSON.stringify({output:importRows})]);
        await require('../services/listingImport').processOne();
        const [imported]=await db.execute('SELECT listing_id FROM listing_import_refs WHERE user_id=? ORDER BY listing_id',[accounts[14]]);
        ids.push(...imported.map(row=>row.listing_id));
        assert.equal(imported.length,5);
        await drain();
        for(const row of imported)verify('legitimate import',false,(await get(row.listing_id)).risk!=='low');

        const prior=await get(copy);
        await db.execute('UPDATE listings SET price=price+1 WHERE id=?',[copy]);
        worker=require('../services/antiFraudListings');
        await worker.tick(policy,()=>false,async()=>{},{beforeCommit:async job=>{
            if(job.listing_id===copy)await db.execute('UPDATE listings SET price=price+1 WHERE id=?',[copy]);
        }});
        assert.equal((await get(copy)).event_id,prior.event_id,'Discard an analysis if an edit lands before commit');
        await drain();
        assert.notEqual((await get(copy)).event_id,prior.event_id);
        await db.execute('UPDATE listings SET expires_at=UTC_TIMESTAMP(3)+INTERVAL 10 DAY WHERE id=?',[copy]);
        const current=await get(copy);
        await drain();
        assert.equal((await get(copy)).event_id,current.event_id,'Renewing unchanged content does not score again');
        await db.execute("UPDATE listings SET status='archived' WHERE id=?",[negative]);
        await drain();
        const [[indexed]]=await db.execute('SELECT COUNT(*) AS n FROM anti_fraud_listing_signatures WHERE listing_id=?',[negative]);
        assert.equal(Number(indexed.n),0);

        const app=express(),sessions=session({secret:randomBytes(32).toString('hex'),resave:false,saveUninitialized:false});
        const detail='/admin/moderation/'+copy,root='/admin/security/anti-fraud';
        app.get('/listing-risk-fixture/:role',sessions,(req,res)=>{
            const admin=req.params.role==='admin';
            req.session.user={id:accounts[admin?0:1],role:admin?'admin':'user'};
            res.redirect(req.query.moderation?detail+'#anti-fraud-listing-check':root);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://risk.example.invalid'},
            trustedProxies:false,sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const fetchAdmin=(url,cookie,options={})=>fetch(origin+url,{...options,redirect:'manual',headers:{cookie}});
        const cookie=async role=>(await fetchAdmin('/listing-risk-fixture/'+role,'')).headers.get('set-cookie').split(';')[0];
        const adminCookie=await cookie('admin'),userCookie=await cookie('user');
        assert.equal((await fetchAdmin(detail,userCookie)).status,403);
        const page=await fetchAdmin(detail,adminCookie),html=await page.text();
        assert.equal(page.status,200,html.slice(0,240));
        assert.match(html,/\/recheck/);
        assert.doesNotMatch(html,/href=["']https:\/\/blocked\.example/);
        const csrf=html.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)?.[1];
        assert.ok(csrf);
        const post=(url,body,c=adminCookie)=>fetchAdmin(url,c,{method:'POST',body:new URLSearchParams(body)});
        assert.equal((await post(root+'/listing-settings',{_csrf:csrf,version:1,distance:6,allow:'<script>',deny:''})).status,400);
        assert.equal((await post(root+'/listings/'+copy+'/recheck',{_csrf:csrf},userCookie)).status,403);
        assert.equal((await post(root+'/listings/'+copy+'/recheck',{_csrf:'invalid'})).status,403);
        assert.equal((await post(root+'/listings/'+copy+'/recheck',{_csrf:csrf})).status,303);
        const stale=root+'/events/'+current.event_id;
        assert.equal((await post(stale,{_csrf:csrf,action:'confirmed',revision:1})).status,409);
        await drain();
        const checked=await get(copy);
        assert.equal((await post(root+'/events/'+checked.event_id,{_csrf:csrf,action:'false_positive',revision:1})).status,303);
        assert.equal((await fetchAdmin(root+'?tab=listings&signal=image&category='+category+'&period=7',adminCookie)).status,200);
        assert.equal((await fetchAdmin(root+'?tab=settings',adminCookie)).status,200);
        if(process.env.ANTI_FRAUD_LISTING_SCREENSHOTS==='1'){
            const directory=path.resolve('docs/anti-fraud-listing-screenshots');
            await fs.mkdir(directory,{recursive:true});
            await require('./capture-admin-screens')(origin+'/listing-risk-fixture/admin?moderation=1#anti-fraud-listing-check',directory,'#anti-fraud-listing-check',{focus:true});
        }
        console.log(JSON.stringify({listingProtectionFixtures:labels}));
    }finally{
        if(server)await new Promise(resolve=>server.close(resolve));
        if(ids.length){
            await db.query("DELETE FROM anti_fraud_events WHERE kind='listing_analysis' AND object_id IN (?)",[ids]);
            await db.query('DELETE FROM listing_price_history WHERE listing_id IN (?)',[ids]);
            await db.query('DELETE FROM listing_import_refs WHERE listing_id IN (?)',[ids]);
            await db.query('DELETE FROM listings WHERE id IN (?)',[ids]);
        }
        if(importJob)await db.execute('DELETE FROM listing_import_jobs WHERE id=?',[importJob]);
        if(importEnabled)await db.execute('UPDATE listing_import_settings SET enabled=? WHERE id=1',[importEnabled.enabled]);
        if(importFlag===undefined)delete process.env.LISTING_IMPORT_ENABLED;
        else process.env.LISTING_IMPORT_ENABLED=importFlag;
        if(accounts.length){
            await db.query('DELETE FROM admin_logs WHERE admin_id IN (?)',[accounts]);
            await db.query('DELETE FROM users WHERE id IN (?)',[accounts]);
        }
        if(category)await db.execute('DELETE FROM categories WHERE id=?',[category]);
        if(createdCountry)await db.execute('DELETE FROM countries WHERE id=?',[createdCountry]);
        await Promise.all(files.map(file=>fs.unlink(file)));
        await db.query("UPDATE anti_fraud_listing_settings SET backfill_done=0,denied_domains='[]' WHERE id=1");
        await db.end();
    }
}

run().catch(error=>{console.error(error);process.exitCode=1;});

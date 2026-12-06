const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const express=require('express');
const session=require('express-session');
const sharp=require('sharp');

async function run(){
    await require('./test-environment')();
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    let server;
    try{
        const migrations=require('./apply-migrations');
        const [[existing]]=await db.query("SELECT COUNT(*) AS present FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='site_commercial_requests'");
        if(!Number(existing.present))await migrations(db,['047_site_information_and_commercial.sql']);
        await migrations(db,['048_home_slider.sql']);
        await db.query("INSERT IGNORE INTO countries(code,name,currency,language,is_active) VALUES ('UA','Україна','UAH','uk',1),('DE','Deutschland','EUR','de',1)");
        const [admin]=await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES ('Slider test',?,'fixture','admin')",[randomUUID()+'@example.invalid']);
        const [user]=await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES ('Slider member',?,'fixture','user')",[randomUUID()+'@example.invalid']);
        const sessions=session({secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false});
        const app=express();
        app.get('/slider-fixture/:role',sessions,(req,res)=>{
            const id=req.params.role==='admin'?admin.insertId:req.params.role==='user'?user.insertId:null;
            if(id)req.session.user={id};
            res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const base='/admin/system/home-slider';
        const agent='Mozilla/5.0 Chrome/131.0.0.0';
        function request(url,cookie='',options={}){
            return fetch(origin+url,{redirect:'manual',...options,headers:{cookie,'User-Agent':agent,...options.headers}});
        }
        async function html(url,cookie='',status=200){
            const response=await request(url,cookie);
            const body=await response.text();
            assert.equal(response.status,status,url+' '+body.slice(0,180));
            return body;
        }
        const login=async role=>(await request('/slider-fixture/'+role)).headers.get('set-cookie').split(';')[0];
        const adminCookie=await login('admin'), userCookie=await login('user');
        const csrf=body=>body.match(/name="favorites-csrf-token" content="([a-f0-9]+)"/)?.[1];
        const adminKey=csrf(await html(base,adminCookie));
        assert.ok(adminKey);
        assert.match(await html('/uk/?country=UA'),/section class="hero"/);
        await html(base,userCookie,403);

        const fields={name:'Marketplace editorial',title:'Знаходьте більше поруч',subtitle:'Техніка, речі для дому й особливі знахідки у вашому місті.',
            alt_text:'Камера, лампа та сумка на комоді',background:'#eaf2ff',foreground:'#142d52',
            button_label:'Переглянути оголошення',button_url:'/search',position:'10',active:'1',countries:'UA',languages:'uk'};
        const demo=process.env.HOME_SLIDER_TEST_IMAGE?await fs.readFile(process.env.HOME_SLIDER_TEST_IMAGE):
            await sharp({create:{width:480,height:260,channels:3,background:'#7090ab'}}).png().toBuffer();
        async function save(values,opts={}){
            const data=new FormData();
            for(const [key,value] of Object.entries(values))data.append(key,value);
            if(opts.image)data.append('desktop_image',new Blob([opts.image],{type:'image/png'}),'desktop.png');
            if(opts.mobile)data.append('mobile_image',new Blob([opts.mobile],{type:'image/png'}),'mobile.png');
            const result=await request(base+'/slide',adminCookie,{method:'POST',body:data,headers:opts.noCsrf?{}:{'X-CSRF-Token':adminKey,Accept:'application/json'}});
            const expected=opts.status||201;
            assert.equal(result.status,expected,await result.clone().text());
            return expected===201?Number(new URL((await result.json()).redirect,origin).searchParams.get('edit')):null;
        }
        const post=(action,values)=>request(base+'/'+action,adminCookie,{method:'POST',body:new URLSearchParams({_csrf:adminKey,...values})});
        await save({...fields,button_url:'javascript:alert(1)'},{status:400});
        await save({...fields,button_url:'//outside.invalid'},{status:400});
        await save({...fields,button_url:'/.//outside.invalid'},{status:400});
        await save(fields,{image:Buffer.from('<svg onload="x">'),status:400});
        await save(fields,{noCsrf:true,status:403});
        const first=await save(fields,{image:demo,mobile:demo});
        const next=await save({...fields,name:'Seller CTA',title:'Дайте речам друге життя',subtitle:'Додайте оголошення та знайдіть покупців поруч.',
            position:'20',button_label:'Подати оголошення',button_url:'/listings/create'});
        const third=await save({...fields,name:'Future offer',title:'Scheduled later',position:'30',starts_at:'2037-03-02T14:37',button_label:'',button_url:''});
        const [[stored]]=await db.execute("SELECT DATE_FORMAT(starts_at,'%Y-%m-%d %H:%i:%s') AS starts FROM home_slider_slides WHERE id=?",[third]);
        assert.equal(stored.starts,'2037-03-02 14:37:00');

        const ordinary=await html('/uk/?country=UA');
        assert.match(ordinary,/data-auto="1" data-interval="6000"/);
        assert.match(ordinary,/Знаходьте більше поруч/);
        assert.match(ordinary,/Дайте речам друге життя/);
        assert.doesNotMatch(ordinary,/Scheduled later|data-token=/);
        assert.equal((ordinary.match(/fetchpriority="high"/g)||[]).length,1);
        assert.doesNotMatch(await html('/uk/?country=DE'),/data-home-slider/);
        assert.doesNotMatch(await html('/de/?country=UA'),/data-home-slider/);

        const once=await post('order',{previous:[first,next,third].join(','),order:[next,first,third].join(',')});
        assert.equal(once.status,303);
        const ordered=await html('/uk/?country=UA');
        assert.ok(ordered.indexOf('Дайте речам друге життя')<ordered.indexOf('Знаходьте більше поруч'));
        assert.equal((await post('order',{previous:[first,next,third].join(','),order:[first,next,third].join(',')})).status,409);
        assert.equal((await post('order',{previous:[next,first,third].join(','),order:[first,next,third].join(',')})).status,303);

        const [[version]]=await db.execute('SELECT revision,desktop_image,mobile_image FROM home_slider_slides WHERE id=?',[first]);
        const updated=await save({...fields,id:first,revision:version.revision,name:'Marketplace editorial revised'});
        assert.equal(updated,first);
        await save({...fields,id:first,revision:version.revision},{status:409});
        const [[after]]=await db.execute('SELECT revision,desktop_image,mobile_image FROM home_slider_slides WHERE id=?',[first]);
        assert.equal(after.desktop_image,version.desktop_image);
        assert.equal(after.mobile_image,version.mobile_image);
        const protectedImage='/home-slider/image/'+after.desktop_image;
        assert.equal((await request(protectedImage+'?country=UA&language=uk')).headers.get('content-type'),'image/webp');
        assert.equal((await request(protectedImage+'?country=DE&language=uk')).status,404);
        const copyResult=await post('action',{id:first,revision:after.revision,mode:'copy',name:'Draft copy'});
        assert.equal(copyResult.status,303);
        const copy=Number(new URL(copyResult.headers.get('location'),origin).searchParams.get('edit'));
        const [[draft]]=await db.execute('SELECT active,revision FROM home_slider_slides WHERE id=?',[copy]);
        assert.equal(draft.active,0);
        assert.match(await html(base+'?preview='+copy,adminCookie),/data-home-slider/);
        assert.equal((await post('action',{id:copy,revision:draft.revision,mode:'remove'})).status,400);
        assert.equal((await post('action',{id:copy,revision:draft.revision,mode:'remove',confirmation:'1'})).status,303);

        const [advertiser]=await db.execute("INSERT INTO site_commercial_requests(kind,request_key,contact_name,email,company,details,status) VALUES ('advertising',?,'Fixture','ad@example.invalid','Майстерня Ліхтар',JSON_OBJECT(),'approved')",[randomUUID()]);
        await db.query("UPDATE site_ad_placements SET enabled=1 WHERE code='home'");
        const [campaign]=await db.execute("INSERT INTO site_ad_campaigns(request_id,placement,image_id,title,destination,country,locale,starts_at,ends_at,status) "+
            "VALUES (?,'home',?,'Homepage ad','https://example.invalid/discount','UA','uk',UTC_TIMESTAMP()-INTERVAL 1 DAY,UTC_TIMESTAMP()+INTERVAL 1 DAY,'active')",
        [advertiser.insertId,after.desktop_image]);
        const ad=await save({...fields,name:'Commercial fixture',title:'Знахідки від Майстерні Ліхтар',position:'40',campaign_id:campaign.insertId,
            button_url:'',button_label:'Переглянути пропозицію'});
        const adPage=await html('/uk/?country=UA');
        assert.match(adPage,/Реклама · Майстерня Ліхтар/);
        assert.match(adPage,/href="https:\/\/example.invalid\/discount"[^>]*data-slider-click/);
        assert.doesNotMatch(adPage,/class="site-ad card/);
        await db.execute("UPDATE site_ad_campaigns SET ends_at=UTC_TIMESTAMP()-INTERVAL 1 MINUTE WHERE id=?",[campaign.insertId]);
        assert.doesNotMatch(await html('/uk/?country=UA'),/Знахідки від Майстерні Ліхтар/);
        await db.execute("UPDATE site_ad_campaigns SET ends_at=UTC_TIMESTAMP()+INTERVAL 1 DAY WHERE id=?",[campaign.insertId]);

        const withConsent=await request('/uk/?country=UA','em_analytics_consent=v2');
        const content=await withConsent.text();
        assert.equal(withConsent.status,200);
        const sessionCookie=withConsent.headers.getSetCookie().find(value=>value.startsWith('connect.sid=')).split(';')[0];
        const consent=sessionCookie+'; em_analytics_consent=v2';
        const token=content.match(/data-token="([^"]+)"[^>]*>[\s\S]*?<h1>Знаходьте більше поруч/)[1];
        const adToken=[...content.matchAll(/data-token="([^"]+)"/g)].at(-1)[1];
        const record=(event,value,cookie=consent,agentOverride=agent,csrfToken=csrf(content))=>request('/api/home-slider/measure',cookie,{
            method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken,'User-Agent':agentOverride},
            body:JSON.stringify({event,token:value})
        });
        assert.equal((await record('impression',token,consent,agent,'')).status,403);
        await record('impression',token,sessionCookie);
        await record('impression',token,consent,'example-bot');
        await record('impression',token+'bad');
        assert.equal((await db.execute('SELECT * FROM home_slider_daily WHERE slide_id=?',[first]))[0].length,0);
        await record('impression',token);
        await record('impression',token);
        await record('click',token);
        await record('impression',adToken);
        await record('click',adToken);
        const [stats]=await db.query('SELECT slide_id,impressions,clicks FROM home_slider_daily WHERE slide_id IN (?) ORDER BY slide_id',[[first,ad]]);
        assert.deepEqual(stats,[{slide_id:first,impressions:1,clicks:1},{slide_id:ad,impressions:1,clicks:1}]);
        assert.deepEqual((await db.execute('SELECT impressions,clicks FROM site_ad_daily WHERE campaign_id=?',[campaign.insertId]))[0],[{impressions:1,clicks:1}]);

        const [[nextRevision]]=await db.execute('SELECT revision FROM home_slider_slides WHERE id=?',[next]);
        const [[adRevision]]=await db.execute('SELECT revision FROM home_slider_slides WHERE id=?',[ad]);
        for(const [id,revision] of [[next,nextRevision.revision],[ad,adRevision.revision]])assert.equal((await post('action',{id,revision,mode:'toggle'})).status,303);
        assert.doesNotMatch(await html('/uk/?country=UA'),/data-slider-step|data-slider-index/);
        for(const id of [next,ad]){
            const [[row]]=await db.execute('SELECT revision FROM home_slider_slides WHERE id=?',[id]);
            assert.equal((await post('action',{id,revision:row.revision,mode:'toggle'})).status,303);
        }
        const settings={interval:'6',autoplay:'1',arrows:'1',indicators:'1'};
        assert.equal((await post('settings',settings)).status,303);
        assert.match(await html('/uk/?country=UA'),/class="hero"/);
        assert.equal((await post('settings',{...settings,enabled:'1'})).status,303);
        assert.match(await html(base,adminCookie),/CTR/);
        if(process.env.HOME_SLIDER_SCREENSHOTS)await require('./home-slider-browser')({origin,adminCookie});
        console.log('Home slider: targeting, UTC schedule, upload, settings, copy, order, preview, fallback, permission, impressions, ad counts and image access passed.');
    }finally{
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        await db.end();
    }
}
run().catch(error=>{console.error(error.stack);process.exitCode=1;});

const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { spawn } = require('node:child_process');
const { mkdirSync, existsSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const verify = require('./test-environment');

async function run() {
    await verify();
    const db = require('../config/db');
    const [[selected]] = await db.query('SELECT DATABASE() AS name');
    assert.equal(selected.name,'euromarket_test');
    const [[table]] = await db.query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='seo_global_settings'");
    if (!table.n) await require('./apply-migrations')(db,['038_seo_management.sql']);
    const users=[];
    let server;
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
        app.use(require('../config/app')({settings:{production:false,csp:'off',publicOrigin:'https://example.invalid'},
            trustedProxies:false,sessionMiddleware:sessions}));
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
        assert.equal((await request('/admin/seo/redirect',admin,{source_path:'/fixture-old',target_path:'https://evil.invalid',code:'301',is_active:'1'})).status,400);
        assert.equal((await request('/admin/seo/redirect',admin,{source_path:'/fixture-old',target_path:'/category/smartphones',code:'301',is_active:'1'})).status,303);
        assert.equal((await request('/fixture-old',admin)).headers.get('location'),'/category/smartphones');
        assert.equal((await request('/admin/seo/robots',admin,{path:'/fixture-private',is_active:'1'})).status,303);
        assert.match(await (await request('/robots.txt',admin)).text(),/Disallow: \/fixture-private/);
        assert.equal((await request('/admin/seo/audit',admin,{})).status,303);
        assert.equal((await request('/admin/seo?tab=audit',admin)).status,200);
        const [[log]]=await db.execute("SELECT COUNT(*) AS n FROM admin_logs WHERE admin_id=? AND action LIKE 'seo_%'",[users[0]]);
        assert.ok(log.n>=4);
        if(process.env.SEO_SCREENSHOTS==='1') {
            const browser='C:\\Users\\PC\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
            assert.ok(existsSync(browser),'Chrome is required for screenshots');
            const output=path.resolve(__dirname,'../docs/seo-screenshots');
            mkdirSync(output,{recursive:true});
            const profile=path.join(os.tmpdir(),'em-seo-edge-'+randomUUID());
            for(const tab of ['overview','general','pages','categories','regions','templates','sitemap','redirects','audit','overview-mobile']){
                const mobile=tab.endsWith('-mobile'),name=mobile?'overview':tab;
                const file=path.join(output,tab+'.png');
                await new Promise((resolve,reject)=>{
                    const child=spawn(browser,['--headless=new','--no-sandbox','--disable-gpu-sandbox',
                        '--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-first-run','--no-default-browser-check',
                        '--hide-scrollbars','--user-data-dir='+profile+'-'+tab,'--window-size='+(mobile?'390,844':'1440,1000'),
                        '--screenshot='+file,origin+'/fixture-seo-screen/'+users[0]+'/'+name],{windowsHide:true,stdio:'ignore'});
                    const timeout=setTimeout(()=>{child.kill();reject(new Error('Screenshot timeout: '+tab))},20000);
                    child.on('error',error=>{clearTimeout(timeout);reject(error)});
                    child.on('exit',code=>{clearTimeout(timeout);code===0&&existsSync(file)?resolve():reject(new Error('Screenshot failed: '+tab))});
                });
            }
            console.log('SEO screenshots:',output);
        }
        console.log('SEO admin: auth, CSRF, metadata, noindex, redirects, robots, audit and journal passed.');
    } finally {
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        await db.query("DELETE FROM seo_redirects WHERE source_path='/fixture-old'");
        await db.query("DELETE FROM seo_robots_rules WHERE path='/fixture-private'");
        await db.query("DELETE FROM seo_page_settings WHERE target_path='/' AND locale='uk'");
        await db.query("DELETE FROM seo_global_settings WHERE locale='uk' AND site_name='Fixture SEO'");
        await db.execute('DELETE FROM seo_change_history WHERE actor_id=?',[users[0]]);
        await db.execute('DELETE FROM seo_audit_runs WHERE actor_id=?',[users[0]]);
        for(const id of users){await db.execute('DELETE FROM admin_logs WHERE admin_id=?',[id]);await db.execute('DELETE FROM users WHERE id=?',[id]);}
        await db.end();
    }
}
run().catch(error=>{console.error(error.stack||error.code);process.exitCode=1});

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { mkdir,mkdtemp,writeFile,rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const sharp = require('sharp');

async function verifyOverviewConcurrency(telemetry) {
    const runReport = require('../services/overviewAdmission');
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    let started = 0;
    const work = () => { started++; return blocked; };
    const jobs = Array.from({length:35}, () => runReport(work));
    try {
        assert.equal(started, 3);
        assert.equal(telemetry.report('1h').queues.find(queue => queue.name === 'overview reports').size, 32);
        await assert.rejects(runReport(work), {code:'ER_AVIZO_POOL_BUSY'});
    } finally {
        release();
        await Promise.all(jobs);
    }
    assert.equal(started, 35);
    assert.equal(telemetry.report('1h').queues.find(queue => queue.name === 'overview reports').size, 0);
}

async function verifyPoolPressure(db, telemetry, request) {
    const pool = db.pool;
    const previousLimit = pool.config.queueLimit;
    const leases = [];
    let waiting;
    try {
        pool.config.queueLimit = 1;
        for (let i = 0; i < pool.config.connectionLimit; i++) leases.push(await db.getConnection());
        const initial = telemetry.poolStatus().find(row => row.name === 'application');
        waiting = db.query('SELECT 1');
        assert.equal(telemetry.underPressure(), true);
        await assert.rejects(db.query('SELECT 1'), {code:'ER_AVIZO_POOL_BUSY'});
        const saturated = telemetry.poolStatus().find(row => row.name === 'application');
        assert.equal(saturated.busy, initial.limit);
        assert.equal(saturated.queued, 1);
        assert.equal(saturated.rejected, initial.rejected + 1);
        const response = await request('/');
        assert.equal(response.status, 503);
        assert.equal(response.headers.get('retry-after'), '1');
        assert.match(response.headers.get('cache-control'), /no-store/);
    } finally {
        for (const connection of leases) connection.release();
        pool.config.queueLimit = previousLimit;
        await waiting;
    }
    assert.equal(telemetry.underPressure(), false);
    assert.equal((await request('/')).status, 200);
}

async function test() {
    await require('./test-environment')();
    const db = require('../config/db');
    let server, storage;
    const previousRoot=process.env.LISTING_IMAGE_STORAGE_ROOT;
    try {
        assert.equal((await db.query('SELECT DATABASE() AS name'))[0][0].name,'euromarket_test');
        const telemetry=require('../services/performanceMetrics');
        const initial=telemetry.report('1h');
        await db.execute('SELECT 1');
        const measured=telemetry.report('1h');
        assert.ok(measured.sqlWait.count>initial.sqlWait.count);
        assert.ok(measured.sqlRun.count>initial.sqlRun.count);
        const closed=new EventEmitter();
        telemetry.http({method:'GET'},closed,()=>{});
        assert.equal(telemetry.report('1h').httpActive,initial.httpActive+1);
        closed.emit('close');
        closed.emit('finish');
        assert.equal(telemetry.report('1h').httpActive,initial.httpActive);
        assert.equal(telemetry.report('1h').closed,initial.closed+1);
        const cache=require('../services/publicCache').createCache('fixture',{limit:2,ttl:1000});
        let calls=0;
        const read=key=>cache.get(key,()=>++calls);
        assert.deepEqual(await Promise.all([read('uk'),read('uk'),read('de')]),[1,1,2]);
        cache.invalidate();
        assert.equal(await read('uk'),3);

        const [user]=await db.execute("INSERT INTO users(name,email,password_hash) VALUES ('Private fixture',?,'fixture')",[randomUUID()+'@example.invalid']);
        const [admin]=await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES ('Performance admin',?,'fixture','admin')",[randomUUID()+'@example.invalid']);
        const [[country]]=await db.query('SELECT id,currency FROM countries WHERE is_active=1 LIMIT 1');
        const [[category]]=await db.query('SELECT id FROM categories WHERE is_active=1 LIMIT 1');
        assert.ok(country&&category);
        const [listing]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status) VALUES (?,?,?,'Protected picture','Fixture',1,?,'draft')",
            [user.insertId,category.id,country.id,country.currency]);
        const filename=randomUUID()+'.webp';
        storage=await mkdtemp(path.join(tmpdir(),'avizo-thumbnail-test-'));
        process.env.LISTING_IMAGE_STORAGE_ROOT=storage;
        const directory=path.join(storage,'listing-images');
        await mkdir(directory,{recursive:true});
        await writeFile(path.join(directory,filename),await sharp({create:{width:900,height:600,channels:3,background:'blue'}}).webp().toBuffer());
        const photo='/uploads/listings/'+filename;
        await db.execute('INSERT INTO listing_images(listing_id,image_path) VALUES (?,?)',[listing.insertId,photo]);

        const root=express();
        const sessions=session({secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false});
        root.get('/fixture/:role',sessions,(req,res)=>{req.session.user={id:req.params.role==='admin'?admin.insertId:user.insertId};res.sendStatus(204);});
        const app=require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},sessionMiddleware:sessions});
        app.locals.immutableAssets=true;
        root.use(app);
        server=await new Promise(resolve=>{const listener=root.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const get=(url,cookie='',extra={})=>fetch(origin+url,{redirect:'manual',headers:{Cookie:cookie,...extra}});
        const cookie=async role=>(await get('/fixture/'+role)).headers.get('set-cookie').split(';')[0];
        const owner=await cookie('owner'), administrator=await cookie('admin');
        assert.equal((await get('/admin/system/performance',owner)).status,403);
        const metrics=await get('/admin/system/performance?period=24h',administrator);
        assert.equal(metrics.status,200);
        assert.match(metrics.headers.get('cache-control'),/no-store/);
        assert.doesNotMatch(await metrics.text(),/Private fixture|fixture\/owner/);
        assert.equal((await get(photo+'?size=320')).status,404);
        const resized=await get(photo+'?size=320',owner);
        assert.equal(resized.status,200);
        assert.match(resized.headers.get('cache-control'),/no-store/);
        const width=async response=>(await sharp(Buffer.from(await response.arrayBuffer())).metadata()).width;
        assert.equal(await width(resized),320);
        assert.equal((await get(photo+'?size=320')).status,404);
        assert.equal(await width(await get(photo+'?size=640',owner)),640);
        assert.equal(await width(await get(photo,owner)),900);
        const url=app.locals.assetUrl('/css/main.css');
        const css=await get(url,'',{'Accept-Encoding':'gzip'});
        assert.equal(css.headers.get('content-encoding'),'gzip');
        assert.match(css.headers.get('cache-control'),/immutable/);
        const stale=await get('/css/main.css?v=invalid');
        assert.doesNotMatch(stale.headers.get('cache-control'),/immutable/);
        assert.equal((await get('/.env')).status,404);
        await verifyOverviewConcurrency(telemetry);
        await verifyPoolPressure(db, telemetry, get);
        console.log('Performance: scoped cache, private variants, retained full image, compression, versioning and admin authorization passed.');
    } finally {
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        try { await db.end(); }
        finally {
            if(previousRoot===undefined)delete process.env.LISTING_IMAGE_STORAGE_ROOT;
            else process.env.LISTING_IMAGE_STORAGE_ROOT=previousRoot;
            if(storage) await rm(storage,{recursive:true,force:true});
        }
    }
}
test().catch(error=>{console.error(error.stack);process.exitCode=1;});

const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { createGunzip } = require('node:zlib');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const mysql = require('mysql2/promise');
const verifyTestEnvironment = require('./test-environment');

async function until(read, test) {
    for(let i=0;i<150;i++){
        const value=await read();
        if(test(value))return value;
        await delay(50);
    }
    throw new Error('Backup test condition timed out');
}

function run(command,args,env=process.env,stdout='ignore') {
    const process=spawn(command,args,{env,windowsHide:true,stdio:['pipe',stdout,'ignore']});
    const done=new Promise((resolve,reject)=>{
        process.once('error',reject);
        process.once('close',code=>code===0 ? resolve() : reject(new Error('Fixture command failed: '+code)));
    });
    return {process,done};
}

async function assertZip(file, directory, kind) {
    await fs.mkdir(directory);
    await run(process.env.DB_BACKUP_BSDTAR_BIN || (process.platform==='win32'?'tar.exe':'bsdtar'),['-xf',file,'-C',directory]).done;
    const manifest=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));
    const checksums=JSON.parse(await fs.readFile(path.join(directory,'checksums.json'),'utf8'));
    assert.equal(manifest.kind,kind);
    assert.equal(manifest.fileCount,1);
    assert.equal(Number(manifest.archiveBytes),(await fs.stat(file)).size);
    const expected=['files/listing-images/backup-fixture.webp',...(kind==='full'?['database/database.sql.gz']:[])];
    assert.deepEqual(Object.keys(checksums).sort(),expected.sort());
    for(const entry of expected)assert.equal(createHash('sha256').update(await fs.readFile(path.join(directory,entry))).digest('hex'),checksums[entry]);
}

async function main() {
    await verifyTestEnvironment();
    assert.ok(process.env.DB_BACKUP_DIR && process.env.LISTING_IMAGE_STORAGE_ROOT && process.env.BACKUP_REHEARSAL_SQL_BIN);
    const restorePort=Number(process.env.BACKUP_REHEARSAL_PORT);
    assert.ok(restorePort>0 && restorePort!==Number(process.env.DB_PORT));
    const db=require('../config/db');
    const backup=require('../services/databaseBackup');
    const dir=await backup.storage();
    const imageDir=path.join(process.env.LISTING_IMAGE_STORAGE_ROOT,'listing-images');
    const restoreEnv={...process.env,MYSQL_PWD:process.env.BACKUP_REHEARSAL_PASSWORD};
    const restoreArgs=['--no-defaults','--protocol=tcp','--host=127.0.0.1','--port='+restorePort,
        '--user='+process.env.BACKUP_REHEARSAL_USER,'--database=euromarket_test','--local-infile=0','--binary-mode'];
    const restore=await mysql.createConnection({host:'127.0.0.1',port:restorePort,user:process.env.BACKUP_REHEARSAL_USER,
        password:process.env.BACKUP_REHEARSAL_PASSWORD,database:'euromarket_test'});
    let blocker, server;
    const ready=async id=>{
        const item=await until(()=>backup.load(dir,id),row=>row.status!=='running');
        await until(()=>db.query("SELECT IS_FREE_LOCK('euromarket-backup:euromarket_test') AS free"),([[row]])=>row.free===1);
        return item;
    };
    async function restoreAndCheck(file){
        const [[target]]=await restore.query('SELECT DATABASE() AS name');
        assert.equal(target.name,'euromarket_test');
        assert.equal((await restore.query("SHOW DATABASES LIKE 'euromarket'"))[0].length,0);
        const client=run(process.env.BACKUP_REHEARSAL_SQL_BIN,restoreArgs,restoreEnv);
        await Promise.all([client.done,pipeline(createReadStream(file),createGunzip(),client.process.stdin)]);
        const [[row]]=await restore.query('SELECT id FROM backup_fixture_probe');
        assert.equal(row.id,7);
        const [[image]]=await restore.query('SELECT image_path FROM listing_images WHERE image_path LIKE ?',['%backup-fixture.webp']);
        assert.equal(image.image_path,'/uploads/listings/backup-fixture.webp');
    }
    try {
        const [[source]]=await db.query('SELECT DATABASE() AS name');
        assert.equal(source.name,'euromarket_test');
        await db.query('CREATE TABLE backup_fixture_probe (id INT PRIMARY KEY) ENGINE=InnoDB');
        await db.query('INSERT INTO backup_fixture_probe (id) VALUES (7)');
        const stamp=randomUUID();
        const actor={id:(await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,'admin')",
            ['Backup fixture','backup-'+stamp+'@example.invalid','fixture']))[0].insertId,name:'Backup fixture'};
        const [country]=await db.query("INSERT INTO countries(code,name,currency,language) VALUES ('QX','Backup fixture','EUR','de')");
        const [category]=await db.query("INSERT INTO categories(slug,name) VALUES ('backup-fixture','Backup fixture')");
        const [listing]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status) VALUES (?,?,?,?,?,1,'EUR','active')",
            [actor.id,category.insertId,country.insertId,'Backup fixture','Archive restoration fixture']);
        await db.execute('INSERT INTO listing_images (listing_id,image_path) VALUES (?,?)',[listing.insertId,'/uploads/listings/backup-fixture.webp']);
        await fs.mkdir(imageDir,{recursive:true});
        await fs.writeFile(path.join(imageDir,'backup-fixture.webp'),Buffer.concat([Buffer.from('524946460000000057454250','hex'),randomBytes(4*1024*1024+4096)]),{flag:'wx'});

        const old=await backup.start(actor);
        const initial=await ready(old.id);
        assert.equal(initial.status,'ready');
        await backup.checksum(initial.id);
        await restoreAndCheck(path.join(dir,initial.file));

        const driveItems=[initial];
        for(const kind of ['files','full']){
            const item=await ready((await backup.start(actor,false,kind)).id);
            assert.equal(item.status,'ready');
            await backup.checksum(item.id);
            driveItems.push(item);
            const unpack=path.join(dir,'test-unpacked-'+kind);
            await assertZip(path.join(dir,item.file),unpack,kind);
            if(kind==='full')await restoreAndCheck(path.join(unpack,'database','database.sql.gz'));
        }

        const cloud=await require('./backup-drive-fixture').exercise({directory:dir,backup,items:driveItems,actor,restoreAndCheck});
        Object.assign(require('../services/databaseBackupDrive'),cloud);
        await cloud.preferences(actor,{automatic:true,types:['database'],reviewDays:30});
        await backup.atomicJson(path.join(dir,'schedule.json'),{...backup.defaults,enabled:true,time:'00:00'});
        const automatic=await ready((await backup.start(null,true)).id);
        assert.equal(automatic.type,'automatic');
        assert.equal((await cloud.view(dir,[automatic.id])).jobs[automatic.id].status,'queued');
        await cloud.processOne();
        assert.equal((await cloud.view(dir,[automatic.id])).jobs[automatic.id].status,'sent');
        await cloud.preferences(actor,{automatic:false,types:['database'],reviewDays:30});
        console.log('Drive OAuth, automatic scheduling, retries, restart, encrypted downloads for three archive types, checksum, deletion and restored SQL.GZ passed.');

        const savedUser=process.env.DB_USER;
        process.env.DB_USER='backup-fixture-no-grants';
        const denied=await ready((await backup.start(actor)).id);
        process.env.DB_USER=savedUser;
        assert.deepEqual(denied.detail,{stage:'dump',code:1045,exitCode:2});
        assert.ok(!JSON.stringify(denied).includes('backup-fixture-no-grants'));
        assert.equal(denied.cleaned,true);
        process.env.DB_BACKUP_ADMIN_IDS=String(actor.id);
        const [unprivileged]=await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,'admin')",
            ['Other admin','other-'+stamp+'@example.invalid','fixture']);
        const express=require('express'), session=require('express-session');
        const app=express(), sessions=session({secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false});
        app.get('/fixture/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            assert.ok([actor.id,unprivileged.insertId].includes(id));
            req.session.user={id};
            req.session.adminLocale='ru';
            res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},
            trustedProxies:['127.0.0.1/32'],sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const login=async id=>(await fetch(origin+'/fixture/'+id)).headers.get('set-cookie').split(';')[0];
        const cookie=await login(actor.id), otherCookie=await login(unprivileged.insertId);
        const page=await fetch(origin+'/admin/backups',{headers:{cookie}});
        assert.equal(page.status,200);
        const html=await page.text();
        assert.ok(html.includes(require('../services/i18n').translate('ru','backupFailureDetails')),'Localized diagnostic summary');
        assert.match(html,/<code>1045<\/code>/);
        assert.doesNotMatch(html,/backup-fixture-no-grants|mock-only-refresh-token/);
        assert.match(html,/admin@example\.invalid/);
        assert.match(html,/drive\.google\.com\/open/);
        const csrf=html.match(/name="_csrf" value="([^"]+)"/)?.[1];
        const otherPage=await fetch(origin+'/admin/backups',{headers:{cookie:otherCookie}});
        assert.equal(otherPage.status,403);
        const otherCsrf=(await otherPage.text()).match(/name="favorites-csrf-token" content="([^"]+)"/)?.[1];
        assert.ok(csrf&&otherCsrf);
        const cloudAction='/admin/backups/drive/'+initial.id+'/remove';
        for(const [sessionCookie,token,status] of [[cookie,'',403],[otherCookie,otherCsrf,403],[cookie,csrf,403]]){
            const rejected=await fetch(origin+cloudAction,{method:'POST',redirect:'manual',headers:{cookie:sessionCookie,origin},body:new URLSearchParams({_csrf:token,password:'wrong-password'})});
            assert.equal(rejected.status,status);
        }
        if(process.env.DRIVE_BACKUP_SCREENSHOTS)await require('./backup-drive-browser')({origin,cookie});
        const retryPath='/admin/backups/'+denied.id+'/retry';
        const post=(sessionCookie,token)=>fetch(origin+retryPath,{method:'POST',redirect:'manual',
            headers:{cookie:sessionCookie,origin,Accept:'application/json'},body:new URLSearchParams({_csrf:token,kind:'full'})});
        assert.equal((await post(cookie,'')).status,403);
        assert.equal((await post(otherCookie,otherCsrf)).status,403);
        const response=await post(cookie,csrf);
        assert.equal(response.status,202);
        const retry=await ready((await response.json()).id);
        assert.equal(retry.kind,'database');
        assert.equal(retry.status,'ready');
        assert.equal(retry.retryOf,denied.id);
        await assert.rejects(backup.start(actor,false,'database',retry.id),{status:409});

        const orphanId=randomUUID();
        const orphan={...old,id:orphanId,file:old.file.replace(old.id.slice(0,8),orphanId.slice(0,8)),status:'running'};
        await backup.atomicJson(path.join(dir,orphanId+'.json'),orphan);
        await fs.writeFile(path.join(dir,orphanId+'.part'),'partial',{flag:'wx'});
        await fs.mkdir(path.join(dir,'.bundle-'+orphanId));
        await fs.writeFile(path.join(dir,'.bundle-'+orphanId,'intermediate'),'partial',{flag:'wx'});
        await fs.writeFile(path.join(dir,'unrelated.part'),'keep',{flag:'wx'});
        const reconciled=(await backup.reconcile(dir,[orphan])).find(row=>row.id===orphanId);
        assert.deepEqual(reconciled.detail,{stage:'orphaned'});
        assert.equal(reconciled.cleaned,true);
        await assert.rejects(fs.lstat(path.join(dir,orphanId+'.part')),{code:'ENOENT'});
        await assert.rejects(fs.lstat(path.join(dir,'.bundle-'+orphanId)),{code:'ENOENT'});
        assert.equal(await fs.readFile(path.join(dir,'unrelated.part'),'utf8'),'keep');
        await backup.checksum(initial.id);

        blocker=await db.getConnection();
        await blocker.query('LOCK TABLES backup_fixture_probe WRITE');
        const originalTimeout=AbortSignal.timeout;
        try {
            AbortSignal.timeout=ms=>originalTimeout(ms===30*60*1000 ? 500 : ms);
            const timedOut=await ready((await backup.start(actor)).id);
            assert.deepEqual(timedOut.detail,{stage:'timeout'});
            assert.equal(timedOut.cleaned,true);
        } finally { AbortSignal.timeout=originalTimeout; }
        const cancelling=await backup.start(actor);
        const part=path.join(dir,cancelling.id+'.part');
        await until(()=>fs.lstat(part).catch(()=>null),Boolean);
        assert.equal((await backup.reconcile(dir,[cancelling]))[0].status,'running');
        await backup.shutdown();
        const interrupted=await ready(cancelling.id);
        assert.deepEqual(interrupted.detail,{stage:'shutdown'});
        assert.equal(interrupted.error,'backupInterrupted');
        assert.equal(interrupted.cleaned,true);
        await assert.rejects(fs.lstat(part),{code:'ENOENT'});
        await assert.rejects(backup.start(actor),{status:503});
        console.log('Backup checks passed: SQL.GZ restore, files ZIP, full ZIP restore, checksums, safe 1045, retry, permissions, CSRF, orphan cleanup, timeout and shutdown.');
    } finally {
        if(blocker){await blocker.query('UNLOCK TABLES');blocker.release();}
        await backup.shutdown();
        await Promise.all([db.end(),restore.end(),server&&new Promise(resolve=>server.close(resolve))]);
    }
}

main().catch(error=>{console.error(error);process.exitCode=1;});

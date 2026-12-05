const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { setTimeout:delay }=require('node:timers/promises');
const express = require('express');
const session = require('express-session');
const verify = require('./test-environment');

async function run() {
    await verify();
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    const [[{recorded}]]=await db.query('SELECT COUNT(*) AS recorded FROM schema_migrations');
    assert.equal(recorded,0,'The migration suite requires an isolated database with an empty ledger');
    const [[{lastAuditId}]]=await db.query('SELECT COALESCE(MAX(id),0) AS lastAuditId FROM admin_logs');
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'euromarket-migration-files-'));
    const backupDir=path.join(dir,'backups');
    process.env.DB_MIGRATION_USER=process.env.DB_USER;
    process.env.DB_MIGRATION_PASSWORD=process.env.DB_PASSWORD;
    const verifyWindowsAcl=require('../config/windowsBackups');
    process.env.DB_BACKUP_DIR=backupDir;
    await fs.mkdir(backupDir,{mode:0o700});
    if(process.platform==='win32'){
        const [,sid]=execFileSync('whoami.exe',['/user','/fo','csv','/nh'],{encoding:'utf8'}).trim().split(',');
        execFileSync('icacls.exe',[backupDir,'/inheritance:r','/grant:r',sid.replaceAll('"','').replace(/^/,'*')+':(OI)(CI)F'],{windowsHide:true});
    }
    assert.ok(verifyWindowsAcl({cli:true}),'The integration suite requires mariadb-dump and private backup storage');
    const backups=require('../services/databaseBackup');
    const migrations=require('../services/databaseMigrations');
    const files=require('../services/migrationFiles');
    const {split,checksum}=require('../services/migrationSql');
    const created=path.join(dir,'templates');
    const first='042_migration_fixture.sql', broken='043_migration_fixture_failure.sql', later='044_migration_fixture_later.sql';
    const good="SELECT SLEEP(3);\nCREATE TABLE migration_fixture (id INT PRIMARY KEY) ENGINE=InnoDB;\nINSERT INTO migration_fixture VALUES (1);\n";
    const adminIds=process.env.DB_BACKUP_ADMIN_IDS;
    const dump=process.env.MARIADB_DUMP_BIN;
    const previousNodeOptions=process.env.NODE_OPTIONS;
    const password='Fixture-'+randomUUID();
    const users=[];
    let server;
    const actualApply=migrations.apply, actualInspect=migrations.inspect;
    const inspect=()=>actualInspect(db,dir);
    const runFiles=(options={})=>actualApply({confirm:target.name,dir,...options});
    const has=async name=>(await db.query('SHOW TABLES LIKE ?',[name]))[0].length>0;
    try {
        const legacy=(await files.read()).filter(file=>file.version<=41);
        assert.ok(legacy.every(file=>file.statements?.length));
        assert.equal(checksum('\uFEFFSELECT 1;\r\n'),checksum('SELECT 1;\n'));
        assert.deepEqual(split("-- header\nSELECT 'a; b', `field;`, 'x\\\'y'; # trailing\nSELECT 2;"),["SELECT 'a; b', `field;`, 'x\\\'y'",'SELECT 2']);
        assert.equal(split('DELIMITER $$\nCREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW BEGIN SET NEW.n=1; END$$\nDELIMITER ;\nSELECT 2;').length,2);
        assert.throws(()=>split('USE euromarket;'));
        assert.throws(()=>split('SELECT 1'));
        assert.throws(()=>split('/*! SELECT 1 */;'));
        await fs.mkdir(created);
        assert.equal(await files.create('test_template',created),'001_test_template.sql');
        assert.equal(await files.create('second_template',created),'002_second_template.sql');
        await assert.rejects(files.create('../untargeted',created));
        assert.equal((await files.read(created))[0].statements.length,0);
        for(const file of legacy)await fs.copyFile(path.join(files.directory,file.filename),path.join(dir,file.filename));
        await fs.writeFile(path.join(dir,first),good);
        let state=await inspect();
        assert.equal(state.initialized,false);
        assert.equal(state.items.at(-1).status,'pending');
        await assert.rejects(runFiles(),{key:'migrationBaselineRequired'});
        await assert.rejects(migrations.baseline({confirm:target.name,through:'040',dir}),{key:'migrationBaselineEvidence'});
        await fs.writeFile(path.join(dir,'042_duplicate.sql'),'SELECT 1;');
        await assert.rejects(inspect(),{key:'migrationFilesInvalid'});
        await fs.unlink(path.join(dir,'042_duplicate.sql'));

        const baseline=await migrations.baseline({confirm:target.name,through:'041',dir});
        assert.equal(baseline.adopted.length,legacy.length);
        await assert.rejects(migrations.baseline({confirm:target.name,through:'041',dir}),{key:'migrationAlreadyInitialized'});
        state=await inspect();
        assert.ok(state.items.slice(0,-1).every(item=>item.status==='baseline' && item.saved.applied_at===null));
        assert.equal(state.items.at(-1).status,'pending');
        const checked=await backups.checksum(baseline.backup.id);
        assert.equal(checked.sha256,baseline.backup.sha256);
        const before=gunzipSync(await fs.readFile(path.join(await backups.storage(),checked.file))).toString('utf8');
        assert.match(before,/Dump completed on/);
        assert.doesNotMatch(before,/CREATE TABLE `migration_fixture`/);
        await assert.rejects(runFiles({confirm:'euromarket'}),{key:'migrationConfirmation'});
        await assert.rejects(runFiles({plan:'0'.repeat(64)}),{key:'migrationPlanChanged'});
        const other=await backups.lock();
        try {await assert.rejects(runFiles(),{key:'migrationBusy'});}
        finally {await backups.unlock(other);}
        process.env.MARIADB_DUMP_BIN=path.join(dir,'missing-dump-program');
        await assert.rejects(runFiles({plan:state.plan}),{key:'migrationBackupFailed'});
        if(dump)process.env.MARIADB_DUMP_BIN=dump;else delete process.env.MARIADB_DUMP_BIN;
        assert.equal(await has('migration_fixture'),false);
        assert.equal((await inspect()).items.at(-1).saved,undefined);

        const bcrypt=require('bcrypt');
        const hash=await bcrypt.hash(password,10);
        for(const role of ['admin','admin','user']){
            const [row]=await db.execute('INSERT INTO users(name,email,password_hash,role) VALUES (?,?,?,?)',
                ['Migration test',randomUUID()+'@example.invalid',hash,role]);
            users.push(row.insertId);
        }
        process.env.DB_BACKUP_ADMIN_IDS=String(users[0]);
        migrations.inspect=(connection=db)=>actualInspect(connection,dir);
        migrations.apply=options=>actualApply({...options,dir});
        const jobs=require('../services/databaseMigrationJobs');
        const hook=path.join(dir,'worker-fixture.js');
        const modulePath=require.resolve('../services/migrationFiles');
        await fs.writeFile(hook,'if(process.env.NODE_ENV!=="test"||process.env.DB_NAME!=="euromarket_test")throw new Error("Wrong fixture target");'+
            'require('+JSON.stringify(modulePath)+').directory='+JSON.stringify(dir)+';', {flag:'wx'});
        process.env.NODE_OPTIONS=[previousNodeOptions,'--require "'+hook.replaceAll('\\','/')+'"'].filter(Boolean).join(' ');
        const app=express(),sessions=session({secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false});
        app.get('/fixture/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            assert.ok(users.includes(id));
            req.session.user={id};
            req.session.adminLocale='ru';
            res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},
            trustedProxies:['127.0.0.1/32'],sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const port=server.address().port;
        const origin='http://127.0.0.1:'+port;
        const page='/admin/system/migrations';
        const cookies=await Promise.all(users.map(async id=>(await fetch(origin+'/fixture/'+id)).headers.get('set-cookie').split(';')[0]));
        const get=cookie=>fetch(origin+page,{headers:{cookie},redirect:'manual'});
        const token=html=>html.match(/name="_csrf" value="([^"]+)"/)?.[1];
        const post=(cookie,fields)=>fetch(origin+page,{method:'POST',redirect:'manual',headers:{cookie,origin,Accept:'application/json'},body:new URLSearchParams(fields)});
        const view=await get(cookies[0]);
        assert.equal(view.status,200);
        const html=await view.text();
        assert.match(html,/Миграции базы данных/);
        assert.match(html,/042_migration_fixture.sql/);
        assert.match(html,/aria-current="page"/);
        assert.equal((html.match(/<select[^>]*name="database"/g)||[]).length,1);
        assert.match(html,/<form[^>]*data-migration-apply[^>]*>[\s\S]*?<select[^>]*name="database"/);
        assert.match(html,/<p class="small text-secondary mb-3">[^<]+<code>euromarket_test<\/code><\/p>/);
        assert.ok(html.includes('<strong>'+legacy.length+'</strong>'));
        assert.doesNotMatch(html,/data-migration-target/);
        assert.equal(await has('migration_fixture'),false);
        assert.match(html,/<option value="euromarket_test" selected>/);
        assert.doesNotMatch(html,/<option value="(?:euromarket|mysql|sys|information_schema|performance_schema)"/);
        assert.doesNotMatch(html,/name="confirmation"/);
        assert.equal((await fetch(origin+page+'?database=mysql',{headers:{cookie:cookies[0]}})).status,400);
        assert.equal((await fetch(origin+page+'?database=euromarket',{headers:{cookie:cookies[0]}})).status,400);
        const noSelection=await fetch(origin+page+'?database=',{headers:{cookie:cookies[0]}});
        assert.equal(noSelection.status,200);
        const unselectedHtml=await noSelection.text();
        assert.doesNotMatch(unselectedHtml,/name="plan"/);
        assert.match(unselectedHtml,/042_migration_fixture.sql/);
        assert.match(unselectedHtml,/id="migration-history"/);
        assert.ok(unselectedHtml.includes('<strong>'+legacy.length+'</strong>'));

        const alternate='alternate_fixture';
        const alternatePlan='e'.repeat(64);
        const priorTargets=migrations.availableTargets, priorWithTarget=migrations.withTarget;
        const priorInspect=migrations.inspect, priorLatest=jobs.latest;
        const alternateConnection={};
        try {
            migrations.availableTargets=async()=>[target.name,alternate];
            migrations.withTarget=(name,work,options)=>name===alternate ? work(alternateConnection) : priorWithTarget(name,work,options);
            migrations.inspect=async(connection,...options)=>connection===alternateConnection ?
                {...await inspect(),database:alternate,plan:alternatePlan,items:[]} : priorInspect(connection,...options);
            jobs.latest=(name,jobId)=>name===alternate ? null : priorLatest(name,jobId);
            const alternateView=await fetch(origin+page+'?database='+alternate,{headers:{cookie:cookies[0]}});
            assert.equal(alternateView.status,200);
            const alternateHtml=await alternateView.text();
            assert.match(alternateHtml,/<option value="alternate_fixture" selected>/);
            assert.ok(alternateHtml.includes('name="plan" value="'+alternatePlan+'"'));
            assert.match(alternateHtml,/042_migration_fixture.sql/);
            assert.match(alternateHtml,/<p class="small text-secondary mb-3">[^<]+<code>euromarket_test<\/code><\/p>/);
        } finally {
            migrations.availableTargets=priorTargets;
            migrations.withTarget=priorWithTarget;
            migrations.inspect=priorInspect;
            jobs.latest=priorLatest;
        }
        const form={_csrf:token(html),password,database:target.name,plan:state.plan,acknowledge:'1'};
        assert.ok(form._csrf);
        assert.equal((await post(cookies[0],{...form,database:'euromarket'})).status,400);
        const denied=await get(cookies[1]);
        assert.equal(denied.status,200);
        const deniedHtml=await denied.text();
        assert.doesNotMatch(deniedHtml,/name="acknowledge"|name="database"/);
        assert.match(deniedHtml,/042_migration_fixture.sql/);
        assert.equal((await post(cookies[1],{...form,_csrf:token(deniedHtml)})).status,403);
        assert.equal((await get(cookies[2])).status,403);
        assert.equal((await post(cookies[0],{...form,_csrf:''})).status,403);
        assert.equal((await post(cookies[0],{...form,password:'wrong-password'})).status,403);
        assert.equal((await post(cookies[0],{...form,plan:'f'.repeat(64)})).status,409);
        const began=performance.now();
        const success=await post(cookies[0],form);
        assert.equal(success.status,202,await success.clone().text());
        const {id}=await success.json();
        assert.ok(performance.now()-began<2500,'The request must not wait for the slow SQL');
        assert.equal(await has('migration_fixture'),false);
        function progress(jobId,cookie=cookies[0]){
            return fetch(origin+page+'/progress?'+new URLSearchParams({database:target.name,id:jobId}),{headers:{cookie}});
        }
        async function waitJob(jobId,predicate){
            for(let attempt=0;attempt<150;attempt++){
                const response=await progress(jobId);
                assert.equal(response.status,200);
                const {job}=await response.json();
                if(job&&predicate(job))return job;
                await delay(100);
            }
            throw new Error('Worker progress timed out');
        }
        assert.equal((await progress(id,cookies[1])).status,403);
        const running=await waitJob(id,job=>job.active&&job.progress>=45);
        assert.equal(running.database,'euromarket_test');
        assert.ok(running.backupId);
        await assert.rejects(jobs.start({database:target.name,plan:form.plan,actor:{id:users[0],name:'Migration test'}}),{key:'migrationBusy'});
        server.closeAllConnections();
        await new Promise(resolve=>server.close(resolve));
        await assert.rejects(progress(id));
        server=await new Promise(resolve=>{const listener=app.listen(port,'127.0.0.1',()=>resolve(listener));});
        const afterRestart=await get(cookies[0]);
        assert.equal(afterRestart.status,200);
        assert.ok((await afterRestart.text()).includes('data-job="'+id+'"'));
        const finished=await waitJob(id,job=>!job.active);
        assert.equal(finished.status,'done');
        assert.equal(finished.progress,100);
        assert.ok(finished.entries.length>=6);
        assert.ok((await (await get(cookies[0])).text()).includes('100'));
        const [entries]=await db.query('SELECT * FROM migration_fixture');
        assert.deepEqual(entries,[{id:1}]);
        assert.equal((await inspect()).items.at(-1).status,'applied');
        assert.deepEqual((await runFiles()).applied,[]);

        await fs.appendFile(path.join(dir,first),'-- modified after application\n');
        assert.equal((await inspect()).items.at(-1).status,'changed');
        await assert.rejects(runFiles(),{key:'migrationBlocked'});
        await fs.writeFile(path.join(dir,first),good);
        await fs.writeFile(path.join(dir,broken),'CREATE TABLE migration_fixture_partial (id INT) ENGINE=InnoDB;\nSELECT * FROM migration_fixture_missing;\n');
        await fs.writeFile(path.join(dir,later),'CREATE TABLE migration_fixture_later (id INT) ENGINE=InnoDB;\n');
        const failureResponse=await post(cookies[0],{...form,plan:(await inspect()).plan});
        assert.equal(failureResponse.status,202,await failureResponse.clone().text());
        const failedId=(await failureResponse.json()).id;
        const failed=await waitJob(failedId,job=>!job.active);
        assert.equal(failed.status,'failed');
        assert.deepEqual(failed.entries.at(-1).code,'ER_NO_SUCH_TABLE');
        assert.equal(failed.entries.at(-1).statement,2);
        assert.equal(await has('migration_fixture_partial'),true);
        assert.equal(await has('migration_fixture_later'),false);
        state=await inspect();
        assert.equal(state.items.slice(-2)[0].status,'failed');
        assert.equal(state.items.at(-1).status,'pending');
        assert.equal(state.items.slice(-2)[0].saved.error_statement,2);
        assert.ok((await migrations.history()).some(row=>row.action==='migration_failed' && row.details.file===broken));
        await db.query("UPDATE schema_migrations SET status='running' WHERE filename=?",[broken]);
        assert.equal((await inspect()).items.slice(-2)[0].status,'interrupted');
        const journal=path.join(backupDir,'migration-job-'+failedId+'.json');
        const lostWorker=JSON.parse(await fs.readFile(journal,'utf8'));
        await backups.atomicJson(journal,{...lostWorker,status:'running'});
        const interrupted=await waitJob(failedId,job=>!job.active);
        assert.equal(interrupted.status,'interrupted');
        assert.equal(await has('migration_fixture_later'),false);
        await assert.rejects(runFiles(),{key:'migrationBlocked'});
        console.log('OK migration parsing, baseline, verified backup, detached worker, fast HTTP response, restart, polling, protection, SQL error and interruption reconciliation');
    } finally {
        if(server)await new Promise(resolve=>server.close(resolve));
        migrations.inspect=actualInspect;
        if(previousNodeOptions)process.env.NODE_OPTIONS=previousNodeOptions;else delete process.env.NODE_OPTIONS;
        migrations.apply=actualApply;
        if(dump)process.env.MARIADB_DUMP_BIN=dump;else delete process.env.MARIADB_DUMP_BIN;
        if(adminIds)process.env.DB_BACKUP_ADMIN_IDS=adminIds;else delete process.env.DB_BACKUP_ADMIN_IDS;
        await db.query("DELETE FROM admin_logs WHERE id>? AND action LIKE 'migration!_%' ESCAPE '!'",[lastAuditId]);
        await db.query('DELETE FROM schema_migrations WHERE version<=44');
        await db.query('DROP TABLE IF EXISTS migration_fixture,migration_fixture_partial,migration_fixture_later');
        if(users.length)await db.query('DELETE FROM users WHERE id IN (?)',[users]);
        assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));
        await fs.rm(dir,{recursive:true,force:true});
        await Promise.all([migrations.close(),db.end()]);
    }
}

run().catch(error=>{console.error(error);process.exit(1);});

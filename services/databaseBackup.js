const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { createGzip, createGunzip } = require('node:zlib');
const { Writable } = require('node:stream');
const { createHash, randomUUID } = require('node:crypto');
const db = require('../config/db');
const { allowedAdminIds } = require('./databaseBackupAccess');
const bundle = require('./databaseBackupBundle');
const { childProcess, ensureRunning, errorDetail, failure, safeDetail } = require('./databaseBackupProcess');
const logError = require('./logError');

const root = path.resolve(process.env.DB_BACKUP_DIR || path.join(__dirname,'../backups/managed'));
const database = process.env.DB_NAME;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const defaults = { enabled:false, frequency:'daily', time:'03:00', zone:'UTC', days:30, maximum:30, kind:'database', maximumMiB:10240 };
const kinds=['database','files','full'];
const error = key => Object.assign(new Error(key),{key});
const active = new Set();
let stopping = false;

async function storage() {
    await fs.mkdir(root,{recursive:true,mode:0o700});
    const actual = await fs.realpath(root);
    const publicDir = await fs.realpath(path.join(__dirname,'../public'));
    const relative = path.relative(publicDir,actual);
    if (!relative || (relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative))) throw error('backupStorage');
    if(process.platform!=='win32' && ((await fs.stat(actual)).mode & 0o077)) throw error('backupStorage');
    if(process.platform==='win32' && process.env.DB_BACKUP_WINDOWS_ACL_VERIFIED!=='1') throw error('backupStorage');
    return actual;
}

async function atomicJson(file, data) {
    const temporary = file+'.'+randomUUID()+'.tmp';
    try {
        await fs.writeFile(temporary,JSON.stringify(data),{flag:'wx',mode:0o600});
        await fs.rename(temporary,file);
    } finally { await fs.unlink(temporary).catch(()=>{}); }
}

const recordPath = (directory,id) => path.join(directory,id+'.json');
const validFile = file => typeof file==='string' && /^(?:euromarket|euromarket_test)_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d(?:_[a-f0-9]{8})?(?:\.sql\.gz|_(?:full|files)\.zip)$/.test(file);
async function load(directory,id,expectedDatabase=database) {
    if(!idPattern.test(id)) throw error('backupMissing');
    const file=recordPath(directory,id);
    const stat=await fs.lstat(file).catch(e=>{if(e.code==='ENOENT')throw error('backupMissing');throw e;});
    if(!stat.isFile())throw error('backupMissing');
    const item=JSON.parse(await fs.readFile(file,'utf8'));
    if(item.id!==id||!['euromarket','euromarket_test'].includes(item.database)||!validFile(item.file)||
        !item.file.startsWith(item.database+'_')||(expectedDatabase!==null&&item.database!==expectedDatabase))throw error('backupMissing');
    return item;
}

async function history(directory) {
    const names=(await fs.readdir(directory)).filter(name=>name.endsWith('.json')&&idPattern.test(name.slice(0,-5)));
    const items=await Promise.all(names.map(name=>load(directory,name.slice(0,-5),null)));
    return items.filter(item=>item.database===database).sort((a,b)=>b.started.localeCompare(a.started));
}

async function removeTemporary(file) {
    const stat=await fs.lstat(file).catch(cause=>{if(cause.code!=='ENOENT')throw cause;});
    if (!stat) return;
    if (!stat.isFile()) throw error('backupStorage');
    await fs.unlink(file);
}

async function cleanTemporary(directory,id) {
    const results=await Promise.allSettled([
        removeTemporary(path.join(directory,id+'.part')),
        removeTemporary(path.join(directory,id+'.zip.part')),
        bundle.removeStage(directory,id)
    ]);
    const failed=results.find(result=>result.status==='rejected');
    if(failed)logError('BACKUP_CLEANUP_FAILED',failed.reason,{id});
    return !failed;
}

const needsReconcile = item => item.status==='running' || item.status==='failed' && item.cleaned!==true || item.status==='ready' && item.cleaned===false;

// The advisory lock serializes reconciliation with active copies in every application instance.
async function reconcileLocked(directory) {
    for(const item of (await history(directory)).filter(needsReconcile)){
        const interrupted=item.status==='running';
        const update=interrupted ? {...item,status:'failed',error:'backupInterrupted',detail:{stage:'orphaned'}} : item;
        const cleaned=await cleanTemporary(directory,item.id);
        if(interrupted)logError('BACKUP_INTERRUPTED',null,{id:item.id,kind:item.kind,stage:'orphaned'});
        if(interrupted||cleaned)await atomicJson(recordPath(directory,item.id),{...update,cleaned});
    }
}

async function reconcile(directory, items) {
    if (!items.some(needsReconcile)) return items;
    let connection;
    try { connection=await lock(); }
    catch(e){ if(e.key==='backupBusy')return items;throw e; }
    try {
        await reconcileLocked(directory);
        return await history(directory);
    }finally{await unlock(connection);}
}

async function settings(directory) {
    try { return { ...defaults,...JSON.parse(await fs.readFile(path.join(directory,'schedule.json'),'utf8')) }; }
    catch(e){ if(e.code==='ENOENT')return {...defaults};throw e; }
}

function scheduleFormatter(config) {
    return new Intl.DateTimeFormat('en-GB',{timeZone:config.zone,year:'numeric',month:'2-digit',day:'2-digit',weekday:'short',
        hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
}

function scheduleSlot(config,now=new Date(),formatter=scheduleFormatter(config)) {
    const parts=Object.fromEntries(formatter.formatToParts(now).map(part=>[part.type,part.value]));
    if(config.frequency==='weekly'&&parts.weekday!=='Mon'||config.frequency==='monthly'&&parts.day!=='01')return null;
    return parts.hour+':'+parts.minute>=config.time ? parts.year+'-'+parts.month+'-'+parts.day : null;
}

function nextSchedule(config,now=new Date()) {
    if(!config.enabled)return null;
    const formatter=scheduleFormatter(config);
    let time=Math.floor(now.getTime()/60000)*60000+60000;
    for(let i=0;i<46*24*60;i++,time+=60000){
        const date=new Date(time), slot=scheduleSlot(config,date,formatter);
        if(slot&&slot!==config.lastSlot)return date;
    }
    return null;
}

async function lock(pool=db,targetDatabase=database) {
    if(!['euromarket','euromarket_test'].includes(targetDatabase))throw error('backupDatabase');
    const connection=await pool.getConnection();
    try{
        const [[target]]=await connection.query('SELECT DATABASE() AS name');
        if(target.name!==targetDatabase)throw error('backupDatabase');
        const [[key]]=await connection.execute('SELECT GET_LOCK(?,0) AS locked',['euromarket-backup:'+targetDatabase]);
        if(key.locked!==1)throw error('backupBusy');
        return connection;
    }catch(e){connection.release();throw e;}
}

async function unlock(connection,{discard=false,targetDatabase=database}={}) {
    try { await connection.execute('SELECT RELEASE_LOCK(?)',['euromarket-backup:'+targetDatabase]); }
    catch {connection.destroy();return;}
    if(discard)connection.destroy();
    else connection.release();
}

async function disk(directory) {
    const stats=await fs.statfs(directory,{bigint:true});
    return Number(stats.bavail*stats.bsize);
}

async function inspect(directory,item,signal) {
    const file=path.join(directory,item.file);
    const stat=await fs.lstat(file);
    if(!stat.isFile())throw error('backupCorrupt');
    if(item.file.endsWith('.zip')){
        const sha256=await bundle.digest(file);
        if(item.sha256!==sha256||item.size!==stat.size)throw error('backupCorrupt');
        return {sha256,size:stat.size};
    }
    const hash=createHash('sha256');
    let tail='';
    const sink=new Writable({write(chunk,_encoding,done){tail=(tail+chunk.toString('utf8')).slice(-512);done();}});
    const input=createReadStream(file);
    input.on('data',chunk=>hash.update(chunk));
    await pipeline(input,createGunzip(),sink,{signal});
    if(!/-- Dump completed on[^\r\n]*\s*$/.test(tail))throw error('backupCorrupt');
    const sha256=hash.digest('hex');
    if(item.sha256 && (item.sha256!==sha256||item.size!==stat.size))throw error('backupCorrupt');
    return { sha256,size:stat.size };
}

async function checksum(id,{markCorrupt=true}={}) {
    const directory=await storage(),connection=await lock();
    try {
        const item=await load(directory,id);
        if(item.status!=='ready')throw error('backupMissing');
        try {await inspect(directory,item);}
        catch{
            if(markCorrupt){
                await atomicJson(recordPath(directory,id),{...item,status:'corrupt',error:'backupCorrupt'});
                await notify(item.actorId,id,'backupCorrupt').catch(()=>{});
            }
            throw error('backupCorrupt');
        }
        return item;
    }finally{await unlock(connection);}
}

async function dump(connection,directory,item,credentials={user:process.env.DB_USER,password:process.env.DB_PASSWORD},signal) {
    ensureRunning(signal);
    const [[{ estimate }]]=await connection.query('SELECT COALESCE(SUM(DATA_LENGTH+INDEX_LENGTH),0) AS estimate FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()');
    const [[{ others }]]=await connection.query("SELECT COUNT(*) AS others FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' AND ENGINE<>'InnoDB'");
    if(others)throw error('backupEngine');
    if(await disk(directory)<Math.max(32*1024*1024,Number(estimate)*2))throw error('backupSpace');
    ensureRunning(signal);
    const temporary=path.join(directory,item.id+'.part');
    const final=path.join(directory,item.file);
    const timeout=AbortSignal.timeout(30*60*1000);
    const cancelled=signal ? AbortSignal.any([signal,timeout]) : timeout;
    const child=childProcess(process.env.MARIADB_DUMP_BIN||'mariadb-dump',
        ['--no-defaults','--protocol=tcp','--host='+process.env.DB_HOST,'--port='+(process.env.DB_PORT||3306),'--user='+credentials.user,
            '--single-transaction','--quick','--skip-lock-tables','--routines','--events','--triggers','--hex-blob',item.database],
        {signal:cancelled,env:{...process.env,MYSQL_PWD:credentials.password},stdout:'pipe'});
    try {
        const writing=pipeline(child.stdout,createGzip(),createWriteStream(temporary,{flags:'wx',mode:0o600}),{signal:cancelled})
            .then(()=>null,cause=>{child.kill();return cause;});
        const [result,writeError]=await Promise.all([child.closed,writing]);
        ensureRunning(signal,timeout);
        if(result.launchError)throw failure('launch',result);
        if(writeError)throw failure('write',{code:writeError.code});
        if(result.exitCode!==0||result.exitSignal)throw failure('dump',result);
        const checked=await inspect(directory,{file:item.id+'.part'},cancelled).catch(cause=>{
            ensureRunning(signal,timeout);
            throw failure('integrity',{code:cause.code});
        });
        ensureRunning(signal,timeout);
        // A hard link publishes atomically without replacing a file of the same name.
        await fs.link(temporary,final).catch(cause=>{throw failure('write',{code:cause.code});});
        return checked;
    } finally {
        await removeTemporary(temporary).catch(cause=>logError('BACKUP_CLEANUP_FAILED',cause,{id:item.id}));
    }
}

async function notify(actorId,id,key) {
    const { insertEvent }=require('../models/notification.model');
    const label=require('./i18n').translate('ru',key);
    const permitted=allowedAdminIds();
    const [admins]=await db.execute("SELECT id FROM users WHERE role='admin' AND status='active' AND (? IS NULL OR id=?)",[actorId,actorId]);
    for(const admin of admins.filter(row=>permitted.has(String(row.id))))await insertEvent(db,admin.id,'backup:'+id+':'+key,label,'/admin/backups','listing_status');
}

async function audit(connection,item,action,actorId,actorName) {
    await connection.execute('INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state) VALUES (?,?,?,?,0,?,?,?)',
        [actorId,actorName||'EuroMarket',randomUUID(),action,item.file||'backup_schedule','{}',JSON.stringify(item)]);
}

async function removeFile(directory,item) {
    if(item.status==='running')throw error('backupBusy');
    if(['ready','corrupt'].includes(item.status)){
        const file=path.join(directory,item.file);
        const stat=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
        if(stat&&!stat.isFile())throw error('backupStorage');
        // Invalidate metadata first: interrupted deletion never advertises an available archive.
        await atomicJson(recordPath(directory,item.id),{...item,status:'deleted'});
        if(stat)await fs.unlink(file);
    }else await atomicJson(recordPath(directory,item.id),{...item,status:'deleted'});
}

async function prune(directory,config) {
    const ready=(await history(directory)).filter(item=>item.status==='ready' && item.purpose!=='migration');
    const cutoff=Date.now()-config.days*86400000;
    let retainedBytes=0;
    for(const [index,item] of ready.entries()){
        if(index>0&&(index>=config.maximum||Date.parse(item.started)<cutoff||retainedBytes+item.size>config.maximumMiB*1048576)) {
            await removeFile(directory,item);
            await audit(db,item,'backup_retention',null,null);
        }else retainedBytes+=item.size;
    }
}

function makeItem(actor,kind,automatic=false,targetDatabase=database) {
    const started=new Date().toISOString(), id=randomUUID();
    const suffix=kind==='database'?'.sql.gz':'_'+kind+'.zip';
    return {id,database:targetDatabase,file:targetDatabase+'_'+started.slice(0,19).replace('T','_').replaceAll(':','-')+'_'+id.slice(0,8)+suffix,
        started,kind,type:automatic?'automatic':'manual',status:'running',actorId:actor?.id??null,actor:actor?.name??null};
}

// The migration runner already owns the backup lock and keeps it until all DDL has finished.
async function forMigration(connection,actor,credentials,targetDatabase=database) {
    if(!['euromarket','euromarket_test'].includes(targetDatabase))throw error('backupDatabase');
    const [[binding]]=await connection.execute('SELECT DATABASE() AS name, IS_USED_LOCK(?)=CONNECTION_ID() AS owned',
        ['euromarket-backup:'+targetDatabase]);
    if(binding.name!==targetDatabase)throw error('backupDatabase');
    if(Number(binding.owned)!==1)throw error('backupBusy');
    const directory=await storage();
    let item={...makeItem(actor,'database',false,targetDatabase),purpose:'migration'};
    await atomicJson(recordPath(directory,item.id),item);
    try {
        const result=await dump(connection,directory,item,credentials);
        item={...item,...result,status:'ready',elapsed:Date.now()-Date.parse(item.started)};
        await atomicJson(recordPath(directory,item.id),item);
        return item;
    } catch (cause) {
        const key=cause.key||'backupFailed', detail=errorDetail(cause);
        logError('BACKUP_CREATE_FAILED',cause,{id:item.id,kind:item.kind,detail});
        const cleaned=await cleanTemporary(directory,item.id);
        await atomicJson(recordPath(directory,item.id),{...item,status:'failed',error:key,detail,cleaned}).catch(()=>{});
        throw Object.assign(error(key),{backupId:item.id,detail});
    }
}

async function create(actor,automatic,kind,retryId,signal) {
    const directory=await storage(),connection=await lock();
    try{
        ensureRunning(signal);
        await reconcileLocked(directory);
        const config=await settings(directory);
        if(retryId!==undefined){
            const previous=await load(directory,retryId);
            if(previous.status!=='failed')throw Object.assign(error('checkRequestParameters'),{status:409});
            kind=previous.kind||'database';
        }
        if(automatic)kind=config.kind;
        if(!kinds.includes(kind))throw Object.assign(error('checkRequestParameters'),{status:400});
        if(automatic){
            const slot=config.enabled&&scheduleSlot(config);
            if(!slot||slot===config.lastSlot){await unlock(connection);return null;}
            await atomicJson(path.join(directory,'schedule.json'),{...config,lastSlot:slot});
        }
        const item=makeItem(actor,kind,automatic);
        if(retryId!==undefined)item.retryOf=retryId;
        await atomicJson(recordPath(directory,item.id),item);
        return {item,completion:runBackup(connection,directory,item,config,signal)};
    }catch(e){await unlock(connection);throw e;}
}

async function runBackup(connection,directory,item,config,signal) {
    try {
        try {
            const result=item.kind==='database' ? await dump(connection,directory,item,undefined,signal)
                : await bundle.build(connection,directory,item,dump,disk,signal);
            const cleaned=await cleanTemporary(directory,item.id);
            item={...item,...result,status:'ready',cleaned,elapsed:Date.now()-Date.parse(item.started)};
            await atomicJson(recordPath(directory,item.id),item);
        } catch(cause) {
            const key=cause.key||'backupFailed', detail=errorDetail(cause);
            logError('BACKUP_CREATE_FAILED',cause,{id:item.id,kind:item.kind,detail});
            const cleaned=await cleanTemporary(directory,item.id);
            item={...item,status:'failed',error:key,detail,cleaned,elapsed:Date.now()-Date.parse(item.started)};
            await atomicJson(recordPath(directory,item.id),item).catch(e=>logError('BACKUP_RECORD_FAILED',e,{id:item.id}));
        }
        const ready=item.status==='ready';
        await audit(connection,item,ready?'backup_create':'backup_create_failed',item.actorId,item.actor).catch(()=>{});
        if(!signal.aborted)await notify(item.actorId,item.id,ready?'backupReady':item.error).catch(()=>{});
        if(ready&&!signal.aborted)await require('./databaseBackupDrive').queue(directory,item.id,item.actorId?{id:item.actorId,name:item.actor}:null,{automatic:true})
            .catch(()=>notify(item.actorId,item.id,'driveBackupFailed').catch(()=>{}));
        if(ready&&item.type==='automatic'&&!signal.aborted)await prune(directory,config).catch(()=>{});
    } finally { await unlock(connection); }
}

async function start(actor,automatic=false,kind='database',retryId) {
    if(stopping)throw Object.assign(error('backupInterrupted'),{status:503});
    const controller=new AbortController();
    const preparation=create(actor,automatic,kind,retryId,controller.signal);
    const job={controller,done:preparation.then(result=>result?.completion,()=>{}).catch(cause=>logError('BACKUP_JOB_FAILED',cause))};
    active.add(job);
    void job.done.finally(()=>active.delete(job));
    return (await preparation)?.item ?? null;
}

async function shutdown() {
    stopping=true;
    for(const job of active)job.controller.abort();
    await Promise.all([...active].map(job=>job.done));
}

module.exports={storage,history,reconcile,settings,defaults,kinds,nextSchedule,start,lock,unlock,disk,load,checksum,removeFile,atomicJson,audit,forMigration,safeDetail,shutdown};

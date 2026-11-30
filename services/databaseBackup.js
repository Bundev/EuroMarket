const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { createGzip, createGunzip } = require('node:zlib');
const { Writable } = require('node:stream');
const { createHash, randomUUID } = require('node:crypto');
const db = require('../config/db');

const root = path.resolve(process.env.DB_BACKUP_DIR || path.join(__dirname,'../backups/managed'));
const database = process.env.DB_NAME;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const defaults = { enabled:false, frequency:'daily', time:'03:00', zone:'UTC', days:30, maximum:30 };
const error = key => Object.assign(new Error(key),{key});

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
const validFile = file => typeof file==='string' && /^(?:euromarket|euromarket_test)_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.sql\.gz$/.test(file);
async function load(directory,id) {
    if(!idPattern.test(id)) throw error('backupMissing');
    const file=recordPath(directory,id);
    const stat=await fs.lstat(file).catch(e=>{if(e.code==='ENOENT')throw error('backupMissing');throw e;});
    if(!stat.isFile())throw error('backupMissing');
    const item=JSON.parse(await fs.readFile(file,'utf8'));
    if(item.id!==id||item.database!==database||!validFile(item.file)) throw error('backupMissing');
    return item;
}

async function history(directory) {
    const names=(await fs.readdir(directory)).filter(name=>name.endsWith('.json')&&idPattern.test(name.slice(0,-5)));
    return (await Promise.all(names.map(name=>load(directory,name.slice(0,-5))))).sort((a,b)=>b.started.localeCompare(a.started));
}

async function reconcile(directory, items) {
    if (!items.some(item=>item.status==='running')) return items;
    let connection;
    try { connection=await lock(); }
    catch(e){ if(e.key==='backupBusy')return items;throw e; }
    try {
        for(const item of await history(directory)){
            if(item.status==='running'){
                await atomicJson(recordPath(directory,item.id),{...item,status:'failed',error:'backupInterrupted'});
            }
        }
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

async function lock() {
    if(!['euromarket','euromarket_test'].includes(database))throw error('backupDatabase');
    const connection=await db.getConnection();
    try{
        const [[target]]=await connection.query('SELECT DATABASE() AS name');
        if(target.name!==database)throw error('backupDatabase');
        const [[key]]=await connection.execute('SELECT GET_LOCK(?,0) AS locked',['euromarket-backup:'+database]);
        if(key.locked!==1)throw error('backupBusy');
        return connection;
    }catch(e){connection.release();throw e;}
}

async function unlock(connection) {
    try { await connection.execute('SELECT RELEASE_LOCK(?)',['euromarket-backup:'+database]); }
    catch {connection.destroy();return;}
    connection.release();
}

async function disk(directory) {
    const stats=await fs.statfs(directory,{bigint:true});
    return Number(stats.bavail*stats.bsize);
}

async function inspect(directory,item) {
    const file=path.join(directory,item.file);
    const stat=await fs.lstat(file);
    if(!stat.isFile())throw error('backupCorrupt');
    const hash=createHash('sha256');
    let tail='';
    const sink=new Writable({write(chunk,_encoding,done){tail=(tail+chunk.toString('utf8')).slice(-512);done();}});
    const input=createReadStream(file);
    input.on('data',chunk=>hash.update(chunk));
    await pipeline(input,createGunzip(),sink);
    if(!/-- Dump completed on[^\r\n]*\s*$/.test(tail))throw error('backupCorrupt');
    const sha256=hash.digest('hex');
    if(item.sha256 && (item.sha256!==sha256||item.size!==stat.size))throw error('backupCorrupt');
    return { sha256,size:stat.size };
}

async function checksum(id) {
    const directory=await storage(),connection=await lock();
    try {
        const item=await load(directory,id);
        if(item.status!=='ready')throw error('backupMissing');
        try {await inspect(directory,item);}
        catch{
            await atomicJson(recordPath(directory,id),{...item,status:'corrupt',error:'backupCorrupt'});
            await notify(item.actorId,id,'backupCorrupt').catch(()=>{});
            throw error('backupCorrupt');
        }
        return item;
    }finally{await unlock(connection);}
}

async function dump(connection,directory,item) {
    const [[{ estimate }]]=await connection.query('SELECT COALESCE(SUM(DATA_LENGTH+INDEX_LENGTH),0) AS estimate FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()');
    const [[{ others }]]=await connection.query("SELECT COUNT(*) AS others FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' AND ENGINE<>'InnoDB'");
    if(others)throw error('backupEngine');
    if(await disk(directory)<Math.max(32*1024*1024,Number(estimate)*2))throw error('backupSpace');
    const temporary=path.join(directory,item.id+'.part');
    const final=path.join(directory,item.file);
    const child=spawn(process.env.MARIADB_DUMP_BIN||'mariadb-dump',
        ['--no-defaults','--protocol=tcp','--host='+process.env.DB_HOST,'--port='+(process.env.DB_PORT||3306),'--user='+process.env.DB_USER,
            '--single-transaction','--quick','--skip-lock-tables','--routines','--events','--triggers','--hex-blob',database],
        {shell:false,windowsHide:true,env:{...process.env,MYSQL_PWD:process.env.DB_PASSWORD},stdio:['ignore','pipe','ignore']});
    const completion=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    const timer=setTimeout(()=>child.kill(),30*60*1000).unref();
    try {
        const [code]=await Promise.all([completion,pipeline(child.stdout,createGzip(),createWriteStream(temporary,{flags:'wx',mode:0o600}))]);
        if(code!==0)throw error('backupFailed');
        const checked=await inspect(directory,{file:item.id+'.part'});
        if(!checked.size)throw error('backupFailed');
        // A hard link publishes atomically without replacing a file of the same name.
        await fs.link(temporary,final);
        return {...checked};
    } finally {
        clearTimeout(timer);
        if(child.exitCode===null)child.kill();
        await completion.catch(()=>{});
        await fs.unlink(temporary).catch(()=>{});
    }
}

async function notify(actorId,id,key) {
    const { insertEvent }=require('../models/notification.model');
    const label=require('./i18n').translate('ru',key);
    const permitted=(process.env.DB_BACKUP_ADMIN_IDS||'').split(',').map(value=>value.trim());
    const [admins]=await db.execute("SELECT id FROM users WHERE role='admin' AND status='active' AND (? IS NULL OR id=?)",[actorId,actorId]);
    for(const admin of admins.filter(row=>permitted.includes(String(row.id))))await insertEvent(db,admin.id,'backup:'+id+':'+key,label,'/admin/backups','listing_status');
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
    const ready=(await history(directory)).filter(item=>item.status==='ready');
    const cutoff=Date.now()-config.days*86400000;
    for(const [index,item] of ready.entries()){
        if(index>0&&(index>=config.maximum||Date.parse(item.started)<cutoff)) {
            await removeFile(directory,item);
            await audit(db,item,'backup_retention',null,null);
        }
    }
}

async function start(actor, automatic=false) {
    const directory=await storage(),connection=await lock();
    let item;
    try{
        const config=await settings(directory);
        if(automatic){
            const slot=config.enabled&&scheduleSlot(config);
            if(!slot||slot===config.lastSlot){await unlock(connection);return null;}
            await atomicJson(path.join(directory,'schedule.json'),{...config,lastSlot:slot});
        }
        // Obtaining the DB lock proves the previous owner is gone.
        for(const old of (await history(directory)).filter(row=>row.status==='running')){
            await atomicJson(recordPath(directory,old.id),{...old,status:'failed',error:'backupInterrupted'});
        }
        const started=new Date().toISOString();
        item={id:randomUUID(),database,file:database+'_'+started.slice(0,19).replace('T','_').replaceAll(':','-')+'.sql.gz',
            started,type:automatic?'automatic':'manual',status:'running',actorId:actor?.id??null,actor:actor?.name??null};
        await atomicJson(recordPath(directory,item.id),item);
        void (async()=>{
            try {
                const result=await dump(connection,directory,item);
                item={...item,...result,status:'ready',elapsed:Date.now()-Date.parse(started)};
                await atomicJson(recordPath(directory,item.id),item);
                await audit(connection,item,'backup_create',item.actorId,item.actor).catch(()=>{});
                await notify(item.actorId,item.id,'backupReady').catch(()=>{});
                if(automatic)await prune(directory,config).catch(()=>{});
            } catch(e){
                const key=e.key||'backupFailed';
                item={...item,status:'failed',error:key,elapsed:Date.now()-Date.parse(started)};
                await atomicJson(recordPath(directory,item.id),item).catch(()=>{});
                await audit(connection,item,'backup_create_failed',item.actorId,item.actor).catch(()=>{});
                await notify(item.actorId,item.id,key).catch(()=>{});
            } finally { await unlock(connection); }
        })();
        return item;
    }catch(e){await unlock(connection);throw e;}
}

module.exports={storage,history,reconcile,settings,defaults,nextSchedule,start,lock,unlock,disk,load,checksum,removeFile,atomicJson,audit};

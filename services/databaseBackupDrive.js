const fs = require('node:fs/promises');
const path = require('node:path');
const {createHmac,createHash,randomBytes,timingSafeEqual} = require('node:crypto');
const {createClient,fail} = require('./backupDriveClient');
const {seal,unseal,encrypt,digest} = require('./backupDriveCrypto');

const prefix = 'drive-backup-';
const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const kinds = ['database','files','full'];
const empty = {account:null,folder:null,automatic:false,types:[],reviewDays:90};
const pending = job => ['queued','uploading'].includes(job?.status);
const chunkSize = 4*1024*1024;
const safeKeys = new Set(['driveBackupNetwork','driveBackupQuota','driveBackupAuth','driveBackupFolderInvalid','driveBackupPrivate',
    'driveBackupMissing','driveBackupIntegrity','driveBackupLocal','driveBackupUnavailable','backupSpace']);

function configuration(env) {
    const {DB_BACKUP_DRIVE_CLIENT_ID:clientId,DB_BACKUP_DRIVE_CLIENT_SECRET:clientSecret,DB_BACKUP_DRIVE_REDIRECT:redirect,
        DB_BACKUP_DRIVE_VAULT_KEY:vault,DB_BACKUP_DRIVE_ARCHIVE_KEY:archive} = env;
    if (!clientId || !clientSecret || !redirect || !/^[0-9a-f]{64}$/i.test(vault || '') ||
        !/^[0-9a-f]{64}$/i.test(archive || '') || vault.toLowerCase()===archive.toLowerCase()) return null;
    try {
        const url=new URL(redirect);
        if ((url.protocol!=='https:' && !(env.NODE_ENV!=='production' && url.protocol==='http:' &&
            ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) ||
            url.pathname!=='/admin/backups/drive/oauth/callback' || url.search || url.hash || url.username || url.password) return null;
    } catch {return null;}
    return {clientId,clientSecret,redirect,vault:Buffer.from(vault,'hex'),archive:Buffer.from(archive,'hex')};
}

function create({config,backup,client,withLock,audit,notify,database}) {
    const enabled=Boolean(config);
    let timer, active, controller;
    const missing=error=>error.code==='ENOENT';
    const cleanup=file=>fs.unlink(file).catch(error=>{if(!missing(error))throw error;});
    const statePath=directory=>path.join(directory,prefix+database+'-state.vault');
    const jobPath=(directory,id)=>path.join(directory,prefix+database+'-'+id+'.vault');
    const payload=(directory,id)=>path.join(directory,prefix+database+'-'+id+'.payload');
    const scope=(id)=>database+':'+id;

    function requireReady() {if(!enabled)throw fail('driveBackupConfig',503);}
    async function open(file,id,otherwise=null) {
        const raw=await fs.readFile(file,'utf8').catch(error=>{if(missing(error))return null;throw error;});
        if(raw===null)return otherwise;
        try{return unseal(JSON.parse(raw).encrypted,config.vault,scope(id));}
        catch{throw fail('driveBackupConfig',503);}
    }
    const save=(file,id,value)=>backup.atomicJson(file,{encrypted:seal(value,config.vault,scope(id))});
    const settings=directory=>open(statePath(directory),'config',empty);
    const persist=(directory,value)=>save(statePath(directory),'config',value);
    const saveJob=(directory,value)=>save(jobPath(directory,value.id),value.id,value);
    const readJob=(directory,id)=>validId.test(id || '')?open(jobPath(directory,id),id):null;

    function publicJob(job,settings) {
        if(!job)return null;
        const connected=Boolean(settings.account && settings.account.id===job.account);
        const sent=job.status==='sent';
        return {id:job.id,status:job.status,label:'driveBackup'+job.status[0].toUpperCase()+job.status.slice(1),error:safeKeys.has(job.error)?job.error:null, bytes:job.bytes || null,
            percent:sent?100:job.bytes?Math.min(99,Math.floor(100*(job.offset || 0)/job.bytes)):0,
            sentAt:job.sentAt || null,connected,retryAt:job.retryAt || null,
            overdue:sent && Date.parse(job.sentAt)+settings.reviewDays*86400000<Date.now(),
            webUrl:sent&&connected?'https://drive.google.com/open?id='+encodeURIComponent(job.fileId):null};
    }

    async function view(directory,ids) {
        if(!enabled)return {enabled:false,jobs:{}};
        const current=await settings(directory);
        const pairs=await Promise.all(ids.map(async id=>[id,publicJob(await readJob(directory,id),current)]));
        return {enabled:true,account:current.account?.label || null,connected:Boolean(current.account),folder:current.folder,
            automatic:current.automatic,types:current.types,reviewDays:current.reviewDays,jobs:Object.fromEntries(pairs)};
    }

    function proof(state,sessionId,actorId) {
        return createHmac('sha256',config.vault).update(JSON.stringify([state,sessionId,actorId])).digest('base64url');
    }
    function handshake(session,sessionId,actorId) {
        requireReady();
        const state=randomBytes(32).toString('base64url');
        session.backupDriveFlow={digest:createHash('sha256').update(state).digest('hex'),actorId,expires:Date.now()+10*60000};
        return client.authorize(state,createHash('sha256').update(proof(state,sessionId,actorId)).digest('base64url'));
    }
    async function connect(session,sessionId,actor,state,code) {
        requireReady();
        const flow=session.backupDriveFlow;
        delete session.backupDriveFlow;
        if(!flow || flow.actorId!==actor.id || Date.now()>flow.expires || typeof state!=='string' ||
            !/^[A-Za-z0-9_-]{43}$/.test(state) || !/^[0-9a-f]{64}$/.test(flow.digest || '') ||
            !timingSafeEqual(Buffer.from(flow.digest,'hex'),createHash('sha256').update(state).digest()) ||
            typeof code!=='string' || !code || code.length>2048)throw fail('driveBackupAuth',403);
        const directory=await backup.storage();
        return withLock('config',async()=>{
            const tokens=await client.exchange(code,proof(state,sessionId,actor.id));
            const account=await client.account(tokens.access_token);
            const current=await settings(directory);
            const same=current.account?.id===account.id;
            if(current.account && !same)throw fail('driveBackupAuth');
            const refreshToken=tokens.refresh_token || (same?current.refreshToken:null);
            if(typeof refreshToken!=='string'||!refreshToken)throw fail('driveBackupAuth');
            await audit('backup_drive_connect',actor,{});
            await persist(directory,{...(same?current:empty),account,refreshToken});
        });
    }

    async function authorization(directory) {
        const current=await settings(directory);
        if(!current.refreshToken || !current.account)throw fail('driveBackupAuth');
        return {current,token:await client.refresh(current.refreshToken)};
    }

    async function disconnect(actor) {
        requireReady();
        const directory=await backup.storage();
        return withLock('worker',()=>withLock('config',async()=>{
            const current=await settings(directory);
            if(current.refreshToken)await client.revoke(current.refreshToken);
            await audit('backup_drive_disconnect',actor,{});
            await persist(directory,empty);
        }));
    }

    async function check(actor) {
        requireReady();
        const directory=await backup.storage();
        const {current,token}=await authorization(directory);
        const account=await client.account(token);
        if(current.account.id!==account.id)throw fail('driveBackupAuth');
        if(current.folder)await client.folder(token,current.folder.id);
        await audit('backup_drive_check_account',actor,{});
    }

    async function folderOptions() {
        requireReady();
        const {token}=await authorization(await backup.storage());
        return client.folders(token);
    }

    async function setFolder(actor,{id,name}) {
        requireReady();
        const directory=await backup.storage();
        return withLock('config',async()=>{
            const {token,current}=await authorization(directory);
            const folder=name?await client.createFolder(token,name):await client.folder(token,id);
            await audit('backup_drive_folder',actor,{});
            await persist(directory,{...current,folder});
        });
    }

    async function preferences(actor,{automatic,types,reviewDays}) {
        requireReady();
        const directory=await backup.storage();
        return withLock('config',async()=>{
            const current=await settings(directory);
            if(automatic && (!current.account || !current.folder || !types.length))throw fail('driveBackupFolderInvalid');
            if(!types.every(kind=>kinds.includes(kind)) || !Number.isInteger(reviewDays) || reviewDays<1 || reviewDays>365) {
                throw fail('checkRequestParameters',400);
            }
            await audit('backup_drive_settings',actor,{automatic,types,reviewDays});
            await persist(directory,{...current,automatic,types,reviewDays});
        });
    }

    async function queue(directory,id,actor,{automatic=false,repeat=false}={}) {
        if(!enabled && automatic)return null;
        requireReady();
        if(!validId.test(id))throw fail('backupMissing',404);
        return withLock(id,async()=>{
            const item=await backup.load(directory,id);
            const current=await settings(directory);
            if(automatic && (!current.automatic || !current.types.includes(item.kind || 'database')))return null;
            if(item.status!=='ready' || !/^[0-9a-f]{64}$/.test(item.sha256 || ''))throw fail('driveBackupLocal');
            if(!current.account || !current.folder)throw fail('driveBackupFolderInvalid');
            const old=await readJob(directory,id);
            if(old && old.account!==current.account.id && old.status!=='removed')throw fail('driveBackupAuth');
            if(pending(old) || old?.status==='sent'&&!repeat)return publicJob(old,current);
            const existing=old?.status==='removed'?null:old;
            const recreate=existing?.status==='sent' || existing?.error==='driveBackupIntegrity';
            if(recreate)await cleanup(payload(directory,id));
            const replace=recreate || existing?.replace || false;
            const continued=existing && !recreate;
            const job={...(continued?existing:{}),id,account:current.account.id,folder:existing?.folder || current.folder.id,
                actor:actor?{id:actor.id,name:actor.name}:null,
                name:item.file+'.enc',fileId:existing?.fileId || null,replace,
                status:'queued',error:null,attempts:0,retryAt:null,queuedAt:new Date().toISOString()};
            await audit('backup_drive_enqueue',actor,{id});
            await saveJob(directory,job);
            return publicJob(job,current);
        });
    }

    async function observed(token,job) {
        const file=await client.file(token,job.fileId);
        if(file.trashed || file.name!==job.name || file.appProperties?.euroMarketBackup!==job.id ||
            file.ownedByMe!==true || Number(file.size)!==job.bytes)throw fail('driveBackupIntegrity');
        await client.privateFile(token,job.fileId);
        if(file.sha256Checksum && file.sha256Checksum!==job.sha256 || file.md5Checksum && file.md5Checksum!==job.md5) {
            throw fail('driveBackupIntegrity');
        }
        if(!file.sha256Checksum&&!file.md5Checksum){
            const response=await client.media(token,job.fileId);
            const hash=createHash('sha256');
            let size=0;
            for await(const chunk of response.body){
                size+=chunk.length;
                if(size>job.bytes)throw fail('driveBackupIntegrity');
                hash.update(chunk);
            }
            if(size!==job.bytes || hash.digest('hex')!==job.sha256)throw fail('driveBackupIntegrity');
        }
        return file;
    }

    async function stage(directory,job,signal) {
        if(job.bytes && job.sha256){
            try {
                const stat=await fs.lstat(payload(directory,job.id));
                if(stat.isFile()&&stat.size===job.bytes)return;
            } catch(error){if(!missing(error))throw error;}
            if(job.session) {
                // Only a byte-identical payload can resume an upload.
                job.session=null;
                job.offset=0;
            }
        }
        let item;
        try{item=await backup.checksum(job.id,{markCorrupt:false});}
        catch(error){if(error.key==='backupBusy')throw fail('driveBackupNetwork',503,true);throw fail('driveBackupLocal');}
        const written=payload(directory,job.id),partial=written+'.part';
        await cleanup(partial);
        await cleanup(written);
        if(await backup.disk(directory)<item.size+36+8388608)throw fail('backupSpace');
        try{
            const checks=await encrypt(path.join(directory,item.file),partial,config.archive,item.sha256,signal);
            await fs.rename(partial,written);
            Object.assign(job,checks,{offset:0});
            await saveJob(directory,job);
        }finally{await cleanup(partial);}
    }

    async function finalize(directory,job,token) {
        await observed(token,job);
        Object.assign(job,{status:'sent',sentAt:new Date().toISOString(),offset:job.bytes,session:null,replace:false,error:null});
        await saveJob(directory,job);
        await cleanup(payload(directory,job.id)).catch(()=>{});
        await audit('backup_drive_uploaded',job.actor,{id:job.id,bytes:job.bytes}).catch(()=>{});
    }

    async function transfer(directory,job,signal) {
        const {token,current}=await authorization(directory);
        if(job.account!==current.account.id)throw fail('driveBackupAuth');
        await client.folder(token,job.folder);
        await stage(directory,job,signal);
        if(!job.fileId){
            job.fileId=await client.allocate(token);
            await saveJob(directory,job);
        }
        if(!job.session && !job.replace){
            try{
                await finalize(directory,job,token);
                return;
            }catch(error){if(error.key!=='driveBackupMissing')throw error;}
        }
        if(job.replace && !job.session){
            try {
                const prior=await client.file(token,job.fileId);
                if(prior.ownedByMe!==true || prior.appProperties?.euroMarketBackup!==job.id)throw fail('driveBackupIntegrity');
                await client.privateFile(token,job.fileId);
            } catch(error) {
                if(error.key!=='driveBackupMissing')throw error;
                // A permanently removed Drive object has no copy to update.
                job.replace=false;
                job.fileId=await client.allocate(token);
                await saveJob(directory,job);
            }
        }
        let resumed;
        if(job.session){
            resumed=await client.put(token,job.session,job.bytes,null,null,signal);
            if(resumed.complete)return finalize(directory,job,token);
            if(resumed.restart){job.session=null;await saveJob(directory,job);}
        }
        if(!job.session){
            job.session=await client.begin(token,job);
            if(!job.session)return finalize(directory,job,token);
            job.offset=0;
        } else job.offset=resumed.offset;
        await saveJob(directory,job);
        const handle=await fs.open(payload(directory,job.id),'r');
        try {
            while(job.offset<job.bytes && !signal.aborted){
                const buffer=Buffer.alloc(Math.min(chunkSize,job.bytes-job.offset));
                const {bytesRead}=await handle.read(buffer,0,buffer.length,job.offset);
                if(bytesRead!==buffer.length)throw fail('driveBackupIntegrity');
                const result=await client.put(token,job.session,job.bytes,buffer,job.offset,signal);
                if(result.complete)return finalize(directory,job,token);
                if(result.restart) {
                    job.session=null;
                    throw fail('driveBackupNetwork',503,true);
                }
                if(result.offset<=job.offset || result.offset>job.offset+buffer.length)throw fail('driveBackupNetwork',503,true);
                job.offset=result.offset;
                await saveJob(directory,job);
            }
        }finally{await handle.close();}
    }

    async function processOne(signal=new AbortController().signal) {
        if(!enabled || signal.aborted)return;
        try{
            return await withLock('worker',async()=>{
                const directory=await backup.storage();
                const files=(await fs.readdir(directory)).filter(name=>name.startsWith(prefix+database+'-')&&name.endsWith('.vault'));
                const list=(await Promise.all(files.map(name=>readJob(directory,name.slice((prefix+database+'-').length,-6))))).filter(Boolean);
                queueDepth=list.filter(job=>job.status==='queued').length;
                const next=list.filter(job=>pending(job)&&(!job.retryAt||Date.parse(job.retryAt)<=Date.now())).sort((a,b)=>a.queuedAt.localeCompare(b.queuedAt))[0];
                if(!next)return;
                await withLock(next.id,async()=>{
                    const job=await readJob(directory,next.id);
                    if(!pending(job))return;
                    job.status='uploading';
                    await saveJob(directory,job);
                    try{await transfer(directory,job,signal);}
                    catch(error){
                        if(signal.aborted)return;
                        const key=safeKeys.has(error.key)?error.key:'driveBackupUnavailable';
                        job.attempts++;
                        job.error=key;
                        if(error.transient && job.attempts<5){
                            job.status='queued';
                            job.retryAt=new Date(Date.now()+15000*2**(job.attempts-1)).toISOString();
                        }else{
                            job.status='failed';
                            job.retryAt=null;
                            if(!job.session && !job.replace){
                                await cleanup(payload(directory,job.id)).catch(()=>{});
                                Object.assign(job,{offset:0,bytes:null,sha256:null,md5:null});
                            }
                        }
                        await saveJob(directory,job);
                        if(job.status==='failed'){
                            await notify(job.actor?.id || null,job.id,key).catch(()=>{});
                            await audit('backup_drive_failed',job.actor,{id:job.id,error:key}).catch(()=>{});
                        }
                    }
                });
            });
        }catch(error){if(!['driveBackupBusy','backupStorage'].includes(error.key))throw error;}
    }

    async function remote(id,actor,operation) {
        requireReady();
        const directory=await backup.storage();
        if(!validId.test(id || ''))throw fail('driveBackupMissing',404);
        return withLock(id,async()=>{
            const job=await readJob(directory,id);
            if(job?.status!=='sent')throw fail('driveBackupMissing',404);
            const {current,token}=await authorization(directory);
            if(job.account!==current.account.id)throw fail('driveBackupAuth');
            if(operation==='remove'){
                try {
                    const item=await client.file(token,job.fileId);
                    if(item.ownedByMe!==true||item.appProperties?.euroMarketBackup!==job.id)throw fail('driveBackupIntegrity');
                    if(!item.trashed)await client.trash(token,job.fileId);
                }catch(error){if(error.key!=='driveBackupMissing')throw error;}
                await saveJob(directory,{...job,status:'removed',fileId:null,session:null});
                await audit('backup_drive_remove',actor,{id});
                return null;
            }
            await observed(token,job);
            await audit(operation==='download'?'backup_drive_download':'backup_drive_verify',actor,{id});
            if(operation==='download')return {name:job.name,bytes:job.bytes,response:await client.media(token,job.fileId)};
            return null;
        });
    }

    let queueDepth;
    function start(onError) {
        if(!enabled || timer)return;
        controller=new AbortController();
        const metrics=require('./performanceMetrics');
        metrics.queue('cloud backup',()=>queueDepth);
        const measured=metrics.task('cloud backup',processOne);
        const tick=()=>{
            if(!active)active=measured(controller.signal).catch(onError).finally(()=>{active=null;});
        };
        timer=setInterval(tick,2000).unref();
        tick();
    }
    async function stop(){
        clearInterval(timer);
        timer=null;
        controller?.abort();
        await active;
    }

    return {enabled,view,handshake,connect,disconnect,check,folderOptions,setFolder,preferences,queue,processOne,remote,start,stop};
}

const config=configuration(process.env);
const database=process.env.DB_NAME;
const db=require('../config/db');
const backup=require('./databaseBackup');
async function lock(key,work) {
    const connection=await db.getConnection();
    const name='em-drive:'+database+':'+key;
    let owned=false;
    try{
        const [[row]]=await connection.execute('SELECT DATABASE() AS name,GET_LOCK(?,0) AS acquired',[name]);
        owned=Number(row.acquired)===1;
        if(!owned || row.name!==database)throw fail('driveBackupBusy');
        return await work();
    }finally{
        try{if(owned)await connection.execute('SELECT RELEASE_LOCK(?)',[name]);}
        catch{connection.destroy();}
        finally{connection.release();}
    }
}

const audit=(action,actor,detail)=>backup.audit(db,detail,action,actor?.id || null,actor?.name);
async function notify(actor,id,key) {
    const permitted=require('./databaseBackupAccess').allowedAdminIds();
    const {insertEvent}=require('../models/notification.model');
    const {translate}=require('./i18n');
    const [admins]=await db.execute("SELECT id FROM users WHERE role='admin' AND status='active' AND (? IS NULL OR id=?)",[actor,actor]);
    for(const user of admins.filter(row=>permitted.has(String(row.id))))await insertEvent(db,user.id,'drive:'+id+':'+key,
        translate('ru','driveBackupFailed')+' · '+translate('ru',key),'/admin/backups','listing_status');
}
module.exports={...create({config,backup,client:config?createClient(config):null,withLock:lock,audit,notify,database}),create,configuration};

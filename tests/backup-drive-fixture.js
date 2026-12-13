const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const {Readable}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {createWriteStream}=require('node:fs');
const {createClient,fail}=require('../services/backupDriveClient');
const {create,configuration}=require('../services/databaseBackupDrive');
const {seal,unseal,decrypt,digest}=require('../services/backupDriveCrypto');

function fakeGoogle() {
    const files=new Map(), sessions=new Map();
    const folder={id:'folder-123',name:'Private backup fixtures',ownedByMe:true,
        mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren:true}};
    const state={files,folder,disconnects:0,drop:false,quota:false,expired:false,accessExpired:false,partialChunks:0,share:false,probes:0,updates:0,missingHash:false};
    let nextFile=0,nextSession=0;
    const json=(body,status=200)=>Response.json(body,{status});
    const error=(reason,status=403)=>json({error:{errors:[{reason}]}},status);
    state.fetch=async (href,options)=>{
        const url=new URL(href), method=options.method || 'GET';
        assert.equal(options.redirect,'manual');
        if(url.origin==='https://oauth2.googleapis.com'){
            if(url.pathname==='/revoke'){state.disconnects++;return json({});}
            if(options.body.get('grant_type')==='authorization_code'){
                assert.ok(options.body.get('code_verifier'));
                return json({access_token:'fake-access-token',refresh_token:'mock-only-refresh-token'});
            }
            if(state.expired)return json({error:'invalid_grant'},400);
            return json({access_token:'fake-access-token'});
        }
        assert.equal(url.origin,'https://www.googleapis.com');
        assert.equal(options.headers.Authorization,'Bearer fake-access-token');
        if(url.pathname.endsWith('/about'))return json({user:{permissionId:'mock-account',emailAddress:'admin@example.invalid'}});
        if(url.pathname.endsWith('/generateIds'))return json({ids:['mock-drive-'+ ++nextFile]});
        if(url.pathname==='/drive/v3/files'){
            if(method==='GET')return json({files:[folder]});
            assert.equal(JSON.parse(options.body).mimeType,folder.mimeType);
            files.set(folder.id,folder);
            return json(folder,201);
        }
        if(url.pathname.startsWith('/upload/drive/v3/files')){
            if(state.quota)return error('storageQuotaExceeded');
            if(method==='POST'||method==='PATCH'){
                const meta=JSON.parse(options.body);
                const id=method==='PATCH'?url.pathname.split('/').at(-1):meta.id;
                if(method==='POST'&&files.has(id))return error('conflict',409);
                if(method==='PATCH')state.updates++;
                const session='session-'+ ++nextSession;
                sessions.set(session,{id,meta:{...meta,id},bytes:Buffer.alloc(0)});
                return new Response(null,{headers:{Location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id='+session}});
            }
            if(state.accessExpired){state.accessExpired=false;return error('authError',401);}
            const session=sessions.get(url.searchParams.get('upload_id'));
            if(!session)return error('notFound',404);
            const range=options.headers['Content-Range'];
            const status=()=>new Response(null,{status:308,headers:session.bytes.length?{Range:'bytes=0-'+(session.bytes.length-1)}:{}});
            if(range.startsWith('bytes */')){
                state.probes++;
                return session.complete?json(files.get(session.id)):status();
            }
            const [,start,,total]=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
            assert.equal(Number(start),session.bytes.length);
            if(state.drop){
                state.drop=false;
                session.bytes=Buffer.concat([session.bytes,options.body.subarray(0,Math.floor(options.body.length/2))]);
                throw Error('Simulated network loss');
            }
            session.bytes=Buffer.concat([session.bytes,options.body]);
            if(session.bytes.length<Number(total)){state.partialChunks++;return status();}
            session.complete=true;
            const item={...session.meta,ownedByMe:true,trashed:false,size:String(session.bytes.length),
                sha256Checksum:createHash('sha256').update(session.bytes).digest('hex'),
                md5Checksum:createHash('md5').update(session.bytes).digest('hex'),payload:session.bytes};
            files.set(session.id,item);
            return json({id:session.id},201);
        }
        const [,id,operation]=/^\/drive\/v3\/files\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname);
        const item=files.get(id);
        if(!item)return error('notFound',404);
        if(operation==='permissions'){
            return json({permissions:[{type:'user',role:'owner'},...(state.share?[{type:'anyone',role:'reader'}]:[])]});
        }
        if(method==='PATCH'){
            item.trashed=JSON.parse(options.body).trashed;
            return json({id});
        }
        if(url.searchParams.get('alt')==='media')return new Response(item.payload);
        const {payload,sha256Checksum,md5Checksum,...metadata}=item;
        return json(state.missingHash?metadata:{...metadata,sha256Checksum,md5Checksum});
    };
    return state;
}

async function exercise({directory,backup,items,actor,restoreAndCheck}) {
    const config=configuration({
        NODE_ENV:'test',DB_BACKUP_DRIVE_CLIENT_ID:'test-client',DB_BACKUP_DRIVE_CLIENT_SECRET:'test-secret',
        DB_BACKUP_DRIVE_REDIRECT:'http://127.0.0.1/admin/backups/drive/oauth/callback',
        DB_BACKUP_DRIVE_VAULT_KEY:randomBytes(32).toString('hex'),DB_BACKUP_DRIVE_ARCHIVE_KEY:randomBytes(32).toString('hex')
    });
    assert.equal(configuration({}),null);
    const fake=fakeGoogle(), locks=new Set(), events=[], notifications=[];
    const withLock=async(name,work)=>{
        if(locks.has(name))throw fail('driveBackupBusy');
        locks.add(name);
        try{return await work();}finally{locks.delete(name);}
    };
    const deps={config,backup,client:createClient(config,fake.fetch),withLock,
        audit:async(action)=>events.push(action),notify:async(...args)=>notifications.push(args),database:'euromarket_test'};
    let drive=create(deps);
    const current=()=>drive.view(directory,items.map(item=>item.id));
    const connect=async()=>{
        const session={};
        const url=new URL(drive.handshake(session,'fixture-session',actor.id));
        assert.equal(url.searchParams.get('scope'),'https://www.googleapis.com/auth/drive.file');
        assert.equal(url.searchParams.get('code_challenge_method'),'S256');
        const state=url.searchParams.get('state');
        await drive.connect(session,'fixture-session',actor,state,'mock-code');
        await assert.rejects(drive.connect(session,'fixture-session',actor,state,'mock-code'),{key:'driveBackupAuth'});
    };
    assert.equal((await current()).automatic,false);
    const bad={};
    drive.handshake(bad,'fixture-session',actor.id);
    await assert.rejects(drive.connect(bad,'fixture-session',actor,'bad-state','mock-code'),{key:'driveBackupAuth'});
    await connect();
    await drive.setFolder(actor,{name:'Private fixtures'});
    assert.equal((await drive.folderOptions())[0].id,fake.folder.id);
    await drive.setFolder(actor,{id:fake.folder.id});
    await drive.check(actor);
    const configFile=path.join(directory,'drive-backup-euromarket_test-state.vault');
    assert.doesNotMatch(await fs.readFile(configFile,'utf8'),/mock-only-refresh-token|admin@example\.invalid/);
    await drive.preferences(actor,{automatic:true,types:['files','full'],reviewDays:30});
    assert.equal(await drive.queue(directory,items[0].id,actor,{automatic:true}),null);
    assert.equal((await drive.queue(directory,items[0].id,actor)).status,'queued');
    assert.equal((await drive.queue(directory,items[0].id,actor)).status,'queued');
    fake.accessExpired=true;
    await drive.processOne();
    assert.equal((await current()).jobs[items[0].id].status,'queued');
    const authJobPath=path.join(directory,'drive-backup-euromarket_test-'+items[0].id+'.vault');
    const authContext='euromarket_test:'+items[0].id;
    const authJob=unseal(JSON.parse(await fs.readFile(authJobPath,'utf8')).encrypted,config.vault,authContext);
    await backup.atomicJson(authJobPath,{encrypted:seal({...authJob,retryAt:null},config.vault,authContext)});
    fake.drop=true;
    await drive.processOne();
    assert.equal((await current()).jobs[items[0].id].error,'driveBackupNetwork');
    const fixtureJob=path.join(directory,'drive-backup-euromarket_test-'+items[0].id+'.vault');
    const raw=await fs.readFile(fixtureJob,'utf8');
    assert.doesNotMatch(raw,/googleapis|upload_id|session-1/);
    const context='euromarket_test:'+items[0].id;
    const job=unseal(JSON.parse(raw).encrypted,config.vault,context);
    job.retryAt=null;
    await backup.atomicJson(fixtureJob,{encrypted:seal(job,config.vault,context)});
    drive=create(deps);
    await drive.processOne();
    assert.equal(fake.probes,2);
    assert.equal((await current()).jobs[items[0].id].status,'sent');

    fake.expired=true;
    await drive.queue(directory,items[1].id,actor,{automatic:true});
    await drive.processOne();
    assert.equal((await current()).jobs[items[1].id].error,'driveBackupAuth');
    assert.equal((await backup.load(directory,items[1].id)).status,'ready');
    fake.expired=false;
    await connect();
    await drive.queue(directory,items[1].id,actor,{automatic:true});
    fake.quota=true;
    await drive.processOne();
    assert.equal((await current()).jobs[items[1].id].error,'driveBackupQuota');
    assert.ok(notifications.some(row=>row[2]==='driveBackupQuota'));
    fake.quota=false;
    await drive.queue(directory,items[1].id,actor);
    await drive.processOne();
    await drive.queue(directory,items[2].id,actor,{automatic:true});
    await drive.processOne();
    const ready=await current();
    assert.equal(Object.values(ready.jobs).filter(row=>row.status==='sent').length,3);
    assert.ok(fake.partialChunks>=2,'Both ZIP archives must use multiple chunks');
    assert.equal([...fake.files.values()].filter(item=>item.appProperties).length,3);
    fake.share=true;
    await assert.rejects(drive.remote(items[0].id,actor,'verify'),{key:'driveBackupPrivate'});
    fake.share=false;
    fake.missingHash=true;
    await drive.remote(items[0].id,actor,'verify');
    fake.missingHash=false;
    const metadata=[...fake.files.values()].find(item=>item.appProperties?.euroMarketBackup===items[0].id);
    const hash=metadata.sha256Checksum;
    metadata.sha256Checksum='00'.repeat(32);
    await assert.rejects(drive.remote(items[0].id,actor,'verify'),{key:'driveBackupIntegrity'});
    metadata.sha256Checksum=hash;
    for(const item of items){
        const data=await drive.remote(item.id,actor,'download');
        const downloaded=path.join(directory,'download-'+item.id+'.enc');
        const clear=path.join(directory,'download-'+item.file);
        await pipeline(Readable.fromWeb(data.response.body),createWriteStream(downloaded,{flags:'wx'}));
        await decrypt(downloaded,clear,config.archive);
        assert.equal((await digest(clear)).sha256,item.sha256);
        if(item.kind==='database')await restoreAndCheck(clear);
    }
    await drive.queue(directory,items[2].id,actor,{repeat:true});
    await drive.processOne();
    assert.equal(fake.updates,1);
    assert.equal([...fake.files.values()].filter(item=>item.appProperties).length,3);
    await backup.removeFile(directory,await backup.load(directory,items[1].id));
    assert.equal((await current()).jobs[items[1].id].status,'sent');
    await drive.remote(items[1].id,actor,'verify');
    await drive.remote(items[1].id,actor,'remove');
    assert.equal((await current()).jobs[items[1].id].status,'removed');
    assert.ok(events.includes('backup_drive_remove'));
    await drive.disconnect(actor);
    assert.equal(fake.disconnects,1);
    assert.equal((await current()).connected,false);
    await connect();
    await drive.setFolder(actor,{id:fake.folder.id});
    return drive;
}
module.exports={exercise,fakeGoogle};

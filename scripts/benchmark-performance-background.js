const assert=require('node:assert/strict');
const { randomBytes }=require('node:crypto');
const { setTimeout:delay }=require('node:timers/promises');

module.exports=async function prepare(actor) {
    assert.equal(process.env.DB_NAME,'euromarket_test');
    const backup=require('../services/databaseBackup');
    const {configuration,create}=require('../services/databaseBackupDrive');
    const {createClient,fail}=require('../services/backupDriveClient');
    const {fakeGoogle}=require('../tests/backup-drive-fixture');
    const fake=fakeGoogle();
    const config=configuration({
        NODE_ENV:'test',DB_BACKUP_DRIVE_CLIENT_ID:'fixture',DB_BACKUP_DRIVE_CLIENT_SECRET:'fixture',
        DB_BACKUP_DRIVE_REDIRECT:'http://127.0.0.1/admin/backups/drive/oauth/callback',
        DB_BACKUP_DRIVE_VAULT_KEY:randomBytes(32).toString('hex'),DB_BACKUP_DRIVE_ARCHIVE_KEY:randomBytes(32).toString('hex')
    });
    const directory=await backup.storage(), session={}, locks=new Set(), errors=[];
    const drive=create({config,backup,client:createClient(config,fake.fetch),database:'euromarket_test',
        audit:async()=>{},notify:async()=>{},withLock:async(key,work)=>{
            if(locks.has(key))throw fail('driveBackupBusy');
            locks.add(key);
            try{return await work();}finally{locks.delete(key);}
        }});
    const authorization=new URL(drive.handshake(session,'benchmark',actor.id));
    await drive.connect(session,'benchmark',actor,authorization.searchParams.get('state'),'mock-code');
    await drive.setFolder(actor,{name:'Benchmark fixtures'});
    drive.start(error=>errors.push(error.key || error.code || 'error'));
    async function run() {
        const start=performance.now();
        const item=await backup.start(actor);
        let checked;
        for(let limit=0;limit<300;limit++){
            checked=await backup.load(directory,item.id);
            if(checked.status!=='running')break;
            await delay(1000);
        }
        assert.equal(checked.status,'ready',checked.error);
        const archiveMs=performance.now()-start;
        await drive.queue(directory,item.id,actor);
        for(let limit=0;limit<120;limit++){
            const {jobs}=await drive.view(directory,[item.id]);
            if(jobs[item.id]?.status==='sent')return {archiveMs,driveMs:performance.now()-start-archiveMs,archiveBytes:checked.size,encryptedBytes:jobs[item.id].bytes};
            if(jobs[item.id]?.status==='failed')throw new Error(jobs[item.id].error);
            await delay(1000);
        }
        throw new Error(errors[0] || 'Mock upload did not finish');
    }
    return {run,stop:()=>drive.stop()};
};

const backup = require('./databaseBackup');

module.exports = function startBackupScheduler() {
    if (process.env.DB_BACKUP_SCHEDULER!=='1') return () => {};
    const timer=setInterval(async ()=>{
        try {
            const directory=await backup.storage();
            if((await backup.settings(directory)).enabled)await backup.start(null,true);
        }catch(error){
            if(error.key!=='backupBusy')console.error('BACKUP_SCHEDULER_FAILED');
        }
    },60000).unref();
    return ()=>clearInterval(timer);
};

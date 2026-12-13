const backup = require('./databaseBackup');

module.exports = function startBackupScheduler() {
    if (process.env.DB_BACKUP_SCHEDULER!=='1') return () => {};
    let pending;
    const tick=require('./performanceMetrics').task('database backup',async ()=>{
        try {
            const directory=await backup.storage();
            if((await backup.settings(directory)).enabled)await backup.start(null,true);
        }catch(error){
            if(error.key!=='backupBusy')throw error;
        }
    });
    const timer=setInterval(()=>{
        if (!pending) pending=tick().catch(()=>console.error('BACKUP_SCHEDULER_FAILED')).finally(()=>{pending=null;});
    },60000).unref();
    return ()=>clearInterval(timer);
};

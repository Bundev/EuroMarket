const db = require('../config/db');
const migrations = require('../services/databaseMigrations');
const jobs = require('../services/databaseMigrationJobs');
const { allowedAdminIds } = require('../services/databaseBackupAccess');
const { verifyPassword } = require('../models/user.model');
const logError = require('../services/logError');

const canApply = res => migrations.webEnabled() && allowedAdminIds().has(String(res.locals.admin?.id));
const statusLabels = {
    pending:'migrationPending',baseline:'migrationRecorded',applied:'migrationApplied',running:'migrationRunning',
    failed:'migrationFailed',interrupted:'migrationInterrupted',changed:'migrationChanged',invalid:'migrationInvalidSql',
    untracked:'migrationUntracked',partial:'migrationPartial',out_of_order:'migrationOutOfOrder',missing:'migrationMissing'
};
const eventLabels = {
    migration_baseline:'migrationBaselineEvent',migration_backup:'migrationBackupEvent',
    migration_backup_failed:'migrationBackupFailed',migration_started:'migrationStartedEvent',
    migration_completed:'migrationCompletedEvent',migration_failed:'migrationExecutionFailed'
};

async function render(req,res,notice=null,requested=req.query.database) {
    res.set('Cache-Control','private, no-store');
    res.locals.adminCounts ??= await require('../models/admin.model').counters();
    const mayApply=canApply(res);
    const [[{name:currentDatabase}]]=await db.query('SELECT DATABASE() AS name');
    const databases=mayApply ? await migrations.availableTargets() : [];
    if(requested!==undefined && requested!=='' && !databases.includes(requested) && (mayApply || requested!==currentDatabase)){
        return res.status(400).send(res.locals.tr('migrationTarget'));
    }
    const selected=mayApply ? (requested ?? databases.find(database=>database!=='euromarket') ?? '') : '';

    async function status(connection,database) {
        try {return migrations.publicStatus(await migrations.inspect(connection,undefined,database));}
        catch(error){
            if(error.key!=='migrationFilesInvalid')throw error;
            res.status(409);
            notice={key:error.key,file:error.file};
            return null;
        }
    }

    const {state,operations}=await migrations.withTarget(currentDatabase,async connection=>({
        state:await status(connection,currentDatabase),
        operations:await migrations.history(connection)
    }),{readOnly:!databases.includes(currentDatabase)});
    const applyState=selected===currentDatabase ? state : selected ?
        await migrations.withTarget(selected,connection=>status(connection,selected)) : null;
    const appliedCount=state?.items.filter(item=>['baseline','applied'].includes(item.saved?.status)).length ?? 0;

    let job=null,resume=[];
    if(mayApply){
        const tracked=await Promise.all(databases.map(async database=>{
            try {return await jobs.latest(database);}
            catch(error){if(error.key==='backupStorage')return null;throw error;}
        }));
        job=jobs.publicJob(tracked.find(item=>item?.database===selected),res.locals.tr);
        resume=tracked.filter(item=>jobs.active(item)&&item.database!==selected);
    }
    return res.render('admin/database-migrations',{state,operations,currentDatabase,appliedCount,applyState,notice,eventLabels,statusLabels,databases,selected,mayApply,job,resume,
        showApplyForm:requested!==undefined&&!req.query.job,completed:!!state&&req.query.applied==='1'});
}

async function apply(req,res) {
    res.set('Cache-Control','private, no-store');
    const json=req.get('Accept')==='application/json';
    const reject=(status,key)=>json ? res.status(status).json({error:res.locals.tr(key)}) : res.status(status).send(res.locals.tr(key));
    if(!canApply(res))return reject(403,'migrationAccess');
    const {database,password,confirmation,plan,acknowledge}=req.body||{};
    if(typeof database!=='string'||!migrations.targetAllowed(database))return reject(400,'migrationTarget');
    if(typeof password!=='string' || !password || Buffer.byteLength(password)>72 ||
        (database==='euromarket'&&confirmation!==database) || typeof plan!=='string' || !/^[a-f0-9]{64}$/.test(plan) || acknowledge!=='1') {
        return reject(400,'migrationConfirmation');
    }
    const [[account]]=await db.execute("SELECT password_hash FROM users WHERE id=? AND role='admin' AND status='active'",[res.locals.admin.id]);
    if(!account || !await verifyPassword(password,account.password_hash))return reject(403,'backupPassword');
    try {
        const job=await jobs.start({database,plan,actor:res.locals.admin});
        if(json)return res.status(202).json({id:job.id,database});
        return res.redirect(303,'/admin/system/migrations?'+new URLSearchParams({database,job:job.id}));
    }catch(error){
        if(!error.key)throw error;
        if(error.status===503 || error.key==='migrationExecutionFailed')logError('DATABASE_MIGRATION',error);
        if(json)return reject(error.status||409,error.key);
        return render(req,res.status(error.status||409),{key:error.key,file:error.file,statement:error.statement,code:error.code},database);
    }
}

async function progress(req,res) {
    res.set('Cache-Control','private, no-store');
    if(!canApply(res))return res.sendStatus(403);
    const {database,id}=req.query;
    if(typeof database!=='string'||!migrations.targetAllowed(database)||
        (id!==undefined&&(typeof id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))))return res.sendStatus(400);
    return res.json({job:jobs.publicJob(await jobs.latest(database,id),res.locals.tr)});
}

module.exports={page:(req,res)=>render(req,res),apply,progress,eventLabels};

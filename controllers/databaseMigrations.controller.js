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

async function connectedDatabase() {
    const [[{name}]]=await db.query('SELECT DATABASE() AS name');
    return name;
}

async function render(req,res,notice=null) {
    res.set('Cache-Control','private, no-store');
    res.locals.adminCounts ??= await require('../models/admin.model').counters();
    const allowed=canApply(res);
    const currentDatabase=await connectedDatabase();
    let mayApply=allowed;

    async function load(readOnly) {
        return migrations.withTarget(currentDatabase,async connection=>{
            let state=null;
            try {state=migrations.publicStatus(await migrations.inspect(connection,undefined,currentDatabase));}
            catch(error){
                if(error.key!=='migrationFilesInvalid')throw error;
                res.status(409);
                notice={key:error.key,file:error.file};
            }
            return {state,operations:await migrations.history(connection)};
        },{readOnly});
    }

    let data;
    try {data=await load(!mayApply);}
    catch(error){
        if(!mayApply || !['ER_BAD_DB_ERROR','ER_DBACCESS_DENIED_ERROR','ER_ACCESS_DENIED_ERROR'].includes(error.code))throw error;
        mayApply=false;
        data=await load(true);
    }
    const {state,operations}=data;
    const appliedCount=state?.items.filter(item=>['baseline','applied'].includes(item.saved?.status)).length ?? 0;
    let job=null;
    if(mayApply){
        try {job=jobs.publicJob(await jobs.latest(currentDatabase),res.locals.tr);}
        catch(error){if(error.key!=='backupStorage')throw error;}
    }
    return res.render('admin/database-migrations',{state,operations,currentDatabase,appliedCount,notice,eventLabels,statusLabels,mayApply,allowed,job,
        showApplyForm:Boolean(notice),completed:!!state&&req.query.applied==='1'});
}

async function apply(req,res) {
    res.set('Cache-Control','private, no-store');
    const json=req.get('Accept')==='application/json';
    const reject=(status,key)=>json ? res.status(status).json({error:res.locals.tr(key)}) : res.status(status).send(res.locals.tr(key));
    if(!canApply(res))return reject(403,'migrationAccess');
    const {database:submittedDatabase,password,confirmation,plan,acknowledge}=req.body||{};
    const database=await connectedDatabase();
    if(!migrations.targetAllowed(database)||(submittedDatabase!==undefined&&submittedDatabase!==database))return reject(400,'migrationTarget');
    if(typeof password!=='string' || !password || Buffer.byteLength(password)>72 ||
        confirmation!==database || typeof plan!=='string' || !/^[a-f0-9]{64}$/.test(plan) || acknowledge!=='1') {
        return reject(400,'migrationConfirmation');
    }
    const [[account]]=await db.execute("SELECT password_hash FROM users WHERE id=? AND role='admin' AND status='active'",[res.locals.admin.id]);
    if(!account || !await verifyPassword(password,account.password_hash))return reject(403,'backupPassword');
    try {
        const job=await jobs.start({database,plan,actor:res.locals.admin});
        if(json)return res.status(202).json({id:job.id,database});
        return res.redirect(303,'/admin/system/migrations?'+new URLSearchParams({job:job.id}));
    }catch(error){
        if(!error.key)throw error;
        if(error.status===503 || error.key==='migrationExecutionFailed')logError('DATABASE_MIGRATION',error);
        if(json)return reject(error.status||409,error.key);
        return render(req,res.status(error.status||409),{key:error.key,file:error.file,statement:error.statement,code:error.code});
    }
}

async function progress(req,res) {
    res.set('Cache-Control','private, no-store');
    if(!canApply(res))return res.sendStatus(403);
    const {database:requested,id}=req.query;
    const database=await connectedDatabase();
    if(!migrations.targetAllowed(database)||(requested!==undefined&&requested!==database)||
        (id!==undefined&&(typeof id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))))return res.sendStatus(400);
    return res.json({job:jobs.publicJob(await jobs.latest(database,id),res.locals.tr)});
}

module.exports={page:(req,res)=>render(req,res),apply,progress,eventLabels};

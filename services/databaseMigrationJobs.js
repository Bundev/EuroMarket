const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const migrations=require('./databaseMigrations');
const backups=require('./databaseBackup');
const logError=require('./logError');

const worker=path.resolve(__dirname,'../scripts/migrate-worker.js');
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const filename=/^\d{3,6}_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;
const phaseKeys={connect:'migrationPhaseConnect',inspect:'migrationPhaseInspect',backup:'migrationPhaseBackup',
    apply:'migrationPhaseApply',verify:'migrationPhaseVerify',finish:'migrationPhaseFinish'};
const active=job=>job&&['queued','running'].includes(job.status);
const failureKeys=new Set(['migrationBusy','migrationTarget','migrationCredentials','migrationAccess','migrationConfirmation',
    'migrationPlanChanged','migrationBaselineRequired','migrationBlocked','migrationSqlMode','migrationBackupFailed',
    'migrationExecutionFailed','migrationFilesInvalid','migrationInterrupted','migrationWorkerStart','migrationStructureFailed']);
const problem=(key,status=409)=>Object.assign(new Error(key),{key,status});
const jobFile=(root,id)=>path.join(root,'migration-job-'+id+'.json');
const pointer=(root,database)=>path.join(root,'migration-job-latest-'+database+'.json');

async function read(file) {
    try {
        if(!(await fs.lstat(file)).isFile())throw problem('backupStorage',503);
        return JSON.parse(await fs.readFile(file,'utf8'));
    } catch(error) {
        if(error.code==='ENOENT')return null;
        throw error;
    }
}

async function get(root,database,id) {
    if(!uuid.test(id||''))return null;
    const job=await read(jobFile(root,id));
    return job?.id===id&&job.database===database ? job : null;
}

async function latestRecord(root,database) {
    return get(root,database,(await read(pointer(root,database)))?.id);
}

async function withJobLock(database,wait,work) {
    return migrations.withTarget(database,async connection=>{
        const key='euromarket-migration-job:'+database;
        const [[row]]=await connection.execute('SELECT GET_LOCK(?,?) AS owned',[key,wait]);
        if(Number(row.owned)!==1)throw problem('migrationBusy');
        try {return await work(connection);}
        finally {
            try {await connection.execute('SELECT RELEASE_LOCK(?)',[key]);}
            catch {connection.destroy();}
        }
    });
}

function diagnostic(error) {
    const result={key:failureKeys.has(error?.key)?error.key:'migrationExecutionFailed'};
    if(typeof error?.file==='string'&&filename.test(error.file))result.file=error.file;
    if(Number.isSafeInteger(error?.statement)&&error.statement>0)result.statement=error.statement;
    if(typeof error?.code==='string'&&/^(?:ER_[A-Z0-9_]{1,60}|E[A-Z0-9]{2,20}|MIGRATION_[A-Z_]+|backup[A-Z][A-Za-z]+)$/.test(error.code))result.code=error.code;
    if(uuid.test(error?.backupId||''))result.backupId=error.backupId;
    const detail=backups.safeDetail(error?.backupDetail);
    if(detail){
        result.backupStage=detail.stage;
        result.code=detail.code||result.code;
        result.exitCode=detail.exitCode;
    }
    return result;
}

async function update(root,job,change,entry) {
    const at=new Date().toISOString();
    Object.assign(job,change,{updated:at});
    if(entry)job.entries=[...job.entries,{at,...entry}].slice(-100);
    await backups.atomicJson(jobFile(root,job.id),job);
    return job;
}

async function reconcile(root,job,connection) {
    if(!active(job))return job;
    if(job.status==='queued'&&Date.now()-Date.parse(job.created)<30000)return job;
    const state=await migrations.inspect(connection,undefined,job.database);
    if(state.busy)return job;
    const owned=state.items.filter(item=>item.saved?.batch_id===job.id);
    const applied=owned.filter(item=>item.status==='applied'&&!item.missing.length).map(item=>item.filename);
    const unfinished=owned.find(item=>item.status!=='applied'||item.missing.length);
    const complete=job.expected?.length&&job.expected.every(file=>applied.includes(file));
    if(complete)return update(root,job,{status:'done',phase:'finish',progress:100,applied},
        {phase:'finish',key:'migrationCompletedEvent'});
    const error=diagnostic({key:'migrationInterrupted',file:unfinished?.filename,code:unfinished?.saved?.error_code,statement:unfinished?.saved?.error_statement});
    return update(root,job,{status:'interrupted',error,applied},{phase:job.phase,...error});
}

async function latest(database,id) {
    if(!migrations.targetAllowed(database))throw problem('migrationTarget',400);
    const root=await backups.storage();
    const job=id ? await get(root,database,id) : await latestRecord(root,database);
    if(!active(job)||job.status==='queued'&&Date.now()-Date.parse(job.created)<30000)return job;
    try {
        return await withJobLock(database,0,async connection=>{
            const current=await get(root,database,job.id);
            return current ? reconcile(root,current,connection) : null;
        });
    } catch(error) {
        if(error.key==='migrationBusy')return get(root,database,job.id);
        throw error;
    }
}

async function start({database,plan,actor}) {
    const root=await backups.storage();
    return withJobLock(database,0,async connection=>{
        const previous=await latestRecord(root,database);
        if(active(previous)&&active(await reconcile(root,previous,connection)))throw problem('migrationBusy');
        const state=await migrations.inspect(connection,undefined,database);
        if(state.busy)throw problem('migrationBusy');
        if(state.plan!==plan)throw problem('migrationPlanChanged');
        if(!state.initialized)throw problem('migrationBaselineRequired');
        if(state.blocked)throw problem('migrationBlocked');
        const created=new Date().toISOString();
        const job={id:randomUUID(),database,plan,actor:{id:actor.id,name:actor.name},status:'queued',
            phase:'connect',progress:0,created,updated:created,entries:[{at:created,phase:'connect'}]};
        await backups.atomicJson(jobFile(root,job.id),job);
        await backups.atomicJson(pointer(root,database),{id:job.id});
        try {
            const child=spawn(process.execPath,[worker,database,job.id],{detached:true,stdio:'ignore',windowsHide:true});
            await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
            child.unref();
        } catch(error) {
            const details=diagnostic({key:'migrationWorkerStart',code:error.code});
            await update(root,job,{status:'failed',error:details},{phase:'connect',...details});
        }
        return job;
    });
}

async function run(database,id) {
    if(!migrations.targetAllowed(database)||!uuid.test(id||''))return;
    const root=await backups.storage();
    try {
        await withJobLock(database,10,async ()=>{
            const job=await latestRecord(root,database);
            if(job?.id!==id||job.status!=='queued')return;
            await update(root,job,{status:'running',workerPid:process.pid});
            async function onProgress(phase,details={}) {
                const progress={connect:5,inspect:12,backup:25,apply:45,verify:92,finish:99}[phase];
                const change={phase,progress};
                if(phase==='backup'&&details.expected)change.expected=details.expected;
                if(phase==='apply'&&details.total)change.progress+=Math.floor(44*details.completed/details.total);
                if(details.backupId)change.backupId=details.backupId;
                const entry={phase,...(details.file?{file:details.file}:{})};
                await update(root,job,change,entry);
            }
            try {
                const result=await migrations.apply({database,confirm:database,plan:job.plan,actor:job.actor,batchId:job.id,onProgress});
                await update(root,job,{status:'done',phase:'finish',progress:100,applied:result.applied},
                    {phase:'finish',key:'migrationCompletedEvent'});
            } catch(error) {
                const details=diagnostic(error);
                await update(root,job,{status:'failed',error:details,applied:error.applied||[]},{phase:job.phase,...details});
                logError('DATABASE_MIGRATION_JOB_FAILED',error,{jobId:job.id,database,...details});
            }
        });
    } catch(error) {
        logError('DATABASE_MIGRATION_WORKER',error,{jobId:id,database});
        if(error.key==='migrationBusy')return;
        // Connection failures before the worker claims the job cannot have executed SQL.
        const queued=await get(root,database,id);
        if(queued?.status==='queued'){
            const details=diagnostic(error);
            await update(root,queued,{status:'failed',error:details},{phase:'connect',...details});
        }
    }
}

function publicJob(job,tr) {
    if(!job)return null;
    const label=entry=>{
        const key=entry.key||phaseKeys[entry.phase];
        if(!entry.backupStage)return tr(key);
        const detail='backupFailure'+entry.backupStage[0].toUpperCase()+entry.backupStage.slice(1);
        const reason=tr(detail);
        return reason===detail ? tr(key) : tr(key)+' '+reason;
    };
    return {id:job.id,database:job.database,status:job.status,active:active(job),progress:job.progress,
        phase:label(job.error||(job.status==='done'?{key:'migrationCompletedEvent'}:{phase:job.phase})),
        backupId:job.backupId||job.error?.backupId,
        entries:job.entries.map(entry=>({at:entry.at,message:label(entry),file:entry.file,code:entry.code,statement:entry.statement,exitCode:entry.exitCode}))};
}

module.exports={start,latest,run,publicJob,active};

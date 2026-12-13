const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const mysql = require('mysql2/promise');
const db = require('../config/db');
const backups = require('./databaseBackup');
const files = require('./migrationFiles');
const { checksum } = require('./migrationSql');

const ledgerSql = path.resolve(__dirname,'../database/migration-ledger.sql');
const errors = new Set(['backupStorage','backupEngine','backupSpace','backupFailed','backupCorrupt','backupBusy','backupDatabase']);
const invalid = (key,status=409,details={}) => Object.assign(new Error(key),{key,status,...details});
const date = column => `DATE_FORMAT(${column},'%Y-%m-%dT%H:%i:%s.%fZ')`;
const logActions = ['migration_baseline','migration_backup','migration_backup_failed','migration_started','migration_completed','migration_failed'];
const credentials = {user:process.env.DB_MIGRATION_USER,password:process.env.DB_MIGRATION_PASSWORD};
const dedicatedConfigured=Boolean(credentials.user || credentials.password);
const primary=process.env.DB_NAME;
const targetNames=['euromarket_test','euromarket'];
const dedicated=Boolean(credentials.user && credentials.password && credentials.user.toLowerCase()!=='root');
const pools=new Map();
const webEnabled=()=>dedicated || (!dedicatedConfigured && primary==='euromarket_test' && process.env.DB_USER?.toLowerCase()!=='root');
const close=()=>Promise.all([...pools.values()].map(pool=>pool.end()));
const targetAllowed=name=>targetNames.includes(name) && (name===primary || (primary==='euromarket' && name==='euromarket_test' && dedicated));

function poolFor(name) {
    if(!targetAllowed(name))throw invalid('migrationTarget',400);
    if(!dedicated){
        if(dedicatedConfigured||process.env.DB_USER?.toLowerCase()==='root')throw invalid('migrationCredentials');
        return db;
    }
    if(!pools.has(name)){
        const pool=mysql.createPool({
            host:process.env.DB_HOST,port:Number(process.env.DB_PORT||3306),database:name,...credentials,connectionLimit:4,queueLimit:16
        });
        require('./performanceMetrics').observePool(pool,'migration:'+name);
        pools.set(name,pool);
    }
    return pools.get(name);
}

async function withTarget(name,work,{readOnly=false}={}) {
    if(!targetAllowed(name)||(readOnly&&name!==primary))throw invalid('migrationTarget',400);
    const pool=readOnly?db:poolFor(name);
    const connection=await pool.getConnection();
    try {
        await target(connection,name);
        return await work(connection);
    } finally {connection.release();}
}

async function availableTargets({readOnly=false}={}) {
    const names=readOnly?[primary].filter(targetAllowed):targetNames.filter(targetAllowed);
    const missing=new Set(['ER_BAD_DB_ERROR','ER_DBACCESS_DENIED_ERROR','ER_ACCESS_DENIED_ERROR']);
    const verified=await Promise.all(names.map(async name=>{
        try {return await withTarget(name,()=>name,{readOnly});}
        catch(error){
            if(missing.has(error.code)||error.key==='migrationTarget')return null;
            throw error;
        }
    }));
    return verified.filter(Boolean);
}

function safeCode(error) {
    if(errors.has(error?.key))return error.key;
    return typeof error?.code==='string' && /^(?:ER_[A-Z0-9_]+|E[A-Z0-9_]+)$/.test(error.code) ? error.code.slice(0,64) : 'MIGRATION_ERROR';
}

async function target(connection,expected=primary) {
    const [[row]]=await connection.query('SELECT DATABASE() AS name, VERSION() AS version');
    if(!targetAllowed(expected) || row?.name!==expected || !/MariaDB/i.test(row.version)) {
        throw invalid('migrationTarget');
    }
    return row.name;
}

async function structure(connection) {
    const [rows]=await connection.query(`SELECT CONCAT('table:',TABLE_NAME) AS object_key FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
        UNION ALL SELECT CONCAT('column:',TABLE_NAME,'.',COLUMN_NAME) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
        UNION ALL SELECT DISTINCT CONCAT('index:',TABLE_NAME,'.',INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()
        UNION ALL SELECT CONCAT('trigger:',TRIGGER_NAME) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()
        UNION ALL SELECT 'proof:price_history_binary_currency' FROM information_schema.TRIGGERS
            WHERE TRIGGER_SCHEMA=DATABASE() AND TRIGGER_NAME='trg_listing_price_history'
              AND ACTION_STATEMENT LIKE '%CAST(last_currency AS BINARY)%'`);
    const objects=new Set(rows.map(row=>row.object_key.toLowerCase()));
    for(const table of ['market_locale_settings','seo_sitemap_state','referral_settings','catalog_analytics_state']){
        if(objects.has('table:'+table)){
            const [seed]=await connection.query('SELECT id FROM ?? WHERE id=1',[table]);
            if(seed.length)objects.add('seed:'+table);
        }
    }
    return objects;
}

async function inspect(connection=db,dir=files.directory,expected=primary) {
    const database=await target(connection,expected);
    const [inventory,objects]=await Promise.all([files.read(dir),structure(connection)]);
    const [recorded]=objects.has('table:schema_migrations')?await connection.query(
        `SELECT version,filename,checksum,status,${date('started_at')} AS started_at,${date('applied_at')} AS applied_at,
            execution_ms,backup_id,batch_id,error_code,error_statement
        FROM schema_migrations ORDER BY version`):[[]];
    const [[lock]]=await connection.execute('SELECT IS_FREE_LOCK(?) AS free',['euromarket-backup:'+database]);
    const ledger=new Map(recorded.map(row=>[row.filename,row]));
    const highest=recorded.reduce((maximum,row)=>Math.max(maximum,row.version),0);
    const earlierObjects=new Set();
    const items=inventory.map(file=>{
        const saved=ledger.get(file.filename);
        ledger.delete(file.filename);
        const unique=file.artifacts.filter(name=>!earlierObjects.has(name));
        for(const name of file.artifacts) earlierObjects.add(name);
        const present=unique.filter(name=>objects.has(name));
        const missing=file.artifacts.filter(name=>!objects.has(name));
        let status='pending';
        if(saved) {
            if(saved.checksum!==file.checksum || saved.version!==file.version) status='changed';
            else if(saved.status==='running' && Number(lock.free)===1) status='interrupted';
            else status=saved.status;
        } else if(!file.statements?.length) status='invalid';
        else if(file.version<=highest) status='out_of_order';
        else if(present.length) status=missing.length?'partial':'untracked';
        return {...file, saved, status, missing};
    });
    for(const row of ledger.values())items.push({filename:row.filename,version:row.version,checksum:row.checksum,saved:row,status:'missing',missing:[]});
    const blocked=items.some(item=>!['pending','baseline','applied'].includes(item.status));
    const initialized=recorded.length>0;
    const pending=items.filter(item=>item.status==='pending');
    const plan=checksum(JSON.stringify([database,items.map(item=>[item.filename,item.checksum,item.status])]));
    return {database,objects,items,initialized,blocked,pending,plan,busy:Number(lock.free)!==1};
}

function publicStatus(state) {
    return {
        database:state.database,initialized:state.initialized,blocked:state.blocked,busy:state.busy,plan:state.plan,
        pending:state.pending.length,
        items:state.items.map(({filename,version,checksum,status,saved,missing})=>({filename,version,checksum,status,saved,missing}))
    };
}

async function audit(connection,actor,action,details) {
    const [[row]]=await connection.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_logs'");
    if(!Number(row.n))return;
    await connection.execute(`INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state)
        VALUES (?,?,?,?,0,?,'{}',?)`,
    [actor?.id??null,actor?.name??'EuroMarket CLI',randomUUID(),action,action,JSON.stringify(actor?.origin ? {...details,actorOrigin:actor.origin} : details)]);
}

async function history(connection=db) {
    const [[state]]=await connection.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_logs'");
    if(!Number(state.n))return [];
    const [rows]=await connection.query(`SELECT admin_name,action,UNIX_TIMESTAMP(created_at)*1000 AS timestamp_ms,after_state FROM admin_logs
        WHERE action IN (?) ORDER BY id DESC LIMIT 20`,[logActions]);
    return rows.map(row=>{
        let details={};
        try {details=JSON.parse(row.after_state);} catch { /* Older malformed entries have no detail. */ }
        return {actor:row.admin_name,action:row.action,at:new Date(Number(row.timestamp_ms)).toISOString(),details};
    });
}

async function locked(work,database=primary) {
    let connection;
    try {connection=await backups.lock(poolFor(database),database);}
    catch(error){
        if(error.key==='backupBusy')throw invalid('migrationBusy');
        if(error.key==='backupDatabase'||error.code==='ER_BAD_DB_ERROR')throw invalid('migrationTarget');
        if(error.code==='ER_ACCESS_DENIED_ERROR' || error.code==='ER_DBACCESS_DENIED_ERROR')throw invalid('migrationCredentials');
        throw error;
    }
    try{
        await target(connection,database);
        return await work(connection);
    } finally {
        try { await connection.rollback(); }
        catch { connection.destroy(); connection=null; }
        if(connection)await backups.unlock(connection,{discard:true,targetDatabase:database});
    }
}

async function safetyCopy(connection,actor,batch,database=primary) {
    let backup;
    try { backup=await backups.forMigration(connection,actor,dedicated?credentials:undefined,database); }
    catch(error) {
        const code=safeCode(error), backupDetail=backups.safeDetail(error.detail);
        await audit(connection,actor,'migration_backup_failed',{batch,error:code,backupId:error.backupId}).catch(()=>{});
        throw invalid('migrationBackupFailed',503,{code,backupId:error.backupId,backupDetail});
    }
    await audit(connection,actor,'migration_backup',{batch,backupId:backup.id,file:backup.file,sha256:backup.sha256});
    return backup;
}

async function checkActor(connection,actor,database) {
    if(!actor?.id)return;
    if(!webEnabled())throw invalid('migrationAccess',403);
    const authority=database===primary?connection:db;
    const [[row]]=await authority.execute("SELECT id FROM users WHERE id=? AND status='active' AND role='admin'",[actor.id]);
    if(!row || !require('./databaseBackupAccess').allowedAdminIds().has(String(actor.id)))throw invalid('migrationAccess',403);
}

async function assertUnchanged(state,dir) {
    const current=await files.read(dir);
    const expected=state.items.map(item=>[item.filename,item.checksum]);
    if(JSON.stringify(current.map(item=>[item.filename,item.checksum]))!==JSON.stringify(expected))throw invalid('migrationPlanChanged');
}

async function apply({confirm,plan,actor,database=primary,dir=files.directory,batchId,onProgress=()=>{}}={}) {
    if(database!==primary&&!actor?.id)throw invalid('migrationTarget',400);
    const auditActor=database===primary||!actor ? actor : {name:actor.name,origin:{database:primary,id:actor.id}};
    await onProgress('connect');
    return locked(async connection=>{
        await onProgress('inspect');
        const state=await inspect(connection,dir,database);
        if(confirm!==state.database)throw invalid('migrationConfirmation',400);
        await checkActor(connection,actor,database);
        if(plan && plan!==state.plan)throw invalid('migrationPlanChanged');
        if(!state.initialized)throw invalid('migrationBaselineRequired');
        if(state.blocked)throw invalid('migrationBlocked');
        if(!state.pending.length)return {applied:[]};
        const [[mode]]=await connection.query('SELECT @@SESSION.sql_mode AS sql_mode');
        if(mode.sql_mode.split(',').some(value=>['NO_BACKSLASH_ESCAPES','ANSI_QUOTES'].includes(value)))throw invalid('migrationSqlMode');
        const batch=batchId||randomUUID();
        await onProgress('backup',{expected:state.pending.map(item=>item.filename)});
        const backup=await safetyCopy(connection,auditActor,batch,database);
        await assertUnchanged(state,dir);
        await checkActor(connection,actor,database);
        await audit(connection,auditActor,'migration_started',{batch,backupId:backup.id,count:state.pending.length});
        const applied=[];
        const total=state.pending.length;
        for(const item of state.pending) {
            await onProgress('apply',{file:item.filename,completed:applied.length,total,backupId:backup.id});
            const begin=performance.now();
            await connection.execute(`INSERT INTO schema_migrations
                (version,filename,checksum,status,started_at,batch_id,backup_id) VALUES (?,?,?,'running',UTC_TIMESTAMP(3),?,?)`,
            [item.version,item.filename,item.checksum,batch,backup.id]);
            let statement=0;
            try{
                for(const sql of item.statements){statement++;await connection.query(sql);}
                await connection.commit();
                if(item.artifacts.length){
                    const actual=await structure(connection);
                    if(item.artifacts.some(artifact=>!actual.has(artifact)))throw Object.assign(new Error('migrationStructureFailed'),{code:'MIGRATION_STRUCTURE_MISMATCH'});
                }
                await connection.execute(`UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),execution_ms=?
                    WHERE filename=? AND status='running'`,[Math.round(performance.now()-begin),item.filename]);
                applied.push(item.filename);
            }catch(error){
                const code=safeCode(error);
                try {
                    // Explicitly roll back any open DML transaction. Committed DDL stays in place.
                    await connection.rollback();
                    await connection.execute(`UPDATE schema_migrations SET status='failed',execution_ms=?,error_code=?,error_statement=?
                        WHERE filename=? AND status='running'`,[Math.round(performance.now()-begin),code,statement||null,item.filename]);
                    await audit(connection,auditActor,'migration_failed',{batch,backupId:backup.id,file:item.filename,error:code,statement});
                }catch(logError){require('./logError')('MIGRATION_FAILURE_LOG',logError);}
                throw invalid('migrationExecutionFailed',409,{file:item.filename,code,statement,backupId:backup.id,applied});
            }
        }
        await onProgress('verify',{count:applied.length});
        const [[verified]]=await connection.execute("SELECT COUNT(*) AS n FROM schema_migrations WHERE batch_id=? AND status='applied'",[batch]);
        if(Number(verified.n)!==applied.length)throw invalid('migrationStructureFailed',409,{backupId:backup.id,applied});
        await audit(connection,auditActor,'migration_completed',{batch,backupId:backup.id,count:applied.length});
        await onProgress('finish');
        return {applied, backup};
    },database);
}

async function baseline({through,confirm,dir=files.directory}={}) {
    return locked(async connection=>{
        const state=await inspect(connection,dir);
        if(confirm!==state.database)throw invalid('migrationConfirmation',400);
        if(state.initialized)throw invalid('migrationAlreadyInitialized');
        const boundary=state.items.find(item=>item.filename===through || String(item.version).padStart(3,'0')===through);
        if(!boundary)throw invalid('migrationInvalidBaseline',400);
        const adopted=state.items.filter(item=>item.version<=boundary.version);
        const later=state.items.filter(item=>item.version>boundary.version);
        const incomplete=adopted.find(item=>!item.statements?.length || item.missing.length);
        if(incomplete)throw invalid('migrationBaselineEvidence',409,{file:incomplete.filename});
        const conflict=later.find(item=>item.status==='untracked' || item.status==='partial');
        if(conflict)throw invalid('migrationBaselineEvidence',409,{file:conflict.filename});
        if(!['users','listings','countries','categories'].every(name=>state.objects.has('table:'+name)))throw invalid('migrationBaselineEvidence');
        const batch=randomUUID();
        const backup=await safetyCopy(connection,null,batch);
        await assertUnchanged(state,dir);
        await connection.query(await fs.readFile(ledgerSql,'utf8'));
        await connection.beginTransaction();
        try {
            for(const item of adopted)await connection.execute(`INSERT INTO schema_migrations
                (version,filename,checksum,status,started_at,batch_id,backup_id) VALUES (?,?,?,'baseline',UTC_TIMESTAMP(3),?,?)`,
            [item.version,item.filename,item.checksum,batch,backup.id]);
            await audit(connection,null,'migration_baseline',{batch,backupId:backup.id,file:boundary.filename,count:adopted.length});
            await connection.commit();
        }catch(error){await connection.rollback();throw error;}
        return {adopted:adopted.map(item=>item.filename),backup};
    });
}

async function backupNow({confirm}={}) {
    return locked(async connection=>{
        if(confirm!==await target(connection))throw invalid('migrationConfirmation',400);
        return safetyCopy(connection,null,randomUUID());
    });
}

module.exports={inspect,publicStatus,apply,baseline,backupNow,history,webEnabled,close,availableTargets,withTarget,targetAllowed};

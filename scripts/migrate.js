const { parseArgs } = require('node:util');

async function main() {
    const [command,...args]=process.argv.slice(2);
    if(command==='create') {
        if(args.length!==1)throw new Error('Usage: npm run migrate:create -- migration_name');
        const filename=await require('../services/migrationFiles').create(args[0]);
        console.log('database/migrations/'+filename);
        return;
    }
    if(!['apply','status','backup'].includes(command))throw new Error('Choose apply, status, backup or create');
    const {values}=parseArgs({args,options:command==='status'?{json:{type:'boolean'}}:{
        confirm:{type:'string'},...(command==='apply'?{'baseline-through':{type:'string'},plan:{type:'string'}}:{})
    }});
    if(values.plan && !/^[a-f0-9]{64}$/.test(values.plan))throw new Error('Invalid plan checksum');
    if(values.plan && values['baseline-through'])throw new Error('Choose a baseline or an apply plan');
    if(process.env.NODE_ENV!=='test')require('dotenv').config({quiet:true});
    if(command!=='status' && (!values.confirm || values.confirm!==process.env.DB_NAME ||
        !['euromarket','euromarket_test'].includes(values.confirm))) throw new Error('Confirm the configured target with --confirm <database>');
    if(command!=='status' && !require('../config/windowsBackups')({cli:true}))throw new Error('migrationBackupFailed');
    const migrations=require('../services/databaseMigrations');
    const db=require('../config/db');
    try {
        if(command==='status'){
            const view=migrations.publicStatus(await migrations.inspect());
            if(values.json)console.log(JSON.stringify(view,null,2));
            else {
                console.log('Database: '+view.database);
                if(!view.initialized)console.log('Review the existing schema and explicitly record its baseline before applying files.');
                console.table(view.items.map(item=>({file:item.filename,status:item.status,checksum:item.checksum,
                    applied:item.saved?.applied_at||'',baseline:item.saved?.status==='baseline'?item.saved.started_at:'',
                    duration_ms:item.saved?.execution_ms??'',error:item.saved?.error_code||'',statement:item.saved?.error_statement??''})));
                console.log('Plan: '+view.plan);
            }
            if(view.initialized && view.blocked)process.exitCode=1;
            return;
        }
        const result=command==='backup'?{backup:await migrations.backupNow(values)}:values['baseline-through']?
            await migrations.baseline({confirm:values.confirm,through:values['baseline-through']}):await migrations.apply(values);
        if(result.adopted)console.log('Recorded baseline: '+result.adopted.join(', '));
        if(result.applied)console.log(result.applied.length?'Applied: '+result.applied.join(', '):'No pending migrations');
        if(result.backup)console.log('Backup: '+result.backup.file+' ('+result.backup.sha256+')');
    }finally{await Promise.all([migrations.close(),db.end()]);}
}

main().catch(error=>{
    const code=error.key || (typeof error.code==='string' && /^E[A-Z0-9_]+$/.test(error.code) ? error.code : undefined);
    const message=code || (/^(Usage:|Choose |Confirm |Invalid plan checksum|migration[A-Za-z]+$)/.test(error.message)?error.message:'Migration command failed');
    console.error(message,[error.file,error.statement&&'statement '+error.statement,error.backupId&&'backup '+error.backupId,
        code!==error.code&&/^[A-Z0-9_]+$/.test(error.code||'')?error.code:null].filter(Boolean).join(' · '));
    process.exitCode=1;
});

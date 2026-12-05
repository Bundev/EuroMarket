const db=require('../config/db');
const migrations=require('../services/databaseMigrations');

async function main() {
    try {await require('../services/databaseMigrationJobs').run(process.argv[2],process.argv[3]);}
    finally {await Promise.allSettled([migrations.close(),db.end()]);}
}

main().catch(error=>{
    require('../services/logError')('DATABASE_MIGRATION_WORKER',error);
    process.exitCode=1;
});

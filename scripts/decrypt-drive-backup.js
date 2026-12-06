const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {decrypt}=require('../services/backupDriveCrypto');

async function main() {
    const [source,output]=process.argv.slice(2);
    const hex=process.env.DB_BACKUP_DRIVE_ARCHIVE_KEY;
    if(!source || !output || !/^[a-f0-9]{64}$/i.test(hex || ''))throw new Error('Provide input, output and the archive key in the environment');
    const target=path.resolve(output);
    const temporary=path.join(path.dirname(target),'.drive-decrypt-'+randomUUID()+'.part');
    try{
        await decrypt(path.resolve(source),temporary,Buffer.from(hex,'hex'));
        await fs.link(temporary,target);
        console.log('Archive authenticated and written.');
    }finally{await fs.unlink(temporary).catch(()=>{});}
}

main().catch(()=>{console.error('Decryption failed or the destination already exists.');process.exitCode=1;});

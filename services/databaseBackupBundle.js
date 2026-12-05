const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const withUserFileLock = require('./userFileLock');
const { childProcess, ensureRunning, errorDetail, failure } = require('./databaseBackupProcess');
const root = path.resolve(__dirname,'..');
const fail = key => Object.assign(new Error(key),{key});

const sources = {
    'listing-images':path.resolve(process.env.LISTING_IMAGE_STORAGE_ROOT || path.join(root,'.storage'),'listing-images'),
    'legacy-listings':path.join(root,'public/uploads/listings'),
    'carrier-logos':path.join(root,'public/images/carriers')
};

async function copy(source,destination,signal) {
    const before = await fs.lstat(source,{bigint:true});
    if (!before.isFile() || path.relative(path.dirname(source),await fs.realpath(source))!==path.basename(source)) {
        throw fail('backupCorrupt');
    }
    const hash = createHash('sha256');
    await pipeline(createReadStream(source),new Transform({
        transform(chunk,encoding,done){hash.update(chunk);done(null,chunk);}
    }),createWriteStream(destination,{flags:'wx',mode:0o600}),{signal});
    const after=await fs.lstat(source,{bigint:true});
    if(before.ino!==after.ino||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs){
        throw fail('backupCorrupt');
    }
    return hash.digest('hex');
}

async function digest(file,signal) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file,{signal})) hash.update(chunk);
    return hash.digest('hex');
}

async function sourcesFor(connection) {
    const [links]=await connection.query('SELECT DISTINCT image_path FROM listing_images ORDER BY image_path');
    const [logos]=await connection.query('SELECT DISTINCT logo_file FROM delivery_carriers WHERE logo_file IS NOT NULL ORDER BY logo_file');
    const entries=[];
    for(const {image_path:filename} of links){
        const match=/^\/uploads\/listings\/([a-zA-Z0-9_-]+\.(?:webp|jpe?g|png|gif))$/i.exec(filename);
        if(!match)throw fail('backupCorrupt');
        const name=match[1];
        const group=await fs.lstat(path.join(sources['listing-images'],name)).then(()=> 'listing-images',e=>{
            if(e.code==='ENOENT')return 'legacy-listings';
            throw e;
        });
        entries.push([group,name]);
    }
    for(const {logo_file:name} of logos){
        if(!name)continue;
        if(!/^[a-f0-9]{32}\.webp$/.test(name))throw fail('backupCorrupt');
        entries.push(['carrier-logos',name]);
    }
    return entries;
}

const stagePath=(directory,id)=>path.join(directory,'.bundle-'+id);

async function removeStage(directory,id) {
    if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))throw fail('backupStorage');
    const stage=stagePath(directory,id);
    const stat=await fs.lstat(stage).catch(cause=>{if(cause.code!=='ENOENT')throw cause;});
    if(!stat)return;
    if(!stat.isDirectory() || path.relative(stage,await fs.realpath(stage))!=='')throw fail('backupStorage');
    await fs.rm(stage,{recursive:true});
}

async function build(connection,directory,item,dump,disk,signal) {
    ensureRunning(signal);
    const stage=stagePath(directory,item.id);
    await fs.mkdir(stage,{mode:0o700});
    let phase='files';
    const temporary=path.join(directory,item.id+'.zip.part');
    try{
        const checksums={};
        let count=0;
        let schema;
        // File writers hold the same lock through the database commit and file cleanup.
        // Other InnoDB writes continue while the dump takes its transaction snapshot.
        await withUserFileLock(async()=>{
            const entries=await sourcesFor(connection);
            await fs.mkdir(path.join(stage,'files'));
            const [columns]=await connection.query(
                'SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() ORDER BY TABLE_NAME,ORDINAL_POSITION'
            );
            schema=createHash('sha256').update(JSON.stringify(columns)).digest('hex');
            let available=await disk(directory);
            for(const [group,name] of entries){
                ensureRunning(signal);
                const input=path.join(sources[group],name);
                const size=(await fs.lstat(input)).size;
                available-=size*2;
                if(available<32*1024**2)throw fail('backupSpace');
                const relative='files/'+group+'/'+name;
                const target=path.join(stage,relative);
                await fs.mkdir(path.dirname(target),{recursive:true});
                checksums[relative]=await copy(input,target,signal);
                count++;
            }
            if(item.kind==='full'){
                const dbDir=path.join(stage,'database');
                await fs.mkdir(dbDir);
                const sql=await dump(connection,dbDir,{...item,file:'database.sql.gz'},undefined,signal);
                checksums['database/database.sql.gz']=sql.sha256;
            }
        },connection);
        ensureRunning(signal);
        phase='archive';
        const manifest={format:1,kind:item.kind,createdAt:item.started,applicationVersion:require('../package.json').version,
            schemaFingerprint:schema,fileCount:count,archiveBytes:'00000000000000000000'};
        const manifestPath=path.join(stage,'manifest.json');
        await fs.writeFile(path.join(stage,'checksums.json'),JSON.stringify(checksums),{mode:0o600});
        const names=['manifest.json','checksums.json','files',...(item.kind==='full'?['database']:[])];
        const tar=process.env.DB_BACKUP_BSDTAR_BIN || (process.platform==='win32'?'tar.exe':'bsdtar');
        async function zip() {
            ensureRunning(signal);
            const timeout=AbortSignal.timeout(30*60000);
            const child=childProcess(tar,['-cf',temporary,'--format','zip','--options','zip:compression=store','-C',stage,...names],
                {signal:signal ? AbortSignal.any([signal,timeout]) : timeout});
            const result=await child.closed;
            ensureRunning(signal,timeout);
            if(result.exitCode!==0||result.exitSignal)throw failure('archive',result);
        }
        await fs.writeFile(manifestPath,JSON.stringify(manifest),{mode:0o600});
        await zip();
        const {size}=await fs.stat(temporary);
        manifest.archiveBytes=String(size).padStart(20,'0');
        await fs.writeFile(manifestPath,JSON.stringify(manifest));
        await zip();
        if((await fs.stat(temporary)).size!==size)throw fail('backupCorrupt');
        const sha256=await digest(temporary,signal);
        ensureRunning(signal);
        await fs.link(temporary,path.join(directory,item.file));
        return {size,sha256,fileCount:count,schemaFingerprint:schema};
    }catch(error){
        ensureRunning(signal);
        error.detail=errorDetail(error,phase);
        throw error;
    }
}

module.exports={build,digest,removeStage};

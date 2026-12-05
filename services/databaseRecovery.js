const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { randomUUID, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { Transform, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createGunzip } = require('node:zlib');
const path = require('node:path');
const backup = require('./databaseBackup');

const uploadLimit = 128 * 1024 ** 2;
const sqlLimit = 1024 ** 3;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const error = (key,status) => Object.assign(new Error(key),{key,status});
const record = (dir,id) => path.join(dir,'recovery-'+id+'.json');
const archive = (dir,id) => path.join(dir,'recovery-'+id+'.archive');
const image = () => process.env.DB_RECOVERY_SANDBOX_IMAGE || '';
const enabled = () => /^mariadb@sha256:[a-f0-9]{64}$/.test(image());

function bounded(limit) {
    let size = 0;
    return new Transform({
        transform(chunk,encoding,done) {
            size += chunk.length;
            done(size > limit ? error('recoverySize',413) : null,chunk);
        }
    });
}

function decode(gzip) {
    return gzip ? [createGunzip(),bounded(sqlLimit)] : [bounded(sqlLimit)];
}

async function inspect(file,gzip) {
    const hash = createHash('sha256');
    const source = createReadStream(file);
    source.on('data',chunk=>hash.update(chunk));
    let bytes = 0;
    const sink = new Writable({
        write(chunk,encoding,done) {
            bytes += chunk.length;
            done(chunk.includes(0) ? error('backupCorrupt',400) : null);
        }
    });
    try { await pipeline(source,...decode(gzip),sink); }
    catch(e) { if(e.key)throw e;throw error('backupCorrupt',400); }
    if (!bytes) throw error('backupCorrupt',400);
    return {bytes,sha256:hash.digest('hex')};
}

async function history(dir,actorId) {
    const names = (await fs.readdir(dir)).filter(name=>name.startsWith('recovery-')&&name.endsWith('.json')&&uuid.test(name.slice(9,-5)));
    const items = await Promise.all(names.map(name=>fs.readFile(path.join(dir,name),'utf8').then(JSON.parse)));
    return items.filter(item=>item.actorId===actorId).sort((a,b)=>b.started.localeCompare(a.started));
}

async function upload(source,name,actorId) {
    if (!/^[^\\/\x00-\x1f]{1,180}\.sql(?:\.gz)?$/i.test(name)) throw error('recoveryFormat',400);
    const dir = await backup.storage();
    const lock = await backup.lock();
    const id = randomUUID();
    const file = archive(dir,id);
    try {
        if (await backup.disk(dir) < uploadLimit * 2) throw error('backupSpace',507);
        if ((await fs.readdir(dir)).filter(name=>/^recovery-.*\.archive$/.test(name)).length >= 8) {
            throw error('recoverySize',413);
        }
        await pipeline(source,bounded(uploadLimit),createWriteStream(file,{flags:'wx',mode:0o600}));
        const gzip = /\.gz$/i.test(name);
        const info = await inspect(file,gzip);
        const item = {id,name,gzip,actorId,...info,started:new Date().toISOString(),status:'recoveryStaged'};
        await backup.atomicJson(record(dir,id),item);
        return item;
    }catch(e){
        await fs.unlink(file).catch(()=>{});
        throw e;
    }finally{await backup.unlock(lock);}
}

// The container receives SQL over stdin only. No credentials, ports or host volumes
// are passed to it. The server inside uses a disposable database on a bounded tmpfs.
const sandbox = `set -eu
mariadb-install-db --user=mysql --datadir=/var/lib/mysql --skip-test-db >/dev/null 2>&1
mariadbd --user=mysql --datadir=/var/lib/mysql --socket=/tmp/recovery.sock --pid-file=/tmp/recovery.pid --skip-networking --skip-log-bin --event-scheduler=OFF --local-infile=0 >/dev/null 2>&1 &
for n in $(seq 1 30); do
    if mariadb-admin --socket=/tmp/recovery.sock ping --silent; then break; fi
    sleep 1
done
mariadb --socket=/tmp/recovery.sock -e "CREATE DATABASE euromarket_test; CREATE USER 'rehearsal'@'localhost'; GRANT ALL ON euromarket_test.* TO 'rehearsal'@'localhost';"
mariadb --socket=/tmp/recovery.sock --binary-mode --local-infile=0 --user=rehearsal euromarket_test
count=$(mariadb --socket=/tmp/recovery.sock --batch --skip-column-names -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='euromarket_test' AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME IN ('users','listings','listing_images','deals','messages','notifications','admin_logs','support_tickets','market_locale_settings')")
test "$count" = 9
`;

async function rehearse(file,gzip,id) {
    const name = 'euromarket-recovery-'+id;
    const cmd = process.env.DB_RECOVERY_DOCKER_BIN || 'docker';
    const child = spawn(cmd,['run','--rm','--pull=never','--name',name,'--network=none','--read-only',
        '--security-opt=no-new-privileges','--cap-drop=ALL','--cap-add=CHOWN','--cap-add=SETGID','--cap-add=SETUID',
        '--memory=1g','--cpus=1','--pids-limit=100','--tmpfs','/var/lib/mysql:rw,noexec,nosuid,nodev,size=2g',
        '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=64m','--entrypoint','/bin/sh','-i',image(),'-c',sandbox],
    {windowsHide:true,stdio:['pipe','ignore','ignore']});
    const exit = new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    const timeout = setTimeout(()=>child.kill(),10*60000).unref();
    try {
        const [code] = await Promise.all([exit,pipeline(createReadStream(file),...decode(gzip),child.stdin)]);
        if (code!==0) throw error('recoveryFailed',409);
    }finally{
        clearTimeout(timeout);
        if (child.exitCode===null) child.kill();
        await exit.catch(()=>{});
        // Killing the CLI does not necessarily stop the container.
        await new Promise(resolve=>{
            const cleanup = spawn(cmd,['rm','--force',name],{windowsHide:true,stdio:'ignore'});
            const timer = setTimeout(()=>cleanup.kill(),15000).unref();
            cleanup.once('error',()=>{clearTimeout(timer);resolve();});
            cleanup.once('close',()=>{clearTimeout(timer);resolve();});
        });
    }
}

async function start(actorId,sourceId,kind) {
    if (!enabled()) throw error('recoveryUnavailable',503);
    if (!uuid.test(sourceId)||!['upload','backup'].includes(kind)) throw error('backupMissing',404);
    const dir = await backup.storage();
    const lock = await backup.lock();
    try {
        const original = kind==='upload'
            ? (await history(dir,actorId)).find(item=>item.id===sourceId&&item.status==='recoveryStaged')
            : await backup.load(dir,sourceId);
        if (!original || (kind==='backup'&&(original.status!=='ready'||(original.kind&&original.kind!=='database')))) throw error('backupMissing',404);
        const gzip = kind==='backup'||original.gzip;
        const file = kind==='backup' ? path.join(dir,original.file) : archive(dir,sourceId);
        const item = {id:randomUUID(),name:original.name||original.file,actorId,started:new Date().toISOString(),status:'recoveryChecking'};
        await backup.atomicJson(record(dir,item.id),item);
        void (async()=>{
            try {
                const checked = await inspect(file,gzip);
                if (checked.sha256!==original.sha256) throw error('backupCorrupt',409);
                item.status='recoveryImporting';
                await backup.atomicJson(record(dir,item.id),item);
                await rehearse(file,gzip,item.id);
                item.status='recoveryPassed';
            }catch(e){
                item.status=e.key==='backupCorrupt'?'backupCorrupt':'recoveryFailed';
            }finally{
                await backup.atomicJson(record(dir,item.id),item).catch(()=>{});
                await backup.unlock(lock);
            }
        })();
        return item;
    }catch(e){await backup.unlock(lock);throw e;}
}

module.exports = {enabled,history,upload,start};

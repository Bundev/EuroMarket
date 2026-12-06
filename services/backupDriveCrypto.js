const {createCipheriv,createDecipheriv,createHash,randomBytes} = require('node:crypto');
const {createReadStream,createWriteStream} = require('node:fs');
const fs = require('node:fs/promises');
const {pipeline} = require('node:stream/promises');
const {Transform} = require('node:stream');

const magic=Buffer.from('EMDRIVE1');
const mode='aes-256-gcm';

function seal(value,key,context) {
    const iv=randomBytes(12);
    const cipher=createCipheriv(mode,key,iv);
    cipher.setAAD(Buffer.from(context));
    const body=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64');
}
function unseal(value,key,context) {
    const data=Buffer.from(value,'base64');
    const decipher=createDecipheriv(mode,key,data.subarray(0,12));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(data.subarray(12,28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString());
}

async function digest(file) {
    const sha256=createHash('sha256'),md5=createHash('md5');
    let bytes=0;
    for await (const chunk of createReadStream(file)) {
        sha256.update(chunk);
        md5.update(chunk);
        bytes+=chunk.length;
    }
    return {sha256:sha256.digest('hex'),md5:md5.digest('hex'),bytes};
}

async function encrypt(source,dest,key,expected,signal) {
    const iv=randomBytes(12);
    const cipher=createCipheriv(mode,key,iv);
    cipher.setAAD(magic);
    const plain=createHash('sha256');
    await fs.writeFile(dest,Buffer.concat([magic,iv]),{flag:'wx',mode:0o600});
    const reader=createReadStream(source);
    await pipeline(reader,new Transform({transform(chunk,_,done){plain.update(chunk);done(null,chunk);}}),
        cipher,createWriteStream(dest,{flags:'a'}),{signal});
    if(plain.digest('hex')!==expected)throw Object.assign(new Error('backupCorrupt'),{key:'backupCorrupt'});
    await fs.appendFile(dest,cipher.getAuthTag());
    return digest(dest);
}

async function decrypt(source,dest,key) {
    const file=await fs.open(source,'r');
    try {
        const {size}=await file.stat();
        if(size<37)throw new Error('Invalid encrypted archive');
        const header=Buffer.alloc(20), tag=Buffer.alloc(16);
        await file.read(header,0,20,0);
        await file.read(tag,0,16,size-16);
        if(!header.subarray(0,8).equals(magic))throw new Error('Invalid encrypted archive');
        const decipher=createDecipheriv(mode,key,header.subarray(8));
        decipher.setAAD(magic);
        decipher.setAuthTag(tag);
        // The caller must only publish the output after GCM authentication succeeds.
        await pipeline(file.createReadStream({start:20,end:size-17,autoClose:false}),decipher,createWriteStream(dest,{flags:'wx',mode:0o600}));
    } finally {await file.close();}
}

module.exports={seal,unseal,encrypt,decrypt,digest};

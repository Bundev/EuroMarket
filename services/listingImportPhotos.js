const fs=require('node:fs/promises');
const {createWriteStream}=require('node:fs');
const {randomUUID,createHash}=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const {Transform,Writable}=require('node:stream');
const path=require('node:path');
const yauzl=require('yauzl');
const sharp=require('sharp');
const images=require('./listingImages');

const limit=200*1024**2;
const root=path.resolve(process.env.LISTING_IMAGE_STORAGE_ROOT || path.join(__dirname,'../.storage'),'listing-imports');
const photoId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const invalid=()=>Object.assign(new Error('listingImportInvalidZip'),{status:400});
const tooLarge=()=>Object.assign(new Error('listingImportZipLimit'),{status:413});
const nameKey=value=>value.normalize('NFC').trim().toLowerCase();
const allowedName=value=>/^[^/\\:\x00-\x1f]{1,180}\.(?:jpe?g|png|webp)$/i.test(value)&&!value.startsWith('.');
let staging=0;

async function directory(id) {
    if(!photoId.test(id))throw invalid();
    const parent=await fs.realpath(root);
    const resolved=await fs.realpath(path.join(parent,id));
    if(path.dirname(resolved)!==parent||path.basename(resolved)!==id)throw invalid();
    return resolved;
}

function bound(maximum) {
    let bytes=0;
    return new Transform({transform(chunk,encoding,done){
        bytes+=chunk.length;
        done(bytes>maximum?tooLarge():null,chunk);
    }});
}

const folderName=value=>/^[^/\\:\x00-\x1f]{1,120}$/.test(value)&&!value.startsWith('.');

async function normalized(folder,name,input,{tolerant,thumbnails}={}) {
    const id=randomUUID();
    let encoded;
    try{encoded=await images.encode(input);}
    catch(error){if(!tolerant)throw invalid();return {id,name,error:'listingImportInvalidZip'};}
    await fs.writeFile(path.join(folder,id+'.webp'),encoded,{flag:'wx',mode:0o600});
    let bytes=encoded.length;
    if(thumbnails){
        const preview=await sharp(encoded).resize({width:180,height:140,fit:'inside',withoutEnlargement:true}).webp({quality:75}).toBuffer();
        await fs.writeFile(path.join(folder,id+'.thumb.webp'),preview,{flag:'wx',mode:0o600});
        bytes+=preview.length;
    }
    return {id,name,bytes,sha256:createHash('sha256').update(encoded).digest('hex')};
}

async function expand(file,folder,{maxBytes=limit,maxFiles=1000,allowFolders=false,tolerant=false,thumbnails=false}={}) {
    const zip=await new Promise((resolve,reject)=>yauzl.open(file,{lazyEntries:true,autoClose:false,strictFileNames:true,validateEntrySizes:true},
        (error,value)=>error?reject(invalid()):resolve(value)));
    const files=[];
    const seen=new Set();
    let bytes=0,outputBytes=0,entries=0;
    try{
        await new Promise((resolve,reject)=>{
            zip.once('error',reject);
            zip.once('end',resolve);
            zip.on('entry',entry=>{
                void (async()=>{
                    const mode=(entry.externalFileAttributes>>>16)&0xf000;
                    const key=nameKey(entry.fileName);
                    const parts=entry.fileName.split('/');
                    if(++entries>maxFiles+100||entry.isEncrypted()||seen.has(key))throw invalid();
                    seen.add(key);
                    if(allowFolders&&parts.length===2&&!parts[1]&&folderName(parts[0])&&(!mode||mode===0x4000)&&!entry.uncompressedSize){
                        zip.readEntry();
                        return;
                    }
                    if(!allowedName(parts.at(-1))||(mode&&mode!==0x8000)||
                        (parts.length>1&&(!allowFolders||parts.length!==2||!folderName(parts[0]))))throw invalid();
                    bytes+=entry.uncompressedSize;
                    if(files.length>=maxFiles||entry.uncompressedSize>images.MAX_FILE_BYTES||bytes>maxBytes)throw tooLarge();
                    const input=await new Promise((accept,deny)=>zip.openReadStream(entry,(error,stream)=>error?deny(error):accept(stream)));
                    const chunks=[];
                    await pipeline(input,bound(images.MAX_FILE_BYTES),new Writable({write(chunk,encoding,done){chunks.push(chunk);done();}}));
                    const staged=await normalized(folder,entry.fileName,Buffer.concat(chunks),{tolerant,thumbnails});
                    outputBytes+=staged.bytes||0;
                    if(outputBytes>maxBytes)throw tooLarge();
                    files.push(staged);
                    zip.readEntry();
                })().catch(reject);
            });
            zip.readEntry();
        });
        if(!files.length)throw invalid();
        return files;
    }finally{zip.close();}
}

async function stage(source,options={}) {
    if(staging>=2)throw Object.assign(new Error('uploadBusy'),{status:503});
    staging++;
    try{return await store(source,options);}
    finally{staging--;}
}

async function store(source,options) {
    await fs.mkdir(root,{recursive:true,mode:0o700});
    const parent=await fs.realpath(root);
    const publicDir=await fs.realpath(path.join(__dirname,'../public'));
    const relative=path.relative(publicDir,parent);
    if(!relative||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep)))throw invalid();
    const space=await fs.statfs(parent,{bigint:true});
    const maxBytes=options.maxBytes||limit;
    if(space.bavail*space.bsize<BigInt(2*maxBytes+32*1024**2))throw Object.assign(new Error('backupSpace'),{status:507});
    const id=randomUUID();
    const folder=path.join(parent,id);
    await fs.mkdir(folder,{mode:0o700});
    const archive=path.join(folder,'source.zip');
    try{
        const files=[];
        if(Array.isArray(source)){
            if(!source.length||source.length>options.maxFiles)throw tooLarge();
            let bytes=0;
            for(const file of source){
                if(!allowedName(file.originalname))throw invalid();
                const staged=await normalized(folder,file.originalname,file.path,options);
                bytes+=staged.bytes||0;
                if(bytes>maxBytes)throw tooLarge();
                files.push(staged);
            }
        }else{
            await pipeline(source,bound(maxBytes),createWriteStream(archive,{flags:'wx',mode:0o600}));
            files.push(...await expand(archive,folder,options));
            await fs.unlink(archive);
        }
        return {id,files};
    }catch(error){
        await fs.rm(folder,{recursive:true,force:true});
        if(error.status)throw error;
        throw invalid();
    }
}

async function filename(staged,id,{thumbnail=false}={}) {
    if(!photoId.test(id))throw invalid();
    const file=path.join(await directory(staged.id),id+(thumbnail?'.thumb.webp':'.webp'));
    if(!(await fs.lstat(file)).isFile())throw invalid();
    return file;
}

async function cleanup(staged) {
    try{await fs.rm(await directory(staged.id),{recursive:true,force:true});}
    catch(error){if(error.code!=='ENOENT')throw error;}
}

module.exports={stage,filename,cleanup,nameKey,limit};

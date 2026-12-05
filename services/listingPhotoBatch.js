const {randomUUID}=require('node:crypto');
const db=require('../config/db');
const transaction=require('../config/transaction');
const {editableStatuses,lockEditable,contentChanged}=require('../models/listingModeration.model');
const {updateEditorPhotos}=require('../models/listing.model');
const images=require('./listingImages');
const staging=require('./listingImportPhotos');
const withFileLock=require('./userFileLock');
const logError=require('./logError');
const {localImage}=require('./seo');

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const modes=['append','replace','empty'];
const error=(key='photoBatchInvalid',status=400)=>Object.assign(new Error(key),{status});
const decode=row=>row&&({...row,payload:typeof row.payload==='string'?JSON.parse(row.payload):row.payload});
let installed=false;

async function detect() {
    const [[row]]=await db.query(`SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
        AND TABLE_NAME IN ('listing_photo_batch_settings','listing_photo_batches','listing_photo_batch_events','listing_import_refs')`);
    installed=Number(row.total)===4;
    return installed;
}
const available=()=>installed;
async function settings(connection=db) {
    if(!installed)return null;
    return (await connection.query('SELECT enabled,max_zip_mib,max_photos,max_daily,max_active FROM listing_photo_batch_settings WHERE id=1'))[0][0];
}

async function listings(userId,ids) {
    if(ids&&!ids.length)return [];
    const [rows]=await db.query(`SELECT l.id,l.title,l.review_version,
        (SELECT r.external_id FROM listing_import_refs r WHERE r.listing_id=l.id AND r.user_id=l.user_id AND r.external_id NOT LIKE 'sha256:%' LIMIT 1) AS sku,
        (SELECT COUNT(*) FROM listing_images i WHERE i.listing_id=l.id) AS photo_count
        FROM listings l WHERE l.user_id=? AND l.status IN (?) AND l.moderation_locked=0
        AND NOT EXISTS(SELECT 1 FROM deals d WHERE d.reserved_listing_id=l.id AND d.status='accepted')
        ${ids?'AND l.id IN (?)':''} ORDER BY l.id LIMIT 10001`,ids?[userId,editableStatuses,ids]:[userId,editableStatuses]);
    if(rows.length>10000)throw error();
    return rows;
}

function assignments(photos,own) {
    const byKey=new Map();
    for(const listing of own){
        for(const key of [String(listing.id),listing.sku].filter(Boolean).map(staging.nameKey)){
            if(!byKey.has(key))byKey.set(key,new Set());
            byKey.get(key).add(listing.id);
        }
    }
    return photos.map(photo=>{
        const [first,last]=photo.name.split('/');
        const base=(last||first).replace(/\.[^.]+$/,'');
        const hints=[...(last?[first]:[]),base];
        for(const match of base.matchAll(/[_-](?=\d+$)/g))hints.push(base.slice(0,match.index));
        const matches=new Set(hints.flatMap(key=>[...(byKey.get(staging.nameKey(key))||[])]));
        return {...photo,target:!photo.error&&matches.size===1?[...matches][0]:null};
    });
}

async function upload(userId,name,source,config) {
    const archive=await staging.stage(source,{maxBytes:config.max_zip_mib*1024**2,maxFiles:config.max_photos,allowFolders:true,tolerant:true,thumbnails:true});
    const id=randomUUID();
    let committed=false;
    try{
        const photos=assignments(archive.files,await listings(userId));
        await transaction(async connection=>{
            const [[owner]]=await connection.execute("SELECT id FROM users WHERE id=? AND status='active' FOR UPDATE",[userId]);
            if(!owner)throw error('accountUnavailable',403);
            const [[count]]=await connection.execute('SELECT COUNT(*) AS n FROM listing_photo_batches WHERE user_id=? AND created_at>=CURRENT_TIMESTAMP-INTERVAL 1 DAY',[userId]);
            if(count.n>=20)throw error('listingImportDailyLimit',429);
            await connection.execute('INSERT INTO listing_photo_batches(id,user_id,filename,payload) VALUES (?,?,?,?)',
                [id,userId,name.slice(0,200),JSON.stringify({archiveId:archive.id,photos,mode:'append'})]);
        });
        committed=true;
        return id;
    }finally{
        if(!committed){
            const persisted=await job(userId,id).catch(e=>{if(e.status===404)return null;throw e;});
            if(!persisted)await staging.cleanup(archive);
        }
    }
}

async function job(userId,id) {
    if(!uuid.test(id))throw error('listingImportMissing',404);
    const [[raw]]=await db.execute('SELECT * FROM listing_photo_batches WHERE user_id=? AND id=?',[userId,id]);
    if(!raw)throw error('listingImportMissing',404);
    return decode(raw);
}

async function preview(userId,id,{mode,entries}={}) {
    if(!modes.includes(mode)||!Array.isArray(entries)||entries.length>500)throw error();
    const current=await job(userId,id);
    if(!['mapping','preview'].includes(current.status))throw error('photoBatchInvalid',409);
    const changes=new Map(entries.map(entry=>[entry?.id,entry]));
    if(changes.size!==entries.length||entries.some(entry=>!entry||!uuid.test(entry.id)))throw error();
    const photos=current.payload.photos.map((photo,index)=>{
        const change=changes.get(photo.id);
        if(!change||photo.error||change.exclude)return {...photo,target:null,excluded:Boolean(change?.exclude)};
        const target=Number(change.target)||null;
        if(target!==null&&(!Number.isSafeInteger(target)||target<1||target>4294967295))throw error();
        const order=Number(change.order)||index+1;
        if(!Number.isSafeInteger(order)||order<1||order>500)throw error();
        return {...photo,target,excluded:false,order,cover:change.cover===true};
    });
    const ids=[...new Set(photos.map(photo=>photo.target).filter(Boolean))];
    if(ids.length>100)throw error('photoBatchListingLimit');
    const own=await listings(userId,ids);
    const known=new Map(own.map(row=>[row.id,row]));
    const currentPhotos=new Map();
    if(own.length){
        const [rows]=await db.query('SELECT id,listing_id,image_path FROM listing_images WHERE listing_id IN (?) ORDER BY sort_order,id',[own.map(row=>row.id)]);
        for(const row of rows){
            if(!currentPhotos.has(row.listing_id))currentPhotos.set(row.listing_id,[]);
            currentPhotos.get(row.listing_id).push(row);
        }
    }
    const groups=[];
    const unmatched=photos.filter(photo=>!photo.error&&!photo.excluded&&(!photo.target||!known.has(photo.target)));
    for(const listing of own){
        const old=currentPhotos.get(listing.id)||[];
        const used=new Set(mode==='replace'?[]:await Promise.all(old.map(photo=>images.digest(photo.image_path))));
        const selected=[],duplicates=[];
        for(const photo of photos.filter(photo=>photo.target===listing.id).sort((a,b)=>a.order-b.order)){
            if(used.has(photo.sha256)){duplicates.push(photo.id);continue;}
            used.add(photo.sha256);
            selected.push(photo);
        }
        let reason;
        if(mode==='empty'&&old.length)reason='photoBatchAlreadyHas';
        else if(!selected.length)reason='photoBatchDuplicate';
        else if(selected.length+(mode==='replace'?0:old.length)>10)reason='photoBatchLimit';
        else if(selected.filter(photo=>photo.cover).length>1)reason='photoBatchOneCover';
        groups.push({listingId:listing.id,title:listing.title,revision:Number(listing.review_version),old:old.map(photo=>localImage(photo.image_path)),
            selected:selected.map(photo=>photo.id),cover:selected.find(photo=>photo.cover)?.id,duplicates,state:reason?'invalid':'ready',reason});
    }
    const payload={...current.payload,photos,mode,groups,unmatched:unmatched.map(photo=>photo.id)};
    const [saved]=await db.execute("UPDATE listing_photo_batches SET status='preview',payload=? WHERE id=? AND user_id=? AND status IN ('mapping','preview')",
        [JSON.stringify(payload),id,userId]);
    if(!saved.affectedRows)throw error('photoBatchInvalid',409);
}

async function queue(userId,id,excluded,replaceConfirmed) {
    await transaction(async connection=>{
        const [[owner]]=await connection.execute("SELECT id FROM users WHERE id=? AND status='active' FOR UPDATE",[userId]);
        if(!owner)throw error('accountUnavailable',403);
        const [[raw]]=await connection.execute('SELECT * FROM listing_photo_batches WHERE id=? AND user_id=? FOR UPDATE',[id,userId]);
        const current=decode(raw);
        if(!current)throw error('listingImportMissing',404);
        if(['queued','running','done'].includes(current.status))return;
        if(current.status!=='preview'||(current.payload.mode==='replace'&&!replaceConfirmed))throw error();
        const config=await settings(connection);
        if(!config.enabled||current.payload.photos.length>config.max_photos)throw error();
        const [[pending]]=await connection.execute("SELECT COUNT(*) AS n FROM listing_photo_batches WHERE user_id=? AND status IN ('queued','running')",[userId]);
        if(pending.n>=config.max_active)throw error('uploadBusy',409);
        for(const group of current.payload.groups)if(excluded.has(String(group.listingId))&&group.state==='ready')group.state='skipped';
        if(!current.payload.groups.some(group=>group.state==='ready'))throw error();
        await connection.execute("UPDATE listing_photo_batches SET status='queued',payload=? WHERE id=?",[JSON.stringify(current.payload),id]);
    });
}

async function applyGroup(batch,group) {
    let request,committed=false;
    const deletions=[];
    try{
        const files=await Promise.all(group.selected.map(id=>staging.filename({id:batch.payload.archiveId},id).then(path=>({path}))));
        request={files,imageUpload:await images.createJob()};
        const paths=await images.prepareEncoded(request);
        await transaction(async connection=>{
            const listing=await lockEditable(connection,group.listingId,batch.user_id);
            const [[raw]]=await connection.execute('SELECT payload FROM listing_photo_batches WHERE id=? FOR UPDATE',[batch.id]);
            const saved=decode(raw).payload.groups.find(row=>row.listingId===group.listingId);
            if(saved.state!=='ready'){Object.assign(group,saved);return;}
            if(listing.moderation_locked||Number(listing.review_version)!==group.revision)throw error('photoBatchConflict',409);
            const [[daily]]=await connection.execute('SELECT COALESCE(SUM(added),0) AS n FROM listing_photo_batch_events WHERE user_id=? AND created_at>=UTC_DATE()',[batch.user_id]);
            const config=await settings(connection);
            if(!config.enabled)throw error('photoBatchPaused');
            if(Number(daily.n)+paths.length>config.max_daily)throw error('listingImportDailyLimit');
            const [old]=await connection.execute('SELECT id FROM listing_images WHERE listing_id=? ORDER BY sort_order,id',[listing.id]);
            const replacing=batch.payload.mode==='replace';
            if((batch.payload.mode==='empty'&&old.length)||paths.length+(replacing?0:old.length)>10)throw error('photoBatchConflict',409);
            const tokens=paths.map((_,index)=>'new:'+index);
            const coverIndex=group.selected.indexOf(group.cover);
            const first=coverIndex>=0?tokens.splice(coverIndex,1):[];
            const order=[...first,...old.map(photo=>(replacing?'remove:':'id:')+photo.id),...tokens];
            await updateEditorPhotos(connection,listing.id,{photoPaths:paths,photoOrder:order,editorVersion:group.revision,
                stagePhotoDeletion:async path=>{deletions.push(await images.queueDeletion(path));}});
            await images.publish(request);
            await contentChanged(connection,listing);
            group.state='created';
            group.added=paths.length;
            group.replaced=replacing?old.length:0;
            await connection.execute('INSERT INTO listing_photo_batch_events(batch_id,listing_id,user_id,added,replaced,created_at) VALUES (?,?,?,?,?,UTC_TIMESTAMP(3))',
                [batch.id,listing.id,batch.user_id,group.added,group.replaced]);
            await connection.execute('UPDATE listing_photo_batches SET payload=? WHERE id=?',[JSON.stringify(batch.payload),batch.id]);
        });
        committed=group.state==='created';
    }finally{
        if(request)await images.dispose(request,committed);
        for(const deletion of deletions)await images.finishDeletion(deletion).catch(err=>logError('PHOTO_BATCH_DELETE',err));
    }
}

async function cleanCompleted(connection,id,archiveId) {
    if(!archiveId)return;
    try{
        await staging.cleanup({id:archiveId});
        await connection.execute("UPDATE listing_photo_batches SET payload=JSON_REMOVE(payload,'$.archiveId') WHERE id=? AND status='done'",[id]);
    }catch(err){logError('PHOTO_BATCH_CLEANUP',err);}
}

async function processOne() {
    if(!(await settings())?.enabled)return;
    const connection=await db.getConnection();
    const key='euromarket-photo-batch:'+process.env.DB_NAME;
    try{
        const [[lock]]=await connection.execute('SELECT GET_LOCK(?,0) AS acquired',[key]);
        if(lock.acquired!==1)return;
        const [[completed]]=await connection.query(`SELECT id,JSON_VALUE(payload,'$.archiveId') AS archiveId
            FROM listing_photo_batches WHERE status='done' AND JSON_VALUE(payload,'$.archiveId') IS NOT NULL
            ORDER BY finished_at LIMIT 1`);
        if(completed)await cleanCompleted(connection,completed.id,completed.archiveId);
        const [[raw]]=await connection.query("SELECT * FROM listing_photo_batches WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1");
        if(!raw)return;
        const batch=decode(raw);
        await connection.execute("UPDATE listing_photo_batches SET status='running',started_at=COALESCE(started_at,CURRENT_TIMESTAMP(3)) WHERE id=?",[batch.id]);
        for(const group of batch.payload.groups.filter(group=>group.state==='ready')){
            try{await withFileLock(()=>applyGroup(batch,group));}
            catch(err){
                if(err.key==='userFileBackupBusy'||err.message==='photoBatchPaused')return;
                const persisted=(await job(batch.user_id,batch.id)).payload.groups.find(item=>item.listingId===group.listingId);
                if(persisted.state==='created'){Object.assign(group,persisted);continue;}
                group.state='failed';
                delete group.added;
                delete group.replaced;
                group.reason=['photoBatchConflict','accountUnavailable','listingImportDailyLimit'].includes(err.message)?err.message:'photoBatchInvalid';
                await connection.execute('UPDATE listing_photo_batches SET payload=? WHERE id=?',[JSON.stringify(batch.payload),batch.id]);
            }
        }
        await connection.execute("UPDATE listing_photo_batches SET status='done',finished_at=CURRENT_TIMESTAMP(3) WHERE id=?",[batch.id]);
        await cleanCompleted(connection,batch.id,batch.payload.archiveId);
    }finally{
        try{await connection.execute('SELECT RELEASE_LOCK(?)',[key]);connection.release();}
        catch{connection.destroy();}
    }
}

module.exports={detect,available,settings,listings,assignments,upload,job,preview,queue,processOne};

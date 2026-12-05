const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const multer=require('multer');
const {ZipFile}=require('yazl');
const db=require('../config/db');
const batches=require('../services/listingPhotoBatch');
const staging=require('../services/listingImportPhotos');
const csv=require('../services/listingImportCsv');
const xlsx=require('../services/listingImportXlsx');
const images=require('../services/listingImages');

const base='/my-listings/photos';
const stateLabels={mapping:'listingImportStateMapping',preview:'listingImportStatePreview',queued:'listingImportStateQueued',
    running:'listingImportStateRunning',done:'listingImportStateDone',created:'photoBatchSaved',ready:'listingImportStateReady',
    invalid:'listingImportStateInvalid',failed:'listingImportStateFailed',skipped:'listingImportStateSkipped'};
const modeLabels={append:'photoBatchAppend',replace:'photoBatchReplace',empty:'photoBatchEmptyOnly'};
const idsFrom=value=>String(value||'').split(',').map(Number).filter(id=>Number.isSafeInteger(id)&&id>0&&id<=4294967295);
const fail=(key='photoBatchInvalid',status=400)=>Object.assign(new Error(key),{status});
let uploading=0;

function handle(fn) {
    return async(req,res,next)=>{
        res.set('Cache-Control','private, no-store');
        try{
            const config=await batches.settings();
            if(!config?.enabled)return res.sendStatus(404);
            await fn(req,res,req.session.user.id,config);
        }catch(err){
            if(!err.status)return next(err);
            const message=res.locals.tr(err.message);
            if(req.get('Accept')==='application/json')return res.status(err.status).json({error:message});
            res.status(err.status).send(message);
        }
    };
}

async function page(req,res,userId,config) {
    const current=req.params.id?await batches.job(userId,req.params.id):null;
    const [history]=await db.execute(`SELECT b.id,b.filename,b.status,b.created_at,b.started_at,b.finished_at,
        COALESCE(JSON_LENGTH(b.payload,'$.groups'),0) AS listings,
        COALESCE(JSON_LENGTH(JSON_SEARCH(b.payload,'all','failed',NULL,'$.groups[*].state')),0)
        +COALESCE(JSON_LENGTH(JSON_SEARCH(b.payload,'all','invalid',NULL,'$.groups[*].state')),0)
        +COALESCE(JSON_LENGTH(b.payload,'$.unmatched'),0)
        +COALESCE(JSON_LENGTH(JSON_SEARCH(b.payload,'all','listingImportInvalidZip',NULL,'$.photos[*].error')),0) AS errors,
        COALESCE(e.added,0) AS added,COALESCE(e.replaced,0) AS replaced
        FROM listing_photo_batches b LEFT JOIN (
            SELECT batch_id,SUM(added) AS added,SUM(replaced) AS replaced FROM listing_photo_batch_events
            WHERE user_id=? GROUP BY batch_id
        ) e ON e.batch_id=b.id WHERE b.user_id=? ORDER BY b.created_at DESC LIMIT 30`,[userId,userId]);
    const own=current&&['mapping','preview'].includes(current.status)?await batches.listings(userId):[];
    res.render('pages/listing-photo-batch',{base,current,config,history,stateLabels,modeLabels,own,selected:idsFrom(req.query.ids).slice(0,100)});
}

async function upload(req,res,userId,config) {
    const length=Number(req.get('Content-Length'));
    if(!Number.isSafeInteger(length)||length<1||length>config.max_zip_mib*1024**2)throw fail('photoBatchUploadLimit',413);
    if(uploading>=2)throw fail('uploadBusy',503);
    uploading++;
    let temporary;
    try{
        let source,name;
        if(req.is('application/zip')){
            name=typeof req.query.name==='string'?req.query.name:'photos.zip';
            if(!/\.zip$/i.test(name))throw fail();
            source=req;
        }else if(req.is('multipart/form-data')){
            temporary=await fs.mkdtemp(path.join(os.tmpdir(),'em-photo-batch-'));
            const parse=multer({dest:temporary,limits:{fileSize:images.MAX_FILE_BYTES,files:config.max_photos,fields:0,parts:config.max_photos+1}}).array('photos',config.max_photos);
            await new Promise((resolve,reject)=>parse(req,res,err=>err?reject(fail('photoBatchUploadLimit',413)):resolve()));
            source=req.files;
            if(!source?.length)throw fail();
            name=source[0].originalname+(source.length>1?' +'+(source.length-1):'');
        }else throw fail();
        const id=await batches.upload(userId,name,source,config);
        res.status(201).json({location:base+'/'+id});
    }finally{
        uploading--;
        if(temporary)await fs.rm(temporary,{recursive:true,force:true});
    }
}

async function preview(req,res,userId) {
    await batches.preview(userId,req.params.id,req.body);
    res.json({location:base+'/'+req.params.id});
}
async function confirm(req,res,userId) {
    await batches.queue(userId,req.params.id,new Set([req.body.exclude||[]].flat()),req.body.replace_confirmed==='1');
    res.redirect(303,base+'/'+req.params.id);
}
async function status(req,res,userId) {
    const item=await batches.job(userId,req.params.id);
    res.json({status:item.status,processed:(item.payload.groups||[]).filter(group=>group.state!=='ready').length});
}
async function photo(req,res,userId) {
    const item=await batches.job(userId,req.params.id);
    if(!['mapping','preview'].includes(item.status)||!item.payload.photos.some(photo=>photo.id===req.params.photoId&&!photo.error))return res.sendStatus(404);
    res.type('image/webp').sendFile(await staging.filename({id:item.payload.archiveId},req.params.photoId,{thumbnail:true}));
}
async function download(req,res,userId) {
    const selected=req.query.ids?idsFrom(req.query.ids):undefined;
    if(selected&&(!selected.length||selected.length>100))throw fail('photoBatchListingLimit');
    const rows=await batches.listings(userId,selected);
    if(req.query.format==='zip'){
        if(!selected||!rows.length)throw fail('priceUpdateSelect');
        const zip=new ZipFile();
        for(const row of rows)zip.addEmptyDirectory(String(row.id)+'/');
        res.attachment('listing-photo-folders.zip');
        zip.outputStream.on('error',err=>res.destroy(err));
        zip.outputStream.pipe(res);
        zip.end();
        return;
    }
    const data=[['listing_id','external_id','title','photo_count','folder'],...rows.map(row=>[row.id,row.sku,row.title,row.photo_count,row.id])];
    if(req.query.format==='csv')return res.type('text/csv').attachment('listing-photos.csv').send(csv.exportCsv(data));
    res.attachment('listing-photos.xlsx');
    const output=xlsx.write(data,{highlightColumn:4});
    output.on('error',err=>res.destroy(err));
    output.pipe(res);
}
async function report(req,res,userId) {
    const item=await batches.job(userId,req.params.id);
    const {groups=[],photos,unmatched=[]}=item.payload;
    const data=[['listing_id','filename','status','added','replaced'],
        ...groups.map(group=>[group.listingId,'',res.locals.tr(group.reason||stateLabels[group.state]),group.added,group.replaced]),
        ...photos.filter(photo=>photo.error||unmatched.includes(photo.id)).map(photo=>['',photo.name,res.locals.tr(photo.error||'photoBatchUnmatched')])];
    res.type('text/csv').attachment('listing-photo-report.csv').send(csv.exportCsv(data));
}

module.exports={handle,page,upload,preview,confirm,status,photo,download,report,idsFrom};

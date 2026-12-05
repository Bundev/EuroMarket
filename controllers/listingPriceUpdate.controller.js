const db=require('../config/db');
const prices=require('../services/listingPriceUpdate');
const {references}=require('../services/listingImport');
const csv=require('../services/listingImportCsv');
const xlsx=require('../services/listingImportXlsx');
const {localizeCategories}=require('../models/translations.model');

const base='/my-listings/prices';
const stateLabels={preview:'listingImportStatePreview',queued:'listingImportStateQueued',running:'listingImportStateRunning',
    done:'listingImportStateDone',created:'priceUpdateChanged',ready:'listingImportStateReady',invalid:'listingImportStateInvalid',
    conflict:'priceUpdateConflicts',unchanged:'priceUpdateUnchanged',skipped:'listingImportStateSkipped',failed:'listingImportStateFailed'};

function handle(action) {
    return async (req,res,next)=>{
        res.set('Cache-Control','private, no-store');
        try{
            const config=await prices.settings();
            if(!config?.enabled)return res.sendStatus(404);
            await action(req,res,req.session.user.id,config);
        }catch(error){
            if(!error.status)return next(error);
            const message=res.locals.tr(error.message);
            if(req.get('Accept')==='application/json')return res.status(error.status).json({error:message});
            res.status(error.status).send(message);
        }
    };
}

async function page(req,res,userId,config) {
    const current=req.params.id?await prices.job(userId,req.params.id):null;
    const {categories,countries}=await references();
    const [history]=await db.execute(`SELECT id,filename,status,created_at,undo_of,JSON_LENGTH(payload) AS total,
        COALESCE(JSON_LENGTH(JSON_SEARCH(payload,'all','created',NULL,'$[*].state')),0) AS changed,
        COALESCE(JSON_LENGTH(JSON_SEARCH(payload,'all','failed',NULL,'$[*].state')),0)
        +COALESCE(JSON_LENGTH(JSON_SEARCH(payload,'all','conflict',NULL,'$[*].state')),0)
        +COALESCE(JSON_LENGTH(JSON_SEARCH(payload,'all','invalid',NULL,'$[*].state')),0) AS errors
        FROM listing_price_update_jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 30`,[userId]);
    res.render('pages/listing-price-update',{base,config,current,history,stateLabels,statuses:prices.statuses,
        categories:await localizeCategories(categories,res.locals.contentLocale.language),countries,
        selected:typeof req.query.ids==='string'?req.query.ids.replace(/[^\d,]/g,'').slice(0,6000):''});
}

async function download(req,res,userId) {
    const rows=await prices.exportRows(userId,req.query);
    if(req.query.format==='csv')return res.type('text/csv').attachment('listing-prices.csv').send(csv.exportCsv(rows));
    const output=xlsx.write(rows,{highlightColumn:7});
    res.attachment('listing-prices.xlsx');
    output.on('error',error=>res.destroy(error));
    output.pipe(res);
}

async function upload(req,res,userId,config) {
    const extension=/\.(csv|xlsx)$/i.exec(req.file?.originalname||'')?.[1].toLowerCase();
    if(!extension)return res.status(400).json({error:res.locals.tr('listingImportWrongFormat')});
    if(req.file.size>config.max_table_mib*1024**2)return res.status(413).json({error:res.locals.tr('listingImportTooLarge')});
    const table=extension==='csv'?csv.parse(req.file.buffer,config.max_rows):await xlsx.parse(req.file.buffer,config.max_rows);
    const id=await prices.upload(userId,req.file.originalname,table);
    res.status(201).json({location:base+'/'+id});
}

async function queue(req,res,userId) {
    await prices.queue(userId,req.params.id,new Set([req.body.exclude||[]].flat()));
    res.redirect(303,base+'/'+req.params.id);
}

async function undo(req,res,userId) {
    const id=await prices.undo(userId,req.params.id);
    res.redirect(303,base+'/'+id);
}

async function status(req,res,userId) {
    const item=await prices.job(userId,req.params.id);
    res.json({status:item.status,processed:item.payload.filter(row=>row.state!=='ready').length});
}

async function report(req,res,userId) {
    const item=await prices.job(userId,req.params.id);
    res.type('text/csv').attachment('price-update-report.csv').send(csv.exportCsv([
        ['listing_id','current_price','new_price','currency','status','reason'],
        ...item.payload.map(row=>[row.id,row.current,row.newPrice,row.currency,res.locals.tr(stateLabels[row.state]),row.reason?res.locals.tr(row.reason):''])
    ]));
}

module.exports={handle,page,download,upload,queue,undo,status,report};

const db=require('../config/db');
const importer=require('../services/listingImport');
const csv=require('../services/listingImportCsv');
const xlsx=require('../services/listingImportXlsx');
const photoArchive=require('../services/listingImportPhotos');
const {fieldsFor}=require('../services/listingAttributes');
const {translate,keys}=require('../services/i18n');
const transaction=require('../config/transaction');
const {randomUUID}=require('node:crypto');
const prices=require('../services/listingPriceUpdate');
const photoBatches=require('../services/listingPhotoBatch');
const {localizeCategories}=require('../models/translations.model');

const base='/my-listings/import';
const labels={external_id:'listingImportExternal',title:'listingTitle',description:'description',category:'category',
    subcategory:'subcategory',country:'country',city:'city',price:'price',item_condition:'condition',photos:'photos'};
const norm=value=>value.trim().normalize('NFC').toLowerCase().replaceAll(/[_-]+/g,' ');
const stateKey=value=>'listingImportState'+value[0].toUpperCase()+value.slice(1);
function handle(action) {
    return async (req,res,next)=>{
        res.set('Cache-Control','private, no-store');
        if(!importer.usable())return res.sendStatus(404);
        if(!req.session.user)return res.sendStatus(403);
        try{
            const config=await importer.settings();
            if(!config?.enabled)return res.status(403).send(res.locals.tr('listingImportDisabled'));
            await action(req,res,req.session.user.id,config);
        }
        catch(e){
            if(e.status){
                const message=res.locals.tr(e.message);
                if(req.get('Accept')==='application/json')return res.status(e.status).json({error:message});
                return res.status(e.status).send(message);
            }
            next(e);
        }
    };
}

async function page(req,res,userId,config) {
    const current=req.params.id?await importer.job(userId,req.params.id):null;
    const [history]=await db.execute(`SELECT id,filename,status,created_at,
        COALESCE(JSON_LENGTH(payload,'$.output'),JSON_LENGTH(payload,'$.rows'),0) AS total,
        COALESCE(JSON_LENGTH(JSON_SEARCH(payload,'all','created',NULL,'$.output[*].state')),0) AS created,
        COALESCE(JSON_LENGTH(JSON_SEARCH(payload,'all','failed',NULL,'$.output[*].state')),0)+
        COALESCE(JSON_LENGTH(JSON_SEARCH(payload,'all','invalid',NULL,'$.output[*].state')),0) AS errors
        FROM listing_import_jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 30`,[userId]);
    const references=await importer.references();
    const categories=await localizeCategories(references.categories,res.locals.contentLocale.language);
    const categoryNames=new Map(categories.map(category=>[category.id,category.name]));
    for(const row of current?.payload.output||[]){
        row.categoryName=categoryNames.get(row.data.categoryId)||row.categoryName;
    }
    const options=current&&['mapping','preview'].includes(current.status)?importer.choices(references.categories):[];
    const original=current?.payload.mapping;
    const claimed=new Set();
    const mapping=(current?.payload.headers||[]).map((header,index)=>{
        if(original)return original[index];
        const key=options.find(key=>!claimed.has(key)&&(norm(key)===norm(header)||labels[key]&&
            keys.some(locale=>norm(translate(locale,labels[key]))===norm(header))));
        if(key)claimed.add(key);
        return key;
    });
    res.render('pages/listing-import',{current,history,options,mapping,labels,base,stateKey,config,categories,
        countries:references.countries.map(country=>({...country,name:res.locals.countryName(country.code,country.name)}))});
}

async function upload(req,res,userId,config) {
    const format=/\.(csv|xlsx)$/i.exec(req.file?.originalname||'')?.[1].toLowerCase();
    if(!format)return res.status(400).json({error:res.locals.tr('listingImportWrongFormat')});
    if(req.file.size>config.max_table_mib*1024**2)return res.status(413).json({error:res.locals.tr('listingImportTooLarge')});
    const table=format==='xlsx'?await xlsx.parse(req.file.buffer,config.max_rows):csv.parse(req.file.buffer,config.max_rows);
    const id=await importer.upload(userId,req.file.originalname,table);
    res.status(201).json({location:base+'/'+id});
}

async function verify(req,res,userId) {
    await importer.verify(userId,req.params.id,req.body);
    res.redirect(303,base+'/'+req.params.id);
}

async function photos(req,res,userId) {
    const size=Number(req.get('Content-Length'));
    if(!req.is('application/zip')||!Number.isSafeInteger(size)||size<1||size>photoArchive.limit){
        return res.status(413).json({error:res.locals.tr('listingImportZipLimit')});
    }
    await importer.attachPhotos(userId,req.params.id,req);
    res.status(201).json({location:base+'/'+req.params.id});
}

async function photo(req,res,userId) {
    const item=await importer.job(userId,req.params.id);
    if(!['mapping','preview'].includes(item.status)||!item.payload.archive?.files.some(file=>file.id===req.params.photoId)){
        return res.sendStatus(404);
    }
    const file=await photoArchive.filename(item.payload.archive,req.params.photoId);
    res.type('image/webp').sendFile(file);
}

async function queue(req,res,userId) {
    const excluded=new Set([req.body.exclude||[]].flat());
    await importer.queue(userId,req.params.id,req.body.mode,excluded);
    res.redirect(303,base+'/'+req.params.id);
}

async function status(req,res,userId) {
    const current=await importer.job(userId,req.params.id);
    const rows=current.payload.output||[];
    res.json({status:current.status,total:rows.length,processed:rows.filter(row=>row.state!=='ready').length});
}

async function report(req,res,userId) {
    const current=await importer.job(userId,req.params.id);
    const rows=(current.payload.output||[]).flatMap(row=>row.errors.length
        ? row.errors.map(([column,message])=>[row.line,column,res.locals.tr(message),row.listingId])
        : [[row.line,'',res.locals.tr(stateKey(row.state)),row.listingId]]);
    res.type('text/csv').attachment('listing-import-report.csv').send(csv.exportCsv([
        [res.locals.tr('listingImportRow'),res.locals.tr('listingImportColumn'),res.locals.tr('status'),'ID'],...rows
    ]));
}

async function template(req,res) {
    const {categories,countries}=await importer.references();
    const category=categories.find(row=>row.id===Number(req.query.category)&&!row.parent_id)||categories.find(row=>!row.parent_id);
    const child=category&&categories.find(row=>row.id===Number(req.query.subcategory)&&row.parent_id===category.id);
    const names=category?fieldsFor((child||category).id,categories).map(field=>'attr_'+field.key).filter(key=>key!=='attr_condition'):[];
    const country=countries[0];
    const title=res.locals.tr('listingImportExample');
    const header=[...importer.fields,...names];
    const example=['example-001',title,title,category?.slug,child?.slug,country?.code,'','20.00','',''];
    const rows=[header,header.map((_,i)=>example[i]||'')];
    if(req.query.format==='xlsx'){
        const output=xlsx.write(rows);
        res.attachment('listing-import-template.xlsx');
        output.on('error',error=>res.destroy(error));
        output.pipe(res);
    }else res.type('text/csv').attachment('listing-import-template.csv').send(csv.exportCsv(rows));
}

async function adminPage(req,res) {
    if(!importer.usable()&&!prices.available()&&!photoBatches.available())return res.sendStatus(404);
    const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,100):'';
    const day=typeof req.query.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(req.query.day)?req.query.day:'';
    const statuses=['mapping','preview','queued','running','done'];
    const priceConfig=await prices.settings();
    const photoConfig=await photoBatches.settings();
    const kind=photoConfig&&req.query.kind==='photos'?'photos':priceConfig&&req.query.kind==='prices'?'prices':'imports';
    const status=statuses.includes(req.query.status)?req.query.status:'';
    const filters=[],params=[];
    if(q){filters.push("u.name LIKE ? ESCAPE '!'");params.push('%'+q.replace(/[!%_]/g,'!$&')+'%');}
    if(day){filters.push('j.created_at>=? AND j.created_at<DATE_ADD(?,INTERVAL 1 DAY)');params.push(day,day);}
    if(status){filters.push('j.status=?');params.push(status);}
    const condition=filters.length?' WHERE '+filters.join(' AND '):'';
    const table={prices:'listing_price_update_jobs',photos:'listing_photo_batches',imports:'listing_import_jobs'}[kind];
    const [config,[rows]]=await Promise.all([importer.settings(),db.execute(
        `SELECT j.id,j.filename,j.status,j.created_at,u.name FROM ${table} j JOIN users u ON u.id=j.user_id${condition} ORDER BY j.created_at DESC LIMIT 100`,params)]);
    res.render('admin/listing-import',{config,priceConfig,photoConfig,kind,rows,q,day,status,statuses,stateKey});
}

async function adminSavePhotos(req,res) {
    if(!photoBatches.available())return res.sendStatus(404);
    const {enabled,max_zip_mib,max_photos,max_daily,max_active}=req.body||{};
    if(!['0','1'].includes(enabled)||[[max_zip_mib,200],[max_photos,500],[max_daily,5000],[max_active,4]].some(([value,max])=>
        typeof value!=='string'||!/^\d{1,4}$/.test(value)||Number(value)<1||Number(value)>max)){
        return res.status(400).send(res.locals.tr('checkRequestParameters'));
    }
    const values=[enabled,max_zip_mib,max_photos,max_daily,max_active].map(Number);
    await transaction(async connection=>{
        const [[before]]=await connection.query('SELECT * FROM listing_photo_batch_settings WHERE id=1 FOR UPDATE');
        await connection.execute('UPDATE listing_photo_batch_settings SET enabled=?,max_zip_mib=?,max_photos=?,max_daily=?,max_active=? WHERE id=1',values);
        const actor=res.locals.admin;
        await connection.execute('INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state) VALUES (?,?,?,?,1,?,?,?)',
            [actor.id,actor.name,randomUUID(),'listing_photo_batch_settings','Bulk photo settings',JSON.stringify(before),JSON.stringify({enabled,max_zip_mib,max_photos,max_daily,max_active})]);
    });
    res.redirect(303,'/admin/listing-import?kind=photos');
}

async function adminSavePrices(req,res) {
    if(!prices.available())return res.sendStatus(404);
    const {enabled,max_rows,max_daily,max_table_mib}=req.body||{};
    if(!['0','1'].includes(enabled)||[[max_rows,500],[max_daily,2000],[max_table_mib,5]].some(([value,max])=>
        typeof value!=='string'||!/^\d{1,4}$/.test(value)||Number(value)<1||Number(value)>max)){
        return res.status(400).send(res.locals.tr('checkRequestParameters'));
    }
    const values=[enabled,max_rows,max_daily,max_table_mib].map(Number);
    await transaction(async connection=>{
        const [[before]]=await connection.query('SELECT * FROM listing_price_update_settings WHERE id=1 FOR UPDATE');
        await connection.execute('UPDATE listing_price_update_settings SET enabled=?,max_rows=?,max_daily=?,max_table_mib=? WHERE id=1',values);
        const actor=res.locals.admin;
        await connection.execute('INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state) VALUES (?,?,?,?,1,?,?,?)',
            [actor.id,actor.name,randomUUID(),'listing_price_update_settings','Bulk price settings',JSON.stringify(before),JSON.stringify({enabled,max_rows,max_daily,max_table_mib})]);
    });
    res.redirect(303,'/admin/listing-import?kind=prices');
}

async function adminSave(req,res) {
    if(!importer.usable())return res.sendStatus(404);
    const {enabled,max_rows,max_daily,max_table_mib}=req.body||{};
    if(!['0','1'].includes(enabled)||[[max_rows,100],[max_daily,300],[max_table_mib,5]].some(([value,max])=>
        typeof value!=='string'||!/^\d{1,3}$/.test(value)||Number(value)<1||Number(value)>max)){
        return res.status(400).send(res.locals.tr('checkRequestParameters'));
    }
    await transaction(async connection=>{
        const [[before]]=await connection.query('SELECT * FROM listing_import_settings WHERE id=1 FOR UPDATE');
        await connection.execute('UPDATE listing_import_settings SET enabled=?,max_rows=?,max_daily=?,max_table_mib=? WHERE id=1',
            [Number(enabled),Number(max_rows),Number(max_daily),Number(max_table_mib)]);
        const actor=res.locals.admin;
        await connection.execute('INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state) VALUES (?,?,?,?,1,?,?,?)',
            [actor.id,actor.name,randomUUID(),'listing_import_settings','Import settings',JSON.stringify(before),JSON.stringify({enabled,max_rows,max_daily,max_table_mib})]);
    });
    res.redirect(303,'/admin/listing-import');
}

module.exports={handle,page,upload,verify,queue,status,report,template,photos,photo,adminPage,adminSave,adminSavePrices,adminSavePhotos};

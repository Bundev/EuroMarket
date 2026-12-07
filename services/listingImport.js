const { randomUUID, createHash } = require('node:crypto');
const db = require('../config/db');
const transaction = require('../config/transaction');
const { getAllCategories } = require('../models/category.model');
const attributes = require('./listingAttributes');
const listings = require('../models/listing.model');
const images = require('./listingImages');
const listingImages = require('../models/listingImage.model');
const photoArchive = require('./listingImportPhotos');
const withUserFileLock = require('./userFileLock');
const logError = require('./logError');

const fields = ['external_id','title','description','category','subcategory','country','city','price','item_condition','photos'];
const required = ['title','description','category','country','price'];
const error = (key,status=400) => Object.assign(new Error(key),{status});
const normalize = value => value.trim().normalize('NFC').toLowerCase();
const read = row => row && ({...row,payload:typeof row.payload==='string'?JSON.parse(row.payload):row.payload});
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const usable = () => process.env.LISTING_IMPORT_ENABLED==='1';

async function enableIfInstalled() {
    if (process.env.LISTING_IMPORT_ENABLED !== undefined) return;
    const [[row]] = await db.query(`SELECT COUNT(*) AS total FROM information_schema.TABLES
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('listing_import_jobs','listing_import_refs','listing_import_settings')`);
    if (Number(row.total)===3 && await settings()) process.env.LISTING_IMPORT_ENABLED='1';
}

async function settings(connection=db) {
    const [[row]]=await connection.query('SELECT enabled,max_rows,max_daily,max_table_mib FROM listing_import_settings WHERE id=1');
    return row;
}

async function job(userId,id) {
    if(!idPattern.test(id))throw error('listingImportMissing',404);
    const [[row]]=await db.execute('SELECT * FROM listing_import_jobs WHERE user_id=? AND id=?',[userId,id]);
    if(!row)throw error('listingImportMissing',404);
    return read(row);
}

async function upload(userId,filename,table) {
    const id=randomUUID();
    await transaction(async connection=>{
        const [[user]]=await connection.execute('SELECT status FROM users WHERE id=? FOR UPDATE',[userId]);
        if(user?.status!=='active')throw error('accountUnavailable',403);
        const [[count]]=await connection.execute("SELECT COUNT(*) AS total FROM listing_import_jobs WHERE user_id=? AND created_at>=CURRENT_TIMESTAMP-INTERVAL 1 DAY",[userId]);
        if(count.total>=30)throw error('listingImportDailyLimit',429);
        await connection.execute("INSERT INTO listing_import_jobs(id,user_id,filename,status,payload) VALUES (?,?,?,'mapping',?)",
            [id,userId,filename.slice(0,200),JSON.stringify(table)]);
    });
    return id;
}

async function references() {
    const [categories,[countries]]=await Promise.all([getAllCategories(),db.query('SELECT id,code,name,currency FROM countries WHERE is_active=1')]);
    return {categories,countries};
}

async function attachPhotos(userId,id,source) {
    const current=await job(userId,id);
    if(!['mapping','preview'].includes(current.status)||current.payload.archive)throw error('listingImportInvalid',409);
    const staged=await photoArchive.stage(source);
    let committed=false;
    try{
        await transaction(async connection=>{
            const [[owner]]=await connection.execute('SELECT status FROM users WHERE id=? FOR UPDATE',[userId]);
            if(owner?.status!=='active')throw error('accountUnavailable',403);
            const [[raw]]=await connection.execute('SELECT * FROM listing_import_jobs WHERE id=? AND user_id=? FOR UPDATE',[id,userId]);
            const item=read(raw);
            if(!item||!['mapping','preview'].includes(item.status)||item.payload.archive)throw error('listingImportInvalid',409);
            item.payload.archive=staged;
            delete item.payload.output;
            await connection.execute("UPDATE listing_import_jobs SET status='mapping',payload=? WHERE id=?",[JSON.stringify(item.payload),id]);
        });
        committed=true;
    }finally{
        if(!committed){
            const persisted=await job(userId,id).catch(()=>null);
            if(persisted&&persisted.payload.archive?.id!==staged.id)await photoArchive.cleanup(staged);
        }
    }
}

function choices(categories) {
    return Array.from(new Set([...fields,...categories.flatMap(row=>attributes.fieldsFor(row.id,categories).map(field=>'attr_'+field.key))]));
}

const unique = (rows, value, keys) => {
    const matches = rows.filter(row=>keys.some(key=>normalize(String(row[key]??''))===normalize(value)));
    return matches.length===1?matches[0]:null;
};

async function verify(userId,id,input) {
    const current=await job(userId,id);
    if(!['mapping','preview'].includes(current.status))throw error('listingImportInvalid',409);
    const {headers,rows}=current.payload;
    const {categories,countries}=await references();
    const allowed=choices(categories);
    const mapping=headers.map((_,i)=>input['column_'+i]||'');
    const selected=mapping.filter(Boolean);
    if(selected.some(key=>!allowed.includes(key))||new Set(selected).size!==selected.length||required.some(key=>!selected.includes(key))) {
        throw error('listingImportInvalid');
    }
    const [cities]=await db.query('SELECT id,country_id,name FROM cities WHERE is_active=1');
    const seen=new Set();
    const photoIds=new Map((current.payload.archive?.files||[]).map(file=>[photoArchive.nameKey(file.name),file.id]));
    const output=[];
    for(const row of rows){
        const values=Object.fromEntries(mapping.flatMap((key,i)=>key?[[key,row.cells[i]||'']]:[]));
        const errors=[];
        if(row.cells.length>headers.length)errors.push(['','listingImportInvalid']);
        for(const key of required)if(!values[key])errors.push([key,'listingImportRequired']);
        if(values.title?.length>200)errors.push(['title','listingCheckFields']);
        if(values.description?.length>10000)errors.push(['description','listingCheckFields']);
        if(!/^\d{1,10}(?:[.,]\d{1,2})?$/.test(values.price))errors.push(['price','listingCheckFields']);
        const country=unique(countries,values.country,['id','code','name']);
        if(!country)errors.push(['country','countryNotFound']);
        const city=values.city&&country?unique(cities.filter(city=>city.country_id===country.id),values.city,['id','name']):null;
        if(values.city&&!city)errors.push(['city','cityCountryMismatch']);
        const parent=unique(categories,values.category,['id','slug','name']);
        const category=values.subcategory&&parent?unique(categories.filter(row=>row.parent_id===parent.id),values.subcategory,['id','slug','name']):parent;
        if(!category)errors.push([values.subcategory?'subcategory':'category','listingCategoryCountryInvalid']);
        const names=values.photos?values.photos.split(/[;\n]/).map(photoArchive.nameKey):[];
        const photos=names.map(name=>photoIds.get(name));
        if(names.length>10||new Set(names).size!==names.length||photos.some(id=>!id))errors.push(['photos','listingImportPhotoReference']);
        let resolvedAttributes=[];
        if(category)try{
            resolvedAttributes=Array.from(attributes.listingValues(attributes.fieldsFor(category.id,categories),{...values,attributes_form:'1'}));
        }catch(e){errors.push([e.field||'attributes','listingCheckFields']);}
        const external=values.external_id || 'sha256:'+createHash('sha256').update(JSON.stringify(Object.entries(values).filter(([key])=>key!=='external_id').sort())).digest('hex');
        if(external.length>120)errors.push(['external_id','listingCheckFields']);
        const duplicate=seen.has(external);
        seen.add(external);
        output.push({line:row.line,external,errors,state:duplicate?'duplicate':errors.length?'invalid':'ready',data:{
            title:values.title,description:values.description,categoryId:category?.id,countryId:country?.id,cityId:city?.id,
            price:Number(values.price.replace(',','.')),currency:country?.currency,attributes:resolvedAttributes
        },photos:photos.filter(Boolean),categoryName:category?.name,cityName:city?.name});
    }
    const [used]=await db.query('SELECT external_id FROM listing_import_refs WHERE user_id=? AND external_id IN (?)',[userId,[...seen].filter(value=>value.length<=120).concat('')]);
    const imported=new Set(used.map(row=>row.external_id));
    for(const row of output)if(imported.has(row.external))row.state='duplicate';
    const [saved]=await db.execute("UPDATE listing_import_jobs SET status='preview',payload=? WHERE id=? AND user_id=? AND status IN ('mapping','preview') AND JSON_VALUE(payload,'$.archive.id') <=> ?",
        [JSON.stringify({...current.payload,headers,rows,mapping,output}),id,userId,current.payload.archive?.id||null]);
    if(!saved.affectedRows)throw error('listingImportInvalid',409);
}

async function queue(userId,id,mode,excluded) {
    if(!['draft','review'].includes(mode))throw error('listingImportInvalid');
    await transaction(async connection=>{
        const [[user]]=await connection.execute('SELECT status FROM users WHERE id=? FOR UPDATE',[userId]);
        if(user?.status!=='active')throw error('accountUnavailable',403);
        if(mode==='review')await require('./emailAccess').requireVerified(userId, connection);
        const [[record]]=await connection.execute('SELECT * FROM listing_import_jobs WHERE id=? AND user_id=? FOR UPDATE',[id,userId]);
        const current=read(record);
        if(!current)throw error('listingImportMissing',404);
        if(['queued','running','done'].includes(current.status))return;
        if(current.status!=='preview')throw error('listingImportInvalid',409);
        const config=await settings(connection);
        if(!config?.enabled||current.payload.output.length>config.max_rows)throw error('listingImportInvalid',409);
        for(const row of current.payload.output)if(row.state==='ready'&&excluded.has(String(row.line)))row.state='skipped';
        if(!current.payload.output.some(row=>row.state==='ready'))throw error('listingImportInvalid');
        delete current.payload.rows;
        await connection.execute("UPDATE listing_import_jobs SET status='queued',mode=?,payload=? WHERE id=?",[mode,JSON.stringify(current.payload),id]);
    });
}

async function createRow(current,row) {
    let request,committed=false;
    try{
        let paths=[];
        if(row.photos?.length){
            const files=await Promise.all(row.photos.map(async id=>({path:await photoArchive.filename(current.payload.archive,id)})));
            request={files,imageUpload:await images.createJob()};
            paths=await images.prepare(request);
        }
        await transaction(async connection=>{
            const [[user]]=await connection.execute('SELECT status FROM users WHERE id=? FOR UPDATE',[current.user_id]);
            if(user?.status!=='active')throw error('accountUnavailable',403);
            const [[existing]]=await connection.execute('SELECT listing_id FROM listing_import_refs WHERE user_id=? AND external_id=?',[current.user_id,row.external]);
            const [[limit]]=await connection.execute('SELECT COUNT(*) AS total FROM listing_import_refs WHERE user_id=? AND created_at>=UTC_DATE()',[current.user_id]);
            const config=await settings(connection);
            if(existing)row.state='duplicate';
            else if(limit.total>=config.max_daily)throw error('listingImportDailyLimit');
            else {
                const [[country]]=await connection.execute('SELECT currency FROM countries WHERE id=? AND is_active=1 LOCK IN SHARE MODE',[row.data.countryId]);
                const [[category]]=await connection.execute('SELECT id FROM categories WHERE id=? AND is_active=1 LOCK IN SHARE MODE',[row.data.categoryId]);
                const [[city]]=row.data.cityId?await connection.execute('SELECT id FROM cities WHERE id=? AND country_id=? AND is_active=1 LOCK IN SHARE MODE',[row.data.cityId,row.data.countryId]):[[]];
                if(!country||!category||(row.data.cityId&&!city))throw error('listingCategoryCountryInvalid');
                row.listingId=await listings.createListing({...row.data,userId:current.user_id,currency:country.currency,attributes:new Map(row.data.attributes)},connection);
                if(paths.length){
                    await listingImages.addImages(row.listingId,paths,0,connection);
                    await images.publish(request);
                }
                if(current.mode==='review'&&!await listings.publishListing(row.listingId,current.user_id,connection))throw error('listingPublishFailed');
                await connection.execute('INSERT INTO listing_import_refs(user_id,external_id,listing_id,created_at) VALUES (?,?,?,UTC_TIMESTAMP(3))',[current.user_id,row.external,row.listingId]);
                row.state='created';
            }
            await connection.execute('UPDATE listing_import_jobs SET payload=? WHERE id=?',[JSON.stringify(current.payload),current.id]);
        });
        committed=row.state==='created';
    }finally{if(request)await images.dispose(request,committed);}
}

async function processOne() {
    if(!usable()||!(await settings())?.enabled)return;
    const gate=await db.getConnection();
    try{
        const [[locked]]=await gate.execute('SELECT GET_LOCK(?,0) AS acquired',['euromarket-import:'+process.env.DB_NAME]);
        if(locked.acquired!==1)return;
        const [[raw]]=await gate.query("SELECT * FROM listing_import_jobs WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1");
        if(!raw)return;
        const current=read(raw);
        await gate.execute("UPDATE listing_import_jobs SET status='running',started_at=COALESCE(started_at,CURRENT_TIMESTAMP(3)) WHERE id=?",[current.id]);
        for(const row of current.payload.output.filter(row=>row.state==='ready')){
            try{
                if(row.photos?.length)await withUserFileLock(()=>createRow(current,row));
                else await createRow(current,row);
            }catch(e){
                if(e.key==='userFileBackupBusy')return;
                const persisted=await job(current.user_id,current.id);
                const saved=persisted.payload.output.find(item=>item.line===row.line);
                if(saved?.state==='created'||saved?.state==='duplicate'){
                    Object.assign(row,saved);
                    continue;
                }
                delete row.listingId;
                row.state='failed';
                row.errors.push(['',e.status?e.message:'listingSaveFailed']);
                await gate.execute('UPDATE listing_import_jobs SET payload=? WHERE id=?',[JSON.stringify(current.payload),current.id]);
            }
        }
        await gate.execute("UPDATE listing_import_jobs SET status='done',finished_at=CURRENT_TIMESTAMP(3) WHERE id=?",[current.id]);
        if(current.payload.archive)await photoArchive.cleanup(current.payload.archive).catch(error=>logError('IMPORT_PHOTO_CLEANUP',error));
    }finally{
        try{await gate.execute('SELECT RELEASE_LOCK(?)',['euromarket-import:'+process.env.DB_NAME]);gate.release();}
        catch{gate.destroy();}
    }
}

module.exports={fields,required,choices,references,job,upload,attachPhotos,verify,queue,processOne,usable,settings,enableIfInstalled};

const {createHmac,randomUUID}=require('node:crypto');
const db=require('../config/db');
const transaction=require('../config/transaction');
const {editableStatuses,lockEditable}=require('../models/listingModeration.model');
const {editListingPrice}=require('../models/listing.model');
const {localImage}=require('./seo');

const headers=['listing_id','external_id','title','category','country','currency','current_price','new_price','price_version'];
const statuses=Object.freeze([...editableStatuses]);
const invalid=(key='listingImportInvalid',status=400)=>Object.assign(new Error(key),{status});
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const cleanId=value=>/^\d{1,10}$/.test(String(value))&&Number(value)>0&&Number(value)<=4294967295?Number(value):null;
const amount=value=>/^\d{1,10}(?:[.,]\d{1,2})?$/.test(value)?Number(value.replace(',','.')):null;
const money=value=>Number(value).toFixed(2);
const decode=row=>row&&({...row,payload:typeof row.payload==='string'?JSON.parse(row.payload):row.payload});
let installed=false;

async function detect() {
    const [[row]]=await db.query(`SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
        AND TABLE_NAME IN ('listing_price_update_settings','listing_price_update_jobs','listing_price_update_events','listing_import_refs')`);
    installed=Number(row.total)===4;
    return installed;
}
const available=()=>installed;

async function settings(connection=db) {
    if(!installed)return null;
    const [[row]]=await connection.query('SELECT enabled,max_rows,max_daily,max_table_mib FROM listing_price_update_settings WHERE id=1');
    return row;
}

function version(row,price=row.price,revision=row.review_version) {
    return 'v1.'+createHmac('sha256',process.env.SESSION_SECRET)
        .update(JSON.stringify([row.id,row.user_id,row.country_id,row.currency,money(price),Number(revision)]))
        .digest('base64url');
}

async function listingRows(userId,filter={},limit=500) {
    const params=[userId];
    const conditions=['l.user_id=?'];
    if(filter.ids){
        if(!filter.ids.length)return [];
        conditions.push('l.id IN (?)');params.push(filter.ids);
    }else{
        if(filter.category){conditions.push('l.category_id=?');params.push(filter.category);}
        if(filter.country){conditions.push('l.country_id=?');params.push(filter.country);}
        conditions.push('l.status IN (?)','l.moderation_locked=0','l.currency=co.currency',
            "NOT EXISTS(SELECT 1 FROM deals d WHERE d.reserved_listing_id=l.id AND d.status='accepted')");
        params.push(filter.status?[filter.status]:statuses);
    }
    params.push(limit);
    const [rows]=await db.query(`SELECT l.id,l.user_id,l.title,l.price,l.currency,l.country_id,l.category_id,l.review_version,
        l.status,l.moderation_locked,c.name AS category,co.name AS country_name,co.code AS country,co.currency AS country_currency,
        (SELECT r.external_id FROM listing_import_refs r WHERE r.listing_id=l.id AND r.user_id=l.user_id AND r.external_id NOT LIKE 'sha256:%' LIMIT 1) AS external_id,
        (SELECT i.image_path FROM listing_images i WHERE i.listing_id=l.id ORDER BY i.sort_order,i.id LIMIT 1) AS image,
        EXISTS(SELECT 1 FROM deals d WHERE d.reserved_listing_id=l.id AND d.status='accepted') AS reserved
        FROM listings l JOIN categories c ON c.id=l.category_id JOIN countries co ON co.id=l.country_id
        WHERE ${conditions.join(' AND ')} ORDER BY l.id LIMIT ?`,params);
    return rows;
}

async function exportRows(userId,query) {
    const config=await settings();
    const selected=query.ids===undefined?undefined:String(query.ids).split(',').map(value=>cleanId(value.trim()));
    if(selected&&(selected.some(id=>!id)||selected.length>config.max_rows))throw invalid();
    if(query.status&&!statuses.includes(query.status))throw invalid();
    const rows=await listingRows(userId,{ids:selected,category:cleanId(query.category),country:cleanId(query.country),status:query.status},10001);
    if(rows.length>10000)throw invalid();
    const editable=rows.filter(row=>statuses.includes(row.status)&&!row.moderation_locked&&!row.reserved&&row.currency===row.country_currency);
    return [headers,...editable.map(row=>[row.id,row.external_id,row.title,row.category,row.country,row.currency,money(row.price),'',version(row)])];
}

async function validate(userId,entries) {
    const byId=new Map((await listingRows(userId,{ids:[...new Set(entries.map(row=>row.id).filter(Boolean))]})).map(row=>[row.id,row]));
    const duplicates=new Map();
    for(const entry of entries)duplicates.set(entry.id,(duplicates.get(entry.id)||0)+1);
    return entries.map(entry=>{
        const listing=byId.get(entry.id);
        const row={...entry,title:listing?.title,image:localImage(listing?.image),current:listing?money(listing.price):null,currentCurrency:listing?.currency};
        if(!entry.id||!listing||!statuses.includes(listing.status)||listing.moderation_locked||listing.reserved)return {...row,state:'invalid',reason:'priceUpdateUnavailable'};
        if(duplicates.get(entry.id)>1)return {...row,state:'invalid',reason:'priceUpdateDuplicate'};
        if(entry.newPrice==='')return {...row,state:'unchanged'};
        const next=amount(entry.newPrice);
        if(next===null||entry.currency!==listing.currency||listing.currency!==listing.country_currency)return {...row,state:'invalid',reason:'priceUpdateInvalid'};
        if(entry.version!==version(listing))return {...row,state:'conflict',reason:'priceUpdateConflict'};
        return {...row,newPrice:money(next),state:next===Number(listing.price)?'unchanged':'ready'};
    });
}

async function savePreview(userId,filename,entries,undoOf=null) {
    const id=randomUUID();
    const rows=await validate(userId,entries);
    await transaction(async connection=>{
        const [[owner]]=await connection.execute("SELECT id FROM users WHERE id=? AND status='active' FOR UPDATE",[userId]);
        if(!owner)throw invalid('accountUnavailable',403);
        const [[count]]=await connection.execute('SELECT COUNT(*) AS n FROM listing_price_update_jobs WHERE user_id=? AND created_at>=CURRENT_TIMESTAMP-INTERVAL 1 DAY',[userId]);
        if(count.n>=30)throw invalid('listingImportDailyLimit',429);
        await connection.execute('INSERT INTO listing_price_update_jobs(id,user_id,filename,payload,undo_of) VALUES (?,?,?,?,?)',
            [id,userId,filename.slice(0,200),JSON.stringify(rows),undoOf]);
    });
    return id;
}

async function upload(userId,filename,table) {
    const required=['listing_id','currency','new_price','price_version'];
    const indexes=Object.fromEntries(required.map(key=>[key,table.headers.indexOf(key)]));
    if(required.some(key=>indexes[key]<0||table.headers.lastIndexOf(key)!==indexes[key]))throw invalid();
    return savePreview(userId,filename,table.rows.map(({line,cells})=>({
        line,id:cleanId(cells[indexes.listing_id]),currency:(cells[indexes.currency]||'').length===3?cells[indexes.currency]:'',
        newPrice:(cells[indexes.new_price]||'').slice(0,32),version:(cells[indexes.price_version]||'').slice(0,100)
    })));
}

async function job(userId,id) {
    if(!uuid.test(id))throw invalid('listingImportMissing',404);
    const [[row]]=await db.execute('SELECT * FROM listing_price_update_jobs WHERE id=? AND user_id=?',[id,userId]);
    if(!row)throw invalid('listingImportMissing',404);
    return decode(row);
}

async function undo(userId,id) {
    const original=await job(userId,id);
    if(original.status!=='done'||original.undo_of)throw invalid();
    const rows=original.payload.filter(row=>row.state==='created');
    if(!rows.length)throw invalid();
    return savePreview(userId,original.filename,rows.map(row=>({line:row.line,id:row.id,currency:row.currency,
        newPrice:row.current,version:row.appliedVersion})),original.id);
}

async function queue(userId,id,excluded) {
    await transaction(async connection=>{
        const [[owner]]=await connection.execute("SELECT id FROM users WHERE id=? AND status='active' FOR UPDATE",[userId]);
        if(!owner)throw invalid('accountUnavailable',403);
        const [[raw]]=await connection.execute('SELECT * FROM listing_price_update_jobs WHERE id=? AND user_id=? FOR UPDATE',[id,userId]);
        const current=decode(raw);
        if(!current)throw invalid('listingImportMissing',404);
        if(current.status!=='preview')return;
        const config=await settings(connection);
        if(!config.enabled||current.payload.length>config.max_rows)throw invalid();
        for(const row of current.payload)if(row.state==='ready'&&excluded.has(String(row.line)))row.state='skipped';
        if(!current.payload.some(row=>row.state==='ready'))throw invalid();
        await connection.execute("UPDATE listing_price_update_jobs SET status='queued',payload=? WHERE id=?",[JSON.stringify(current.payload),id]);
    });
}

async function processOne() {
    if(!(await settings())?.enabled)return;
    const gate=await db.getConnection();
    const key='euromarket-price-updates:'+process.env.DB_NAME;
    try{
        const [[lock]]=await gate.execute('SELECT GET_LOCK(?,0) AS acquired',[key]);
        if(lock.acquired!==1)return;
        const [[raw]]=await gate.query("SELECT * FROM listing_price_update_jobs WHERE status IN ('queued','running') ORDER BY created_at,id LIMIT 1");
        if(!raw)return;
        const current=decode(raw);
        await gate.execute("UPDATE listing_price_update_jobs SET status='running' WHERE id=?",[current.id]);
        for(const row of current.payload.filter(item=>item.state==='ready')){
            try {
                await transaction(async connection=>{
                    const listing=await lockEditable(connection,row.id,current.user_id);
                    const [[latest]]=await connection.execute('SELECT payload FROM listing_price_update_jobs WHERE id=? FOR UPDATE',[current.id]);
                    const saved=decode(latest).payload.find(item=>item.line===row.line);
                    if(saved.state!=='ready'){Object.assign(row,saved);return;}
                    const [[country]]=await connection.execute('SELECT currency FROM countries WHERE id=? LOCK IN SHARE MODE',[listing.country_id]);
                    if(listing.moderation_locked||country?.currency!==listing.currency)throw invalid('priceUpdateUnavailable');
                    if(row.version!==version(listing))throw invalid('priceUpdateConflict',409);
                    const [[count]]=await connection.execute('SELECT COUNT(*) AS n FROM listing_price_update_events WHERE user_id=? AND changed_at>=UTC_DATE()',[current.user_id]);
                    const config=await settings(connection);
                    if(!config.enabled)throw invalid('priceUpdatePaused');
                    if(count.n>=config.max_daily)throw invalid('listingImportDailyLimit');
                    const next=amount(row.newPrice);
                    if(next===null||row.currency!==listing.currency)throw invalid('priceUpdateInvalid');
                    await editListingPrice(connection,listing,money(next));
                    await connection.execute(`INSERT INTO listing_price_update_events
                        (job_id,listing_id,user_id,source,old_price,new_price,currency,changed_at)
                        VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,[current.id,listing.id,current.user_id,current.undo_of?'rollback':'bulk',listing.price,row.newPrice,listing.currency]);
                    row.appliedVersion=version(listing,next,Number(listing.review_version)+1);
                    row.state='created';
                    await connection.execute('UPDATE listing_price_update_jobs SET payload=? WHERE id=?',[JSON.stringify(current.payload),current.id]);
                });
            }catch(error){
                if(error.message==='priceUpdatePaused')return;
                const saved=(await job(current.user_id,current.id)).payload.find(item=>item.line===row.line);
                if(saved?.state==='created'){Object.assign(row,saved);continue;}
                delete row.appliedVersion;
                row.state=error.message==='priceUpdateConflict'?'conflict':'failed';
                row.reason=row.state==='conflict'?'priceUpdateConflict':
                    ['priceUpdateInvalid','listingImportDailyLimit'].includes(error.message)?error.message:'priceUpdateUnavailable';
                await gate.execute('UPDATE listing_price_update_jobs SET payload=? WHERE id=?',[JSON.stringify(current.payload),current.id]);
            }
        }
        await gate.execute("UPDATE listing_price_update_jobs SET status='done',finished_at=CURRENT_TIMESTAMP(3) WHERE id=?",[current.id]);
    }finally{
        try{await gate.execute('SELECT RELEASE_LOCK(?)',[key]);gate.release();}
        catch{gate.destroy();}
    }
}

module.exports={detect,available,settings,statuses,exportRows,upload,job,undo,queue,processOne,cleanId};

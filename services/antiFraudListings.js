const {randomBytes}=require('node:crypto');
const db=require('../config/db');
const transaction=require('../config/transaction');
const {level}=require('./antiFraudRules');
const {activeCountry}=require('./marketSettings');
const {readForAnalysis}=require('./listingImages');
const rules=require('./antiFraudListingRules');

const json=value=>typeof value==='string'?JSON.parse(value):value;
const batchSize=2;
const supported="l.status IN ('active','pending_review') AND l.moderation_locked=0";
const live=supported+" AND u.status='active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND "+activeCountry('l');
const photoLimit=10;
const parseSettings=row=>({...row,allowed_domains:json(row.allowed_domains),denied_domains:json(row.denied_domains)});

async function settings(connection=db){
    try{
        const [[row]]=await connection.query('SELECT * FROM anti_fraud_listing_settings WHERE id=1');
        return row?parseSettings(row):null;
    }catch(error){
        if(error.code==='ER_NO_SUCH_TABLE')return null;
        throw error;
    }
}

async function enqueue(connection,id,force=false){
    await connection.execute(
        'INSERT INTO anti_fraud_listing_queue(listing_id,force_review) VALUES (?,?) '+
        'ON DUPLICATE KEY UPDATE generation=generation+1,force_review=GREATEST(force_review,VALUES(force_review)),available_at=UTC_TIMESTAMP(3),attempts=0',
        [id,Number(force)]);
}

async function snapshot(id,connection=db){
    const [[listing]]=await connection.execute(
        'SELECT l.id,l.user_id,l.title,l.description,l.country_id,l.category_id,l.city_id,l.item_condition,l.currency,l.price,l.status,l.review_version,c.slug AS category_slug,'+
        '('+live+') AS eligible FROM listings l JOIN users u ON u.id=l.user_id JOIN categories c ON c.id=l.category_id WHERE l.id=?',[id]);
    if(!listing?.eligible)return {listing};
    const [attributes]=await connection.execute('SELECT field_key,text_value,number_value FROM listing_attributes WHERE listing_id=? ORDER BY field_key',[id]);
    const [photos]=await connection.execute('SELECT id,image_path FROM listing_images WHERE listing_id=? ORDER BY sort_order,id LIMIT '+photoLimit,[id]);
    const [translations]=await connection.execute(
        "SELECT locale,title,description FROM listing_translations WHERE listing_id=? AND status='ready' AND source_hash=? ORDER BY locale LIMIT 8",
        [id,rules.sha(Buffer.concat([Buffer.from(Buffer.byteLength(listing.title)+':'),Buffer.from(listing.title+listing.description)])).toString('hex')]);
    return {listing,attributes:attributes.map(row=>[row.field_key,rules.normalize(row.text_value??row.number_value)]),photos,translations};
}

async function photosFor(photos){
    const result=[];
    for(const image of photos){
        const pathHash=rules.sha(image.image_path);
        const [[cached]]=await db.execute('SELECT exact_hash,visual_hash FROM anti_fraud_image_hashes WHERE image_id=? AND path_hash=?',[image.id,pathHash]);
        let hashes;
        if(cached?.exact_hash)hashes={exact:cached.exact_hash,visual:cached.visual_hash};
        else {
            const data=await readForAnalysis(image.image_path);
            hashes=data?await rules.imageFingerprint(data):{exact:null,visual:null};
        }
        result.push({id:image.id,pathHash,...hashes});
    }
    return result;
}

async function candidates(keys,id){
    if(!keys.length)return [];
    const selects=keys.map(()=>'(SELECT listing_id,image_id FROM anti_fraud_listing_signatures WHERE signature=? AND listing_id<>? ORDER BY listing_id DESC,image_id DESC LIMIT 24)');
    const [rows]=await db.query('SELECT listing_id,image_id,COUNT(*) AS hits FROM ('+selects.join(' UNION ALL ')+
        ') af_hits GROUP BY listing_id,image_id ORDER BY hits DESC,listing_id DESC LIMIT 40',keys.flatMap(key=>[key,id]));
    return rows;
}

async function matchPhotos(listing,photos,distance){
    const matches=[];
    for(const image of photos){
        const entries=await candidates(rules.imageSignatures(image.exact,image.visual),listing.id);
        if(!entries.length)continue;
        const [rows]=await db.query(
            'SELECT h.exact_hash,h.visual_hash,h.path_hash,i.image_path,i.id,l.id AS listing_id,l.user_id '+
            'FROM anti_fraud_image_hashes h JOIN listing_images i ON i.id=h.image_id JOIN listings l ON l.id=i.listing_id '+
            'JOIN users u ON u.id=l.user_id WHERE i.id IN (?) AND '+live,[entries.map(row=>row.image_id)]);
        for(const row of rows){
            if(!row.path_hash.equals(rules.sha(row.image_path)))continue;
            const exact=Boolean(image.exact&&row.exact_hash?.equals(image.exact));
            const change=exact?0:image.visual&&row.visual_hash?rules.distance(image.visual,row.visual_hash):65;
            if(change<=distance)matches.push({image:image.id,match:row.id,listing:row.listing_id,sameSeller:row.user_id===listing.user_id,exact,distance:change});
        }
    }
    return matches.sort((a,b)=>Number(b.exact)-Number(a.exact)||a.distance-b.distance).slice(0,12);
}

async function matchText(listing,tokenSets,keys,images,attributesHash){
    const entries=await candidates(keys,listing.id);
    const ids=[...new Set([...entries.map(row=>row.listing_id),...images.map(row=>row.listing)])];
    if(!ids.length)return [];
    const [rows]=await db.query(
        'SELECT p.token_set,p.content_hash,l.id,l.user_id,l.price,l.currency FROM anti_fraud_listing_profiles p '+
        'JOIN listings l ON l.id=p.listing_id JOIN users u ON u.id=l.user_id '+
        'LEFT JOIN anti_fraud_listing_queue q ON q.listing_id=l.id '+
        'WHERE p.listing_id IN (?) AND l.category_id=? AND q.listing_id IS NULL AND '+live,
        [ids,listing.category_id]);
    const result=[];
    for(const row of rows){
        const sets=json(row.token_set);
        const similarity=Math.max(...tokenSets.flatMap(left=>sets.map(right=>rules.similarity(left,right))));
        if(similarity<0.72)continue;
        const photo=images.some(image=>image.listing===row.id);
        const sameSeller=row.user_id===listing.user_id;
        const sameAttributes=attributesHash.equals(row.content_hash);
        const samePrice=row.currency===listing.currency&&Math.abs(Number(row.price)-Number(listing.price))<=Number(listing.price)*0.2;
        const likelyCopy=(photo&&similarity>=0.78)||(similarity>=0.88&&sameAttributes&&samePrice&&Math.max(...tokenSets.map(tokens=>tokens.length))>=18);
        const kind=sameSeller?'republication':likelyCopy?'copy':'sharedProduct';
        result.push({listing:row.id,similarity:Math.round(similarity*100),kind,photo,sameAttributes,samePrice});
    }
    return result.sort((a,b)=>b.similarity-a.similarity).slice(0,12);
}

async function priceFor(listing,group){
    if(!group)return {count:0};
    const [rows]=await db.execute(
        'SELECT l.user_id,l.price FROM anti_fraud_listing_profiles p JOIN listings l ON l.id=p.listing_id JOIN users u ON u.id=l.user_id '+
        'LEFT JOIN anti_fraud_listing_queue q ON q.listing_id=l.id WHERE p.price_group=? AND l.id<>? AND l.user_id<>? '+
        "AND q.listing_id IS NULL AND l.status='active' AND "+live+
        ' AND l.updated_at>=UTC_TIMESTAMP(3)-INTERVAL 90 DAY AND l.price>0 ORDER BY p.listing_id DESC LIMIT 100',
        [group,listing.id,listing.user_id]);
    return {...rules.comparePrice(listing.price,rows),currency:listing.currency,price:Number(listing.price)};
}

function uniqueKeys(keys){return [...new Map(keys.map(key=>[key.toString('hex'),key])).values()];}

async function analyse(data,config,prior,force){
    const {listing,attributes,photos,translations}=data;
    const texts=[{title:listing.title,description:listing.description},...translations];
    const media=await photosFor(photos);
    const contentVersion=rules.sha(JSON.stringify([texts,config.version]));
    const fingerprint=rules.sha(JSON.stringify([
        contentVersion,listing.user_id,listing.country_id,listing.category_id,listing.city_id,listing.status,
        listing.item_condition,listing.price,listing.currency,listing.review_version,attributes,
        media.map(image=>[image.id,image.exact?.toString('hex')])
    ]));
    if(!force&&prior?.review_event&&prior.fingerprint.equals(fingerprint))return {fingerprint,unchanged:true};
    const current=prior?.text_version?.equals(contentVersion)?json(prior.text_cache):null;
    const cached=current||{
        tokens:texts.map(({title,description})=>rules.tokens(title,description,process.env.SESSION_SECRET)).filter(tokens=>tokens.length>=5),
        signals:texts.map(({title,description})=>rules.textSignals(title+'\n'+description,config))
    };
    const textKeys=uniqueKeys(cached.tokens.flatMap(rules.tokenSignatures));
    const attrHash=rules.sha(JSON.stringify(attributes));
    const priceGroup=rules.priceGroup(listing,attributes);
    const images=await matchPhotos(listing,media,config.image_distance);
    const duplicates=await matchText(listing,cached.tokens,textKeys,images,attrHash);
    const price=await priceFor(listing,priceGroup);
    const evidence={images,duplicates,price,flags:[...new Set(cached.signals.flatMap(item=>item.flags))],
        links:[...new Set(cached.signals.flatMap(item=>item.links))],photos:media.length,skippedPhotos:media.filter(item=>!item.exact).length};
    const {score,contributions,signals}=rules.grade(evidence);
    evidence.contributions=contributions;
    evidence.version=fingerprint.toString('hex').slice(0,12);
    const keys=[...textKeys.map(key=>[key,listing.id,0]),...media.flatMap(image=>rules.imageSignatures(image.exact,image.visual).map(key=>[key,listing.id,image.id]))];
    return {fingerprint,contentVersion,cached,media,keys,attrHash,priceGroup,evidence,score,signals};
}

async function complete(job,data,result,config,policy,notify){
    const {listing}=data;
    return transaction(async conn=>{
        const [[current]]=await conn.execute('SELECT id FROM listings WHERE id=? FOR UPDATE',[job.listing_id]);
        if(!current)return false;
        const [[pending]]=await conn.execute('SELECT generation,force_review FROM anti_fraud_listing_queue WHERE listing_id=? FOR UPDATE',[job.listing_id]);
        if(!pending||String(pending.generation)!==String(job.generation))return false;
        const [[versions]]=await conn.query('SELECT p.version,p.enabled,s.version AS settings_version FROM anti_fraud_policy p JOIN anti_fraud_listing_settings s ON s.id=p.id WHERE p.id=1');
        if(!versions?.enabled||versions.version!==policy.version||versions.settings_version!==config.version)return false;
        const [[prior]]=await conn.execute('SELECT fingerprint,review_event FROM anti_fraud_listing_profiles WHERE listing_id=?',[listing.id]);
        if(result?.unchanged&&prior?.review_event&&prior.fingerprint.equals(result.fingerprint)){
            await conn.execute('DELETE FROM anti_fraud_listing_queue WHERE listing_id=?',[listing.id]);
            return true;
        }
        await conn.execute('DELETE FROM anti_fraud_listing_signatures WHERE listing_id=?',[listing.id]);
        if(result){
            const risk=level(result.score,policy);
            const [event]=await conn.execute(
                'INSERT INTO anti_fraud_events(dedupe,kind,object_type,object_id,account_id,risky_link,evaluated_at,policy_version,score,risk,reasons) '+
                "VALUES (?,'listing_analysis','listing',?,?,?,UTC_TIMESTAMP(3),?,?,?,?)",
                [randomBytes(32),listing.id,listing.user_id,Number(Boolean(result.signals&rules.signalBits.link)),policy.version,result.score,risk,'[]']);
            await conn.execute('INSERT INTO anti_fraud_listing_reports(event_id,listing_id,country_id,category_id,review_version,settings_version,evidence,signals) VALUES (?,?,?,?,?,?,?,?)',
                [event.insertId,listing.id,listing.country_id,listing.category_id,listing.review_version,config.version,JSON.stringify(result.evidence),result.signals]);
            if(risk!=='low')await conn.execute('INSERT INTO anti_fraud_cases(event_id,account_id) VALUES (?,?)',[event.insertId,listing.user_id]);
            if(result.keys.length)await conn.query('INSERT IGNORE INTO anti_fraud_listing_signatures(signature,listing_id,image_id) VALUES ?',[result.keys]);
            if(result.media.length)await conn.query(
                'INSERT INTO anti_fraud_image_hashes(image_id,path_hash,exact_hash,visual_hash) VALUES ? '+
                'ON DUPLICATE KEY UPDATE path_hash=VALUES(path_hash),exact_hash=VALUES(exact_hash),visual_hash=VALUES(visual_hash)',
                [result.media.map(image=>[image.id,image.pathHash,image.exact,image.visual])]);
            await conn.execute(
                'INSERT INTO anti_fraud_listing_profiles(listing_id,fingerprint,price_group,token_set,content_hash,review_event,text_version,text_cache) VALUES (?,?,?,?,?,?,?,?) '+
                'ON DUPLICATE KEY UPDATE fingerprint=VALUES(fingerprint),price_group=VALUES(price_group),token_set=VALUES(token_set),'+
                'content_hash=VALUES(content_hash),review_event=VALUES(review_event),text_version=VALUES(text_version),text_cache=VALUES(text_cache)',
                [listing.id,result.fingerprint,result.priceGroup,JSON.stringify(result.cached.tokens),result.attrHash,event.insertId,result.contentVersion,JSON.stringify(result.cached)]);
            if(['high','critical'].includes(risk))await notify(conn,risk);
        }else await conn.execute('DELETE FROM anti_fraud_listing_profiles WHERE listing_id=?',[listing.id]);
        await conn.execute('DELETE FROM anti_fraud_listing_queue WHERE listing_id=?',[listing.id]);
        return true;
    });
}

async function backfill(config){
    if(config.backfill_done)return;
    await transaction(async conn=>{
        const [rows]=await conn.execute('SELECT l.id,('+supported+') AS eligible FROM listings l WHERE l.id>? ORDER BY l.id LIMIT 12',[config.backfill_cursor]);
        const ready=rows.filter(row=>row.eligible).map(row=>[row.id]);
        // FOREIGN KEY cascades remove work after deletion. Ignore a concurrent deletion during initial scan.
        if(ready.length)await conn.query('INSERT IGNORE INTO anti_fraud_listing_queue(listing_id) VALUES ?',[ready]);
        await conn.execute('UPDATE anti_fraud_listing_settings SET backfill_cursor=?,backfill_done=? WHERE id=1 AND version=?',
            [rows.at(-1)?.id||config.backfill_cursor,Number(rows.length<12),config.version]);
    });
}

const stats={lastBatch:0,checked:0,failures:0,ms:0};
async function tick(policy,pressure,notify,options={}){
    if(pressure()||!process.env.SESSION_SECRET)return 0;
    const config=await settings();
    if(!config)return 0;
    const started=performance.now();
    const [jobs]=await db.query('SELECT * FROM anti_fraud_listing_queue WHERE available_at<=UTC_TIMESTAMP(3) ORDER BY available_at,listing_id LIMIT '+batchSize);
    if(!jobs.length)await backfill(config);
    let completed=0;
    for(const job of jobs){
        if(pressure())break;
        try{
            const data=await snapshot(job.listing_id);
            if(!data.listing)continue;
            let result=null;
            if(data.listing.eligible){
                const [[prior]]=await db.execute('SELECT fingerprint,review_event,text_version,text_cache FROM anti_fraud_listing_profiles WHERE listing_id=?',[job.listing_id]);
                result=await analyse(data,config,prior,job.force_review);
            }
            if(options.beforeCommit)await options.beforeCommit(job);
            if(await complete(job,data,result,config,policy,notify))completed++;
        }catch(error){
            stats.failures++;
            await db.execute('UPDATE anti_fraud_listing_queue SET attempts=LEAST(attempts+1,100),'+
                'available_at=UTC_TIMESTAMP(3)+INTERVAL ? SECOND WHERE listing_id=? AND generation=?',
                [Math.min(3600,5*2**Math.min(10,job.attempts)),job.listing_id,job.generation]);
            require('./logError')('ANTI_FRAUD_LISTING',Object.assign(new Error('Listing analysis failed'),{code:error.code||'ERROR'}));
        }
    }
    stats.lastBatch=completed;
    stats.checked+=completed;
    stats.ms=Math.round(performance.now()-started);
    return completed;
}

module.exports={settings,enqueue,snapshot,tick,state:()=>({...stats})};

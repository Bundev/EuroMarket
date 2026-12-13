const db=require('../config/db');
const transaction=require('../config/transaction');
const model=require('../models/translations.model');
const queue=require('../services/listingTranslationQueue');
const i18n=require('../services/i18n');
const seo=require('../services/seo');

const idOf=value=>/^[1-9]\d{0,9}$/.test(value||'') && Number(value)<=4294967295 ? Number(value) : null;
const own=async (id,owner,conn=db,lock=false)=>{
    const [[listing]]=await conn.execute("SELECT l.id,l.title,l.description,l.status,(SELECT a.text_value FROM listing_attributes a WHERE a.listing_id=l.id AND a.field_key='device_color') AS color FROM listings l WHERE l.id=? AND l.user_id=?"+(lock?' FOR UPDATE':''),
        [id,owner]);
    return listing;
};
const path=id=>'/listings/'+id+'/translations';

async function page(req,res){
    const id=idOf(req.params.id);
    if(!id || !await queue.installed())return res.sendStatus(404);
    const listing=await own(id,req.session.user.id);
    if(!listing)return res.sendStatus(404);
    const [rows]=await db.execute('SELECT locale,source_locale,title,description,source_hash,status,error_code,translated_at,provider,next_attempt_at,attributes_json FROM listing_translations WHERE listing_id=?',[id]);
    const language=i18n.valid(req.query.language)?req.query.language:res.locals.contentLocale.language;
    const hash=model.fingerprint(listing);
    const current=rows.find(row=>row.locale===language);
    const localized=current?.attributes_json;
    const color=(typeof localized==='string'?JSON.parse(localized):localized)?.device_color?.value;
    const state=await queue.policy();
    const enabled=await require('../services/marketSettings').publicLanguages();
    res.locals.pageBreadcrumbs=require('../services/breadcrumbs').trail({name:res.locals.tr('listings'),path:'/my-listings',literal:true},
        {name:res.locals.tr('translations'),path:path(id),literal:true});
    return res.render('pages/listing-translations',{listing,language,languages:i18n.languages,current,rows,hash,color,
        retriable:state.enabled&&state.languages.includes(language)&&enabled.public.includes(language)&&current?.provider!=='manual',
        originalUrl:seo.listingPath(listing),formPath:path(id)});
}

function content(input){
    const title=typeof input.title==='string'?input.title.trim():'';
    const description=typeof input.description==='string'?input.description.trim():'';
    const color=typeof input.color==='string'?input.color.trim():'';
    return title&&description&&title.length<=200&&description.length<=12000&&color.length<=100&&
        !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(title+description+color)?{title,description,color}:null;
}

async function save(req,res){
    const id=idOf(req.params.id),language=req.body?.language;
    if(!id||!i18n.valid(language)||!await queue.installed())return res.sendStatus(404);
    if(req.body.action==='retry'){
        await queue.requestTranslation(id,language,{owner:req.session.user.id});
    }else{
        const text=content(req.body);
        if(!text)return res.status(400).send(res.locals.tr('autoTranslationInvalid'));
        const outcome=await transaction(async conn=>{
            const listing=await own(id,req.session.user.id,conn,true);
            if(!listing)return 404;
            const hash=model.fingerprint(listing);
            if(hash!==req.body.source_hash)return 409;
            const source=model.detect(listing.title+' '+listing.description);
            if(source===language)return 400;
            // Seller submissions are reviewed by the existing admin editor.
            const attributes=text.color&&listing.color?JSON.stringify({device_color:{original:listing.color,value:text.color}}):null;
            await conn.execute("INSERT INTO listing_translations(listing_id,locale,source_locale,title,description,status,source_hash,provider,attributes_json,translated_at) "+
                "VALUES (?,?,?,?,?,'pending',?,'manual',?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE source_locale=VALUES(source_locale),"+
                "title=VALUES(title),description=VALUES(description),status='pending',source_hash=VALUES(source_hash),provider='manual',"+
                "attributes_json=VALUES(attributes_json),auto_hash=NULL,attempts=0,next_attempt_at=NULL,lease_until=NULL,lease_id=NULL,error_code=NULL,translated_at=VALUES(translated_at)",
                [id,language,source,text.title,text.description,hash,attributes]);
            return 303;
        });
        if(outcome!==303)return res.sendStatus(outcome);
    }
    return res.redirect(303,path(id)+'?'+new URLSearchParams({language}));
}

async function flag(req,res){
    const id=idOf(req.params.id),{language,reason}=req.body||{};
    if(!id||!i18n.valid(language)||!['meaning','details','language'].includes(reason))return res.sendStatus(400);
    if(!await queue.installed())return res.sendStatus(404);
    const [[listing]]=await db.execute("SELECT l.id,l.title FROM listing_translations t JOIN listings l ON l.id=t.listing_id "+
        "JOIN users u ON u.id=l.user_id AND u.status='active' JOIN countries co ON co.id=l.country_id AND co.is_active=1 "+
        "WHERE t.listing_id=? AND t.locale=? AND t.status='ready' AND l.status='active' AND l.moderation_locked=0 "+
        "AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) "+
        "AND BINARY t.source_hash=BINARY SHA2(CONCAT(OCTET_LENGTH(l.title),':',l.title,l.description),256)",[id,language]);
    if(!listing)return res.sendStatus(404);
    await db.execute('INSERT IGNORE INTO listing_translation_flags(listing_id,locale,reporter_id,reason) VALUES (?,?,?,?)',
        [id,language,req.session.user.id,reason]);
    require('../middleware/toasts').flash(req,'success',res.locals.tr('autoTranslationReported'));
    return res.redirect(303,res.locals.localPath(seo.listingPath(listing)));
}

module.exports={page,save,flag};

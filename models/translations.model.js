const crypto = require('node:crypto');
const db = require('../config/db');
const { mutate } = require('./admin.model');

const fingerprint = listing => crypto.createHash('sha256')
    .update(Buffer.byteLength(listing.title) + ':' + listing.title + listing.description).digest('hex');
const detect = text => {
    if (/[іїєґ]/iu.test(text)) return 'uk';
    if (/[ыэъё]/iu.test(text)) return 'ru';
    if (/[äöüß]/iu.test(text)) return 'de';
    if (/[ąćęłńóśźż]/iu.test(text)) return 'pl';
    if (/[ñ¿¡]/iu.test(text)) return 'es';
    const words=text.toLocaleLowerCase().match(/\p{L}+/gu)||[];
    const signals={
        uk:/^(і|та|для|стан|продам|працює|новий|колір|ціна|вживаний)$/,
        ru:/^(и|для|состояние|продам|работает|новый|цвет|цена|доставка)$/,
        de:/^(und|die|der|mit|für|zustand|verkaufe|gebraucht|abholung|farbe)$/,
        pl:/^(oraz|jest|dla|sprzedam|używany|odbior|kolor|stan|cena|wysyłka)$/,
        en:/^(the|and|with|for|condition|selling|used|collection|colour|delivery)$/,
        fr:/^(avec|pour|vend|neuf|état|livraison|couleur|dans)$/,
        es:/^(con|para|vendo|estado|entrega|color|nuevo|usado)$/,
        it:/^(con|per|vendo|stato|consegna|colore|nuovo|usato)$/
    };
    const ranked=Object.entries(signals).map(([code,pattern])=>[code,words.filter(word=>pattern.test(word)).length])
        .sort((a,b)=>b[1]-a[1]);
    return ranked[0][1]>=2 && ranked[0][1]>ranked[1][1] ? ranked[0][0] : null;
};
const categoryWords = require('../services/publicCache').createCache('category translations', { limit:8, ttl:30000 });
async function localizeCategories(tree, language) {
    if (!language || language === 'ru' || !tree.length) return tree;
    const byId = await categoryWords.get(language,async()=>{
        const [rows] = await db.execute('SELECT category_id,name,description,seo_title,seo_description FROM category_translations WHERE locale=?',[language]);
        return new Map(rows.map(row => [row.category_id,row]));
    });
    return tree.map(item => {
        const row = byId.get(item.id);
        return row ? { ...item, originalName:item.name, name:row.name, description:row.description || item.description,
            seoTitle:row.seo_title, seoDescription:row.seo_description, translated:true } : item;
    });
}
async function listingText(listing, language) {
    if (!language) return null;
    const attributeColumn=await require('../services/listingTranslationQueue').installed()?',attributes_json':'';
    const [[row]] = await db.execute(
        "SELECT title,description,provider,source_hash"+attributeColumn+" FROM listing_translations WHERE listing_id=? AND locale=? AND status='ready' AND title<>'' AND description<>''",
        [listing.id,language]);
    return row?.source_hash === fingerprint(listing) ? row : null;
}
async function listingLanguages(listing,exact=false) {
    const [rows] = await db.execute("SELECT locale,source_locale FROM listing_translations WHERE listing_id=? AND status='ready' AND title<>'' AND description<>'' AND source_hash=?",
        [listing.id,fingerprint(listing)]);
    return variantLanguages(rows,exact);
}
function variantLanguages(rows,exact){
    const {valid}=require('../services/i18n');
    const source=[...new Set(rows.map(row=>row.source_locale).filter(valid))];
    return {languages:[...new Set([...rows.map(row=>row.locale).filter(valid),...(exact&&source.length===1?source:[])])],exact:exact&&source.length===1};
}
async function categoryLanguages(id) {
    const [rows] = await db.execute('SELECT locale FROM category_translations WHERE category_id=?',[id]);
    return rows.map(item => item.locale);
}
async function save(actor, kind, id, language, values, key) {
    const isListing = kind === 'listing';
    const queued=isListing && await require('../services/listingTranslationQueue').installed();
    await mutate(actor, 'translate_' + kind,id, 'Locale: ' + language,key,async connection => {
        const [[source]] = await connection.execute(
            isListing ? 'SELECT title,description,status FROM listings WHERE id=? FOR UPDATE' : 'SELECT name FROM categories WHERE id=? FOR UPDATE',[id]);
        if (!source) throw Object.assign(new Error('Запись не найдена.'),{status:404});
        const table = isListing ? 'listing_translations' : 'category_translations';
        const column = isListing ? 'listing_id' : 'category_id';
        const [[before]] = await connection.execute('SELECT * FROM ' + table + ' WHERE ' + column + '=? AND locale=? FOR UPDATE',[id,language]);
        if (isListing) {
            if (source.status !== 'active') throw Object.assign(new Error('Перевод доступен для опубликованного объявления.'),{status:409});
            if (values.sourceHash !== fingerprint(source)) throw Object.assign(new Error('Оригинал изменился. Обновите форму.'),{status:409});
            const approved=before && before.source_hash===fingerprint(source) && before.title===values.name && before.description===values.description && values.status==='ready';
            await connection.execute(
                `INSERT INTO listing_translations(listing_id,locale,source_locale,title,description,status,source_hash,provider,translated_at)
                 VALUES (?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE source_locale=VALUES(source_locale),
                 title=VALUES(title),description=VALUES(description),status=VALUES(status),source_hash=VALUES(source_hash),
                 provider=VALUES(provider),translated_at=VALUES(translated_at)`,
                [id,language,values.sourceLocale || detect(source.title + ' ' + source.description),values.name,values.description,
                    values.status,fingerprint(source),approved?before.provider:'manual']);
            if(!approved && queued)await connection.execute(
                'UPDATE listing_translations SET attributes_json=NULL,auto_hash=NULL,next_attempt_at=NULL,lease_id=NULL,lease_until=NULL,error_code=NULL WHERE listing_id=? AND locale=?',[id,language]);
        } else {
            await connection.execute(`INSERT INTO category_translations(category_id,locale,name,description,seo_title,seo_description)
                VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),description=VALUES(description),
                seo_title=VALUES(seo_title),seo_description=VALUES(seo_description)`,
                [id,language,values.name,values.description,values.seoTitle,values.seoDescription]);
        }
        return { before:before || null,after:{ locale:language,name:values.name,status:values.status } };
    });
    if (!isListing) categoryWords.invalidate();
}
module.exports = { listingText, listingLanguages, variantLanguages, localizeCategories, categoryLanguages, fingerprint, detect, save };

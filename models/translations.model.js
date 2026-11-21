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
    return null;
};
async function localizeCategories(tree, language) {
    if (!language || language === 'ru' || !tree.length) return tree;
    const [rows] = await db.execute('SELECT category_id,name,description,seo_title,seo_description FROM category_translations WHERE locale=?',[language]);
    const byId = new Map(rows.map(row => [row.category_id,row]));
    return tree.map(item => {
        const row = byId.get(item.id);
        return row ? { ...item, originalName:item.name, name:row.name, description:row.description || item.description,
            seoTitle:row.seo_title, seoDescription:row.seo_description, translated:true } : item;
    });
}
async function listingText(listing, language) {
    if (!language) return null;
    const [[row]] = await db.execute(
        "SELECT title,description,provider,source_hash FROM listing_translations WHERE listing_id=? AND locale=? AND status='ready'",
        [listing.id,language]);
    return row?.source_hash === fingerprint(listing) ? row : null;
}
async function listingLanguages(listing) {
    const [rows] = await db.execute("SELECT locale FROM listing_translations WHERE listing_id=? AND status='ready' AND source_hash=?",
        [listing.id,fingerprint(listing)]);
    return rows.map(item => item.locale);
}
async function categoryLanguages(id) {
    const [rows] = await db.execute('SELECT locale FROM category_translations WHERE category_id=?',[id]);
    return rows.map(item => item.locale);
}
async function save(actor, kind, id, language, values, key) {
    const isListing = kind === 'listing';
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
            await connection.execute(
                `INSERT INTO listing_translations(listing_id,locale,source_locale,title,description,status,source_hash,provider,translated_at)
                 VALUES (?,?,?,?,?,?,?,'manual',CURRENT_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE source_locale=VALUES(source_locale),
                 title=VALUES(title),description=VALUES(description),status=VALUES(status),source_hash=VALUES(source_hash),
                 provider=VALUES(provider),translated_at=VALUES(translated_at)`,
                [id,language,values.sourceLocale || detect(source.title + ' ' + source.description),values.name,values.description,
                    values.status,fingerprint(source)]);
        } else {
            await connection.execute(`INSERT INTO category_translations(category_id,locale,name,description,seo_title,seo_description)
                VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),description=VALUES(description),
                seo_title=VALUES(seo_title),seo_description=VALUES(seo_description)`,
                [id,language,values.name,values.description,values.seoTitle,values.seoDescription]);
        }
        return { before:before || null,after:{ locale:language,name:values.name,status:values.status } };
    });
}
module.exports = { listingText, listingLanguages, localizeCategories, categoryLanguages, fingerprint, detect, save };

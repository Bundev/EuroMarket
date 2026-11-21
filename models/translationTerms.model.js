const db = require('../config/db');
const { mutate } = require('./admin.model');
const cache = new Map();
let terms;

async function attributes(locale) {
    if (!locale || locale === 'ru') return new Map();
    const previous = cache.get(locale);
    if (previous?.expires > Date.now()) return previous.data;
    const [rows] = await db.execute('SELECT field_key,part,source_value,translated_text FROM attribute_translations WHERE locale=?',[locale]);
    const data = new Map(rows.map(row => [[row.field_key,row.part,row.source_value].join('\0'),row.translated_text]));
    cache.set(locale,{ expires:Date.now()+60000,data });
    return data;
}
async function equivalents() {
    if (terms?.expires > Date.now()) return terms.data;
    const [rows] = await db.query('SELECT term,concept FROM search_concept_terms ORDER BY term LIMIT 500');
    const data = new Map(rows.map(row => [row.term,row.concept]));
    terms = { data,expires:Date.now()+60000 };
    return data;
}
async function saveAttribute(actor,input,key) {
    const { locale,field,part,source,text } = input;
    await mutate(actor,'translate_attribute',0,[locale,field,part,source].join(' / '),key,async connection => {
        const [[before]] = await connection.execute(
            'SELECT translated_text FROM attribute_translations WHERE locale=? AND field_key=? AND part=? AND source_value=? FOR UPDATE',
            [locale,field,part,source]);
        await connection.execute(`INSERT INTO attribute_translations(locale,field_key,part,source_value,translated_text)
            VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE translated_text=VALUES(translated_text)`,[locale,field,part,source,text]);
        return { before:before || null,after:input };
    });
    cache.delete(locale);
}
async function saveTerm(actor,term,concept,key) {
    await mutate(actor,'translate_search_term',0,term,key,async connection => {
        const [[before]] = await connection.execute('SELECT concept FROM search_concept_terms WHERE term=? FOR UPDATE',[term]);
        if (!before) {
            const [[count]] = await connection.query('SELECT COUNT(*) AS total FROM search_concept_terms');
            if (Number(count.total)>=500) throw Object.assign(new Error('Достигнут лимит поискового словаря.'),{status:409});
        }
        await connection.execute('INSERT INTO search_concept_terms(term,concept) VALUES (?,?) ON DUPLICATE KEY UPDATE concept=VALUES(concept)',[term,concept]);
        return { before:before || null,after:{ term,concept } };
    });
    terms = null;
}
module.exports = { attributes,equivalents,saveAttribute,saveTerm };

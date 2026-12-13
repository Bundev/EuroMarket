const { randomUUID } = require('node:crypto');
const db = require('../config/db');
const model = require('../models/translations.model');
const { valid, languages } = require('../services/i18n');
const { flash } = require('../middleware/toasts');
const terms = require('../models/translationTerms.model');
const { fieldsByKey } = require('../services/listingAttributes');
const concepts = require('../services/searchConcepts');
const { normalize } = require('../services/smartSearch');

const readId = value => typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 4294967295 ? Number(value) : null;
const kindOf = value => ['category','listing','attribute','term','automatic'].includes(value) ? value : 'category';
async function page(req,res) {
    const kind = kindOf(req.query.kind);
    const language = valid(req.query.language) ? req.query.language : 'en';
    if(kind==='automatic')return res.render('admin/translation-automatic',{kind,language,languages,
        dashboard:await require('../services/listingTranslationQueue').dashboard(),key:randomUUID()});
    if (kind === 'attribute' || kind === 'term') {
        const field = typeof req.query.field === 'string' && fieldsByKey.has(req.query.field) ? req.query.field : 'condition';
        const [existing] = kind === 'attribute'
            ? await db.execute('SELECT part,source_value,translated_text FROM attribute_translations WHERE locale=? AND field_key=?',[language,field])
            : await db.query('SELECT term,concept FROM search_concept_terms ORDER BY term LIMIT 500');
        return res.render('admin/translation-terms',{ kind,language,languages,field,fieldsByKey,concepts:concepts.slugs,existing,key:randomUUID() });
    }
    const id = readId(req.query.id);
    const isListing = kind === 'listing';
    const [categories] = isListing ? [[]] : await db.query('SELECT id,name FROM categories ORDER BY sort_order,id');
    let source, current;
    if (id) {
        [[source]] = await db.execute(isListing ? 'SELECT title AS name,title,description,status FROM listings WHERE id=?' :
            'SELECT name,description FROM categories WHERE id=?',[id]);
        if (!source) return res.sendStatus(404);
        [[current]] = await db.execute(isListing
            ? 'SELECT title AS name,description,status,source_locale,source_hash,provider,translated_at FROM listing_translations WHERE listing_id=? AND locale=?'
            : 'SELECT name,description,seo_title,seo_description FROM category_translations WHERE category_id=? AND locale=?',[id,language]);
    }
    res.render('admin/translations',{ kind,language,id,categories,source,current,languages,key:randomUUID(),
        hash:isListing && source ? model.fingerprint(source) : '' });
}

async function save(req,res) {
    const { kind,language,source_locale,request_key:key,source_hash, status = 'ready' } = req.body || {};
    if (typeof key !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)) return res.sendStatus(400);
    const actor = Number(res.locals.admin.id);
    if (kind === 'attribute') {
        const { field, part, source = '', text } = req.body;
        const definition = fieldsByKey.get(field);
        if (!valid(language) || language === 'ru' || !definition || !['label','value','hint','unit'].includes(part) ||
            typeof text !== 'string' || !text.trim() || text.length > 300 ||
            (['value','hint'].includes(part) ? !definition.options?.some(option => (option.code || option) === source) : source !== '')) {
            return res.sendStatus(400);
        }
        await terms.saveAttribute(actor,{ locale:language,field,part,source,text:text.trim() },key.toLowerCase());
        return res.redirect(303,'/admin/translations?' + new URLSearchParams({kind,field,language}));
    }
    if (kind === 'term') {
        const term = typeof req.body.term === 'string' ? normalize(req.body.term) : '';
        if (!/^[\p{L}\p{N}]{2,40}$/u.test(term) || !concepts.slugs.includes(req.body.concept)) return res.sendStatus(400);
        await terms.saveTerm(actor,term,req.body.concept,key.toLowerCase());
        return res.redirect(303,'/admin/translations?kind=term');
    }
    const id = readId(req.body?.id);
    const isListing = kind === 'listing';
    const values = {};
    for (const [input,output,max] of [['name','name',isListing ? 200 : 150],['description','description',isListing ? 12000 : 1000],
        ['seo_title','seoTitle',160],['seo_description','seoDescription',255]]) {
        const value = req.body?.[input] ?? '';
        if (typeof value !== 'string' || value.length > max) return res.sendStatus(400);
        values[output] = value.trim();
    }
    if (!id || !['category','listing'].includes(kind) || !valid(language) ||
        (isListing && (!['ready','pending','failed'].includes(status) || typeof source_hash !== 'string' ||
            !/^[a-f0-9]{64}$/.test(source_hash) || (source_locale && !valid(source_locale)))) ||
        ((!isListing || status === 'ready') && !values.name)) return res.sendStatus(400);
    await model.save(actor, kind,id,language,{
        ...values,status,sourceHash:source_hash,sourceLocale:source_locale
    },key.toLowerCase());
    flash(req,'success','Перевод сохранён.');
    res.redirect(303,'/admin/translations?' + new URLSearchParams({kind,id,language}));
}
async function automatic(req,res){
    const {action,id,language,request_key:key}=req.body||{};
    const queue=require('../services/listingTranslationQueue');
    if(action==='retry'){
        if(!readId(id)||!valid(language))return res.sendStatus(400);
        await queue.requestTranslation(readId(id),language,{admin:true});
    }else if(action==='save'&&typeof key==='string'&&/^[0-9a-f-]{36}$/i.test(key)){
        await queue.savePolicy(res.locals.admin.id,req.body,key);
    }else return res.sendStatus(400);
    return res.redirect(303,'/admin/translations?kind=automatic');
}
module.exports = { page, save, automatic };

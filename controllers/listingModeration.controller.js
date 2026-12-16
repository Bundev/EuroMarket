const crypto = require('node:crypto');
const db = require('../config/db');
const moderation = require('../models/listingModeration.model');
const { decideListing, counters } = require('../models/admin.model');
const { getAllCategories, getCategoryAncestors } = require('../models/category.model');
const cardCategories = require('../services/cardCategories');
const { getImagesByListingId } = require('../models/listingImage.model');
const { validateForReview } = require('../services/listingImages');
const { flash } = require('../middleware/toasts');
const { getListingById } = require('../models/listing.model');
const listingAttributes = require('../models/listingAttributes.model');
const reportReasons = require('../config/reportReasons');

function id(value) {
    return typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 4294967295 ? Number(value) : null;
}

async function queue(req, res) {
    const country = id(req.query.country);
    const category = id(req.query.category);
    const { tab = 'pending', sort = 'waiting', sellerStatus = '', reported = '', reason = '', created = '', updated = '' } = req.query;
    const invalidDate = value => value !== '' && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(value).toJSON()?.slice(0,10) !== value);
    if ((req.query.country && !country) || (req.query.category && !category) || typeof tab !== 'string' || !Object.hasOwn(moderation.tabs,tab) ||
        typeof sort !== 'string' || !Object.hasOwn(moderation.orders,sort) || !['','active','blocked'].includes(sellerStatus) ||
        !['','yes','no'].includes(reported) || (reason !== '' && (typeof reason !== 'string' || !Object.hasOwn(moderation.reasons,reason))) || invalidDate(created) || invalidDate(updated)) {
        return res.status(400).send((res.locals.tr?.('invalidModerationFilters') ?? 'Проверьте фильтры очереди.'));
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0,100) : '';
    const filters = {country,category,tab,sort,sellerStatus,reported,reason,created,updated,q};
    const [[countries], categories, result] = await Promise.all([
        db.query('SELECT id,code,name FROM countries ORDER BY name'),
        getAllCategories({ includeInactive: true }),
        moderation.queue({ page: id(req.query.page) || 1, ...filters })
    ]);
    const link = (path, extra = {}) => path + '?' + new URLSearchParams(Object.entries({...filters,...extra}).filter(([,value])=>value));
    res.render('admin/moderation', { ...result, countries, categories: categories.filter(item => item.is_active), filters, tabs:Object.keys(moderation.tabs), reasons: moderation.reasons, link,
        cardCategory: await cardCategories(categories), requestKey: () => crypto.randomUUID() });
}

async function detail(req,res) {
    const listingId=id(req.params.id);
    const item=listingId && await getListingById(listingId);
    if(!item)return res.status(404).send(res.locals.tr('listingNotFoundSentence'));
    const [photos, history, values, presentation, categories, listingRisk] = await Promise.all([
        getImagesByListingId(listingId), moderation.history(listingId), listingAttributes.load([listingId]),
        moderation.detailPresentation(listingId),
        getAllCategories({includeInactive:true}).then(tree => require('../models/translations.model')
            .localizeCategories(tree,res.locals.contentLocale.language)),
        require('./antiFraudListings.admin').moderation(listingId)
    ]);
    const characteristics=listingAttributes.formatted(values.get(listingId),item.item_condition,{text:res.locals.attributeText,number:res.locals.number});
    const query = new URLSearchParams(req.query).toString();
    const back = '/admin/moderation' + (query ? '?' + query : '');
    const category = categories.find(entry => Number(entry.id) === Number(item.category_id));
    const categoryPath = category ? getCategoryAncestors(category,categories).map(entry => entry.name).join(' / ') : item.category_name;
    const breadcrumbs = res.locals.pageBreadcrumbs;
    breadcrumbs[2] = {...breadcrumbs[2],path:back};
    res.render('admin/moderation-detail',{item,photos,history,characteristics,presentation,categoryPath,listingRisk,
        requestKey:()=>crypto.randomUUID(),reasons:moderation.reasons,reportReasons,back});
}

const localError = (status,key) => Object.assign(new Error(key),{status,key});

async function applyDecision(actor, listingId, version, mode, reason, key, code, internal) {
    let photosChecked = false,owner;
    if (mode === 'approve') {
        const [[listing]] = await db.execute(
            `SELECT l.status,l.review_version,l.moderation_locked,l.user_id,u.status AS seller_status
             FROM listings l JOIN users u ON u.id=l.user_id WHERE l.id=?`, [listingId]);
        if (listing?.status === 'pending_review' && Number(listing.review_version) === version && !listing.moderation_locked && listing.seller_status === 'active') {
            for (const image of await getImagesByListingId(listingId)) {
                try { await validateForReview(image.image_path); }
                catch (error) {
                    if (error.status === 400) throw localError(409,'moderationBadPhoto');
                    if (error.status === 503) throw localError(503,'photoCheckBusy');
                    throw error;
                }
            }
            photosChecked = true;
            owner=listing.user_id;
        }
    }
    await decideListing(actor,listingId,version,mode,reason || 'Проверка пройдена',key.toLowerCase(),photosChecked,{code,internal});
    if(mode==='approve'&&owner)require('../services/antiFraud').observe('listing_publish',{account:owner,object:listingId,key:version});
}

const validKey = key => typeof key === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key);
function decisionFields(body) {
    const { mode, code = 'other', internal = '' } = body || {};
    const reason=typeof body?.reason==='string'?body.reason.trim():'';
    if (!['approve','reject','correct'].includes(mode) || reason.length>450 || mode!=='approve'&&!reason ||
        typeof code!=='string' || !Object.hasOwn(moderation.reasons,code) || typeof internal!=='string' || internal.length>1000) return null;
    return {mode,reason,code,internal:internal.trim()};
}

async function decide(req, res) {
    const listingId = id(req.params.id);
    const version = id(req.body?.version);
    const key = req.body?.request_key;
    const fields = decisionFields(req.body);
    if (!listingId || !version || !validKey(key) || !fields) {
        return res.status(400).send((res.locals.tr?.('moderationCheckVersionAndReason') ?? 'Проверьте версию объявления и укажите причину отклонения.'));
    }
    const {mode,reason,code,internal}=fields;
    try { await applyDecision(Number(res.locals.admin.id),listingId,version,mode,reason,key,code,internal); }
    catch(error){ if(error.key)return res.status(error.status).send(res.locals.tr(error.key));throw error; }
    flash(req,'success',mode==='approve'?'Объявление одобрено и опубликовано.':mode==='correct'?res.locals.tr('modCorrectionNotice'):'Объявление отклонено.');
    const back = req.body.back;
    res.redirect(303, typeof back==='string' && /^\/admin\/moderation(?:\?[^\r\n#]*)?$/.test(back) ? back : '/admin/moderation');
}

async function bulk(req,res){
    const fields=decisionFields(req.body);
    const chosen=req.body?.selected;
    const rows=(Array.isArray(chosen)?chosen:chosen?[chosen]:[]).map(value=>typeof value==='string'?value.split(':'):[]);
    if(!fields||!rows.length||rows.length>10||rows.some(row=>row.length!==3||!id(row[0])||!id(row[1])||!validKey(row[2]))||new Set(rows.map(row=>row[0])).size!==rows.length){
        return res.status(400).send(res.locals.tr('modBatchInvalid'));
    }
    const {mode,reason,code,internal}=fields;
    const results=[];
    for(const [listingId,version,key] of rows){
        let result='modBatchDone';
        try { await applyDecision(Number(res.locals.admin.id),id(listingId),id(version),mode,reason,key,code,internal); }
        catch(error){
            result=error.status===409?'modBatchConflict':error.status===404?'modBatchSkipped':'modBatchError';
            if(!error.status)require('../services/logError')('LISTING_MODERATION_BATCH',error);
        }
        results.push({listingId,result});
    }
    res.render('admin/moderation-batch',{results,adminCounts:await counters()});
}

module.exports = { queue, detail, decide, bulk };

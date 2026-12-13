const router = require('express').Router();
const auth = require('../middleware/auth');
const analytics = require('../models/listingAnalytics.model');
const db = require('../config/db');
const { trail } = require('../services/breadcrumbs');

const dayMs = 86400000;
const dateKey = timestamp => new Date(timestamp).toISOString().slice(0,10);
const statuses = {draft:'listingDraft',active:'listingActive',pending_review:'awaitingModeration',rejected:'listingRejected',sold:'sold',archived:'listingArchived'};
const topMetrics = ['views','favorites','phones','contacts'];

function parsePeriod(query, now = Date.now()) {
    const period = query.period ?? '30';
    const top = query.top ?? 'views';
    if (!['1','7','30','90','custom'].includes(period) || !topMetrics.includes(top)) return null;
    const today = Math.floor(now / dayMs) * dayMs;
    const earliest = today - 89 * dayMs;
    let end = today + dayMs;
    let start = end - Number(period) * dayMs;
    if (period === 'custom') {
        const dates = [query.from,query.to];
        if (!dates.every(value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
            && Number.isFinite(Date.parse(value)) && dateKey(Date.parse(value)) === value)) return null;
        [start,end] = dates.map(value => Date.parse(value));
        end += dayMs;
    }
    if (start < earliest || end > today + dayMs || start >= end) return null;
    return { period,top,start:dateKey(start),end:dateKey(end),last:dateKey(end-dayMs),minimum:dateKey(earliest),today:dateKey(today),
        previous:start - (end-start) >= earliest ? dateKey(start-(end-start)) : null };
}

async function report(req,res) {
    const api = req.path.startsWith('/api/');
    res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'});
    const fail = (status,key) => api ? res.status(status).json({error:res.locals.tr(key)}) : res.status(status).send(res.locals.tr(key));
    const period = parsePeriod(req.query);
    const { q = '', status = '', category = '', sort = '', page = '1' } = req.query;
    const invalid = !period || typeof q !== 'string' || q.length > 100 || (status && !Object.hasOwn(statuses,status)) ||
        typeof status !== 'string' || typeof category !== 'string' || category && !/^[1-9]\d{0,9}$/.test(category) ||
        typeof page !== 'string' || !/^[1-9]\d{0,8}$/.test(page) || sort && !analytics.metrics.includes(sort);
    if (api && invalid) return fail(400,'analyticsInvalidPeriod');
    const owner = req.session.user.id;
    const id = req.params.id;
    const item = id && /^[1-9]\d{0,9}$/.test(id) ? await analytics.listing(owner,id) : null;
    if (id && !item) return fail(404,'listingNotFound');
    const filters = {
        q:typeof q==='string' ? q.slice(0,100) : '',
        status:typeof status==='string' && Object.hasOwn(statuses,status) ? status : '',
        category:typeof category==='string' && /^[1-9]\d{0,9}$/.test(category) ? category : '',
        sort:analytics.metrics.includes(sort) ? sort : ''
    };
    const data = invalid ? null : await analytics.timeline(owner,period,id);
    const listings = invalid || id ? null : await analytics.listings(owner,period,{...filters,search:q,page:Number(page)});
    if (api) return res.json({period,item,...data,listings});
    const [categories] = id ? [[]] : await db.execute(`SELECT DISTINCT c.id,c.name FROM listings l
        JOIN categories c ON c.id=l.category_id WHERE l.user_id=? ORDER BY c.name,c.id`,[owner]);
    const validDisplayPeriod = period || parsePeriod({period:req.query.period,from:req.query.from,to:req.query.to});
    const resetQuery = new URLSearchParams(validDisplayPeriod ? {period:validDisplayPeriod.period} : {});
    if (validDisplayPeriod?.period === 'custom') { resetQuery.set('from',validDisplayPeriod.start); resetQuery.set('to',validDisplayPeriod.last); }
    const query = new URLSearchParams({...Object.fromEntries(resetQuery),top:period?.top || 'views',...filters});
    const formPeriod = validDisplayPeriod || parsePeriod({});
    const customInvalid = !validDisplayPeriod && req.query.period === 'custom';
    const displayPeriod = {...formPeriod,
        ...(customInvalid ? {period:'custom',
            start:typeof req.query.from==='string' ? req.query.from.slice(0,10) : '',
            last:typeof req.query.to==='string' ? req.query.to.slice(0,10) : ''} : {}),
        top:topMetrics.includes(req.query.top) ? req.query.top : formPeriod.top};
    const tr = res.locals.tr;
    const pageBreadcrumbs = trail({name:tr('profile'),path:'/profile'},
        {name:tr('statistics'),path:item && !invalid ? '/analytics?'+query : '/analytics'});
    if (item) pageBreadcrumbs.push({name:item.title,path:req.path,literal:true});
    const buyerDemand=invalid||item?null:await require('../services/marketDemandReport').seller(res.locals.selectedCountryInfo?.id,res.locals);
    res.status(invalid?400:200).render('pages/analytics',{...data,item,listings,categories,filters,statuses,period:displayPeriod,query,resetQuery,buyerDemand,
        pageBreadcrumbs,filterError:invalid?tr('analyticsInvalidPeriod'):'',
        editable:item && require('../models/listingModeration.model').editableStatuses.includes(item.status)});
}

router.get(['/analytics','/analytics/listings/:id','/api/analytics/summary','/api/analytics/listings/:id'],auth,report);
module.exports = router;
module.exports.parsePeriod = parsePeriod;

const deals = require('../models/deal.model');
const { flash } = require('../middleware/toasts');
const { localImage } = require('../services/seo');
const { statuses, actionState, timeline } = require('../services/dealView');
const { randomUUID } = require('node:crypto');
const disputes = require('../models/dispute.model');
const { reasons, statuses: disputeStatuses } = require('../services/disputeView');
const { trail } = require('../services/breadcrumbs');
const delivery = require('../models/listingDelivery.model');

function id(value) {
    if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value)) return null;
    const number = Number(value);
    return number <= 4294967295 ? number : null;
}

async function index(req, res) {
    res.set('Cache-Control', 'no-store');
    const side = req.query.side === 'seller' ? 'seller' : 'buyer';
    const {q='',status='',period='',sort='newest'} = req.query;
    if(typeof q!=='string' || q.length>100 || typeof status!=='string' || status && !Object.hasOwn(deals.dealBuckets,status) ||
        !['','7','30','90'].includes(period) || !['newest','oldest'].includes(sort)){
        return res.status(400).send(res.locals.tr('checkRequestParameters'));
    }
    const filters = {q:q.trim(),status,period,sort};
    const result = await deals.list(req.session.user?.id ?? req.session.restrictedUserId, side, id(req.query.page) || 1, filters);
    const viewActions = res.locals.accountRestriction ? () => ({ available: false, actions: [] }) : actionState;
    const link = (overrides = {}) => {
        const params = new URLSearchParams(Object.entries({side:side==='seller'?'seller':'',...filters,...overrides})
            .filter(([key,value])=>value && (key!=='sort' || value!=='newest')));
        return '/my-purchases'+(params.size?'?'+params:'');
    };
    res.render('pages/my-purchases', { ...result, deals:result.deals.map(row=>({...row,image:localImage(row.image_path)})),
        side, statuses, filters, link, deliveryMethods:delivery.methods, actionState:viewActions,
        pageBreadcrumbs:trail({name:res.locals.tr('purchases'),path:'/my-purchases'}) });
}

async function show(req, res) {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    const dealId = id(req.params.id);
    const userId = Number(req.session.user?.id ?? req.session.restrictedUserId);
    const deal = dealId && await deals.findDetails(dealId, userId, Boolean(res.locals.accountRestriction));
    if (!deal) return res.status(404).send((res.locals.tr?.('dealNotFound') ?? 'Сделка не найдена.'));
    if (req.path.startsWith('/my-purchases/')) return res.redirect('/deals/' + dealId);
    const dispute = await disputes.latestForDeal(dealId);
    const activeDispute = dispute && disputes.openStatuses.includes(dispute.status);
    const side = Number(deal.seller_id) === userId ? 'seller' : Number(deal.buyer_id) === userId ? 'buyer' : 'admin';
    const canSeeListing = Number(deal.listing_owner_id) === userId || deal.viewer_role === 'admin' ||
        (!deal.moderation_locked && deal.listing_owner_status === 'active' &&
            (deal.listing_status === 'active' && !deal.listing_expired || (side === 'buyer' && deal.status === 'completed' && deal.listing_status === 'sold')));
    const { actions, available } = actionState({
        ...deal, active_dispute_id: activeDispute ? dispute.id : null,
        parties_active: deal.parties_active && Number(deal.listing_owner_id) === Number(deal.seller_id)
    }, side);
    res.render('pages/deal-show', {
        ...(side==='admin'?{adminCounts:await require('../models/admin.model').counters()}:{}),
        deal, side, actions: res.locals.accountRestriction ? [] : actions, available, statusLabel: statuses[deal.status], events: timeline(deal),
        dispute, activeDispute, disputeStatuses, reasons,
        openDisputeForm:req.query.dispute==='1',
        disputeKey: !res.locals.accountRestriction && side !== 'admin' && !activeDispute ? randomUUID() : null,
        product: canSeeListing ? { title: deal.title, image: localImage(deal.image_path) } : null,
        deliveryOptions:canSeeListing ? await delivery.load(deal.listing_id,undefined,{review_version:deal.review_version,status:deal.listing_status}) : [],
        deliveryMethods:delivery.methods
    });
}

async function start(req, res) {
    const listingId = id(req.params.id);
    if (!listingId) return res.status(404).send(res.locals.tr?.('listingNotFoundSentence') ?? 'Объявление не найдено.');
    const requestKey = req.body?.purchase_request_key;
    if (typeof requestKey !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestKey)) {
        return res.status(400).send((res.locals.tr?.('purchaseRetry') ?? 'Обновите страницу и повторите запрос на покупку.'));
    }
    const dealId = await deals.requestPurchase(listingId, Number(req.session.user.id), requestKey.toLowerCase());
    require('../services/antiFraud').observe('deal',{account:req.session.user.id,object:dealId,key:dealId});
    flash(req, 'success', 'Запрос на покупку отправлен продавцу');
    res.redirect(303, '/deals/' + dealId);
}

async function change(req, res) {
    const dealId = id(req.params.id), action = req.body?.action;
    if (!dealId || !['accept', 'decline', 'confirm', 'cancel'].includes(action)) {
        return res.status(400).send((res.locals.tr?.('selectValidAction') ?? 'Выберите допустимое действие.'));
    }
    const outcome = await deals.transition(dealId, Number(req.session.user.id), action,true);
    if(outcome.completed){
        require('../services/seoGa4').record(req,'deal_completed');
        require('../services/seoOrganicConversions').observe(req,'completed');
    }
    flash(req, 'success', outcome.message||outcome);
    res.redirect(303, '/deals/' + dealId);
}

module.exports = { index, show, start, change };

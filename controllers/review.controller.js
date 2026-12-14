const crypto = require('node:crypto');
const reviews = require('../models/review.model');
const { moderateReview } = require('../models/admin.model');
const { flash } = require('../middleware/toasts');
const seo = require('../services/seo');
const { translate } = require('../services/i18n');
const filters = { pending: 'awaitingModeration', all: 'allReviews', approved: 'reviewFilterApproved', rejected: 'reviewFilterRejected' };
const dateInput = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value).toJSON()?.slice(0,10) === value ? value : '';
const withImage = review => ({ ...review, image:seo.localImage(review.image_path) });

function id(value) {
    return typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 4294967295 ? Number(value) : null;
}

async function page(req, res) {
    const sellerId = id(req.params.id);
    if (!sellerId) return res.status(404).send((res.locals.tr?.('sellerNotFound') ?? 'Продавец не найден.'));
    res.set('Cache-Control', 'no-store');
    const data = await reviews.list(sellerId, id(req.query.page) || 1);
    res.locals.pageBreadcrumbs = require('../services/breadcrumbs').trail(
        { name: data.seller.name, path: seo.sellerProfilePath(sellerId) }, { name: res.locals.tr('adminReviews'), path: seo.sellerPath(sellerId) });
    const suffix = data.page > 1 ? res.locals.tr('localizedPageSuffix', { page: data.page }) : '';
    seo.apply(res, {
        path: seo.pagedPath(seo.sellerPath(sellerId), data.page),
        title: res.locals.tr('sellerReviewsSeoTitle', { id: sellerId, suffix }),
        description: res.locals.tr('sellerReviewsSeoDescription', { id: sellerId, suffix }),
        indexable: req.query.page === undefined || String(data.page) === req.query.page
    });
    res.render('pages/seller-reviews', data);
}

async function save(req, res) {
    const dealId = id(req.params.id);
    const { rating, comment = '', mode } = req.body || {};
    if (!dealId || !['create', 'edit'].includes(mode) || typeof rating !== 'string' || !/^[1-5]$/.test(rating) ||
        typeof comment !== 'string' || comment.length > 1500) {
        return res.status(400).send(res.locals.tr?.('reviewInputInvalid') ?? 'Укажите от 1 до 5 звёзд и комментарий не длиннее 1500 символов.');
    }
    await reviews.save(dealId, req.session.user.id, Number(rating), comment.trim(), mode === 'edit');
    flash(req, 'success', 'Отзыв отправлен на модерацию.');
    res.redirect(303, '/my-purchases');
}

async function report(req, res) {
    const dealId = id(req.params.id);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!dealId || !reason || reason.length > 500) return res.status(400).send(res.locals.tr?.('reviewReportReasonLimit') ?? 'Укажите причину жалобы длиной до 500 символов.');
    const sellerId = await reviews.report(dealId, req.session.user.id, reason);
    require('../services/antiFraud').observe('report_review',{object:dealId,key:req.session.user.id});
    flash(req, 'success', 'Жалоба передана модератору.');
    res.redirect(303, '/users/' + sellerId + '/reviews');
}

async function adminPage(req, res) {
    const filter = typeof req.query.filter === 'string' && Object.hasOwn(filters, req.query.filter) ? req.query.filter : 'pending';
    const criteria = {
        search: typeof req.query.search === 'string' ? req.query.search.trim().slice(0,100) : '',
        rating: ['1','2','3','4','5'].includes(req.query.rating) ? req.query.rating : '',
        from: dateInput(req.query.from), to: dateInput(req.query.to),
        sort: ['oldest','highest','lowest'].includes(req.query.sort) ? req.query.sort : ''
    };
    const result = await reviews.moderation(id(req.query.page) || 1, filter, criteria);
    const linkTo = (page, tab = filter) => {
        const query = new URLSearchParams(Object.entries(criteria).filter(([,value])=>value));
        query.set('filter',tab);
        if (page > 1) query.set('page',page);
        return '/admin/reviews?' + query;
    };
    res.render('admin/reviews', { ...result, reviews:result.reviews.map(withImage), filters, filter, criteria, linkTo, requestKey: crypto.randomUUID });
}

async function adminDetail(req, res) {
    const dealId = id(req.params.id);
    if (!dealId) return res.sendStatus(404);
    const [review, history] = await Promise.all([reviews.moderationDetail(dealId), reviews.moderationHistory(dealId)]);
    res.locals.pageBreadcrumbs = require('../services/breadcrumbs').trail(
        { name: res.locals.tr('administration'), path:'/admin' },
        { name: res.locals.tr('reviewModeration'), path:'/admin/reviews' },
        { name: '#' + dealId, path:'/admin/reviews/' + dealId, literal:true });
    res.render('admin/review-detail', { review:withImage(review), history, requestKey: crypto.randomUUID });
}

async function adminComplaintQueue(req, res) {
    res.render('admin/review-report-queue', await reviews.complaintQueue(id(req.query.page) || 1));
}

async function adminComplaints(req, res) {
    const dealId = id(req.params.id);
    if (!dealId) return res.status(404).send((res.locals.tr?.('reviewNotFound') ?? 'Отзыв не найден.'));
    res.render('admin/review-reports', { ...await reviews.complaints(dealId, id(req.query.page) || 1), requestKey: crypto.randomUUID });
}

async function adminChange(req, res) {
    const dealId = id(req.params.id);
    const { mode, reason = '', request_key: key, version } = req.body || {};
    const complaint = req.path.startsWith('/admin/reports/reviews/');
    if (!dealId || !(complaint ? ['dismiss'] : ['approve', 'reject']).includes(mode) ||
        typeof version !== 'string' || !/^\d{1,10}$/.test(version) || Number(version) > 4294967295 ||
        typeof reason !== 'string' || (mode !== 'approve' && !reason.trim()) || reason.length > 500 ||
        typeof key !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)) {
        return res.status(400).send(res.locals.tr?.('reviewModerationInputInvalid') ?? 'Проверьте действие и причину модерации.');
    }
    await moderateReview(Number(res.locals.admin.id), dealId, Number(version), mode, reason.trim(), key.toLowerCase());
    const noticeKey = { approve:'reviewApproved', reject:'reviewRejected', dismiss:'reportsClosed' }[mode];
    if (!complaint && req.get('Accept') === 'application/json') return res.json({ message:res.locals.tr(noticeKey) });
    flash(req, 'success', translate('ru',noticeKey));
    res.redirect(303, mode === 'dismiss' ? '/admin/reports/reviews/' + dealId : '/admin/reviews/' + dealId);
}

module.exports = { page, save, report, adminPage, adminDetail, adminComplaintQueue, adminComplaints, adminChange };

const { randomUUID } = require('node:crypto');
const model = require('../models/adminReports.model');
const breadcrumbs = require('../services/breadcrumbs');
const { localImage } = require('../services/seo');

const config = {
    listing: { path:'/admin/reports', tab:'listingReports', reasons:require('../config/reportReasons'), statuses:['open','accepted','rejected'] },
    seller: { path:'/admin/seller-reports', tab:'sellerReports', reasons:require('../models/sellerReport.model').reasons, statuses:['open','accepted','dismissed'] },
    review: { path:'/admin/reports/reviews', tab:'reviewReports', reasons:null, statuses:['open','closed'] }
};
const labels = { open:'reportAwaitingReview', accepted:'acceptedReportStatus', rejected:'reportRejectedStatus', dismissed:'reportRejectedStatus', closed:'reportClosed' };
const readText = (value, max) => typeof value === 'string' ? value.trim().slice(0,max) : '';
const id = value => typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) && Number(value)<=4294967295 ? Number(value) : null;
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value).toJSON()?.slice(0,10)===value ? value : '';

function view(type, meta, report) {
    const key = type === 'review' ? report.id + '/' + report.author_id : report.id;
    const target = { listing:'/admin/moderation/', seller:'/admin/users/', review:'/admin/reviews/' }[type];
    return { ...report, key, image:localImage(report.image_path),
        url: meta.path + '/' + key,
        action: meta.path + '/' + report.id,
        target: report.object_id && target + report.object_id };
}

const queue = type => async (req,res) => {
    const meta = config[type];
    const filters = {
        search:readText(req.query.search,100),
        status:meta.statuses.includes(req.query.status) ? req.query.status : '',
        reason:readText(req.query.reason,100),
        from:day(req.query.from),
        to:day(req.query.to),
        sort:req.query.sort==='oldest' ? 'oldest' : ''
    };
    if (meta.reasons && !Object.hasOwn(meta.reasons,filters.reason)) filters.reason='';
    const result = await model.queue(type, filters, id(req.query.page) || 1);
    const linkTo = page => {
        const query = new URLSearchParams(Object.entries(filters).filter(([,value])=>value));
        if (page>1) query.set('page',page);
        return meta.path + (query.size?'?'+query:'');
    };
    res.render('admin/report-queue', { messageReports:await require('../services/chatSecurity').enabled(),...result, items:result.items.map(item=>view(type,meta,item)),
        meta, labels, filters, type, linkTo, requestKey:randomUUID });
};

const detail = type => async (req,res) => {
    const meta = config[type], reportId = id(req.params.id), authorId = id(req.params.author);
    const result = reportId && (type!=='review' || authorId) && await model.detail(type,reportId,authorId);
    if (!result) return res.sendStatus(404);
    const item = view(type,meta,result.item);
    res.locals.pageBreadcrumbs = breadcrumbs.trail(
        {name:res.locals.tr('administration'),path:'/admin'},
        {name:res.locals.tr('adminReports'),path:meta.path},
        {name:'#'+item.key,path:item.url,literal:true});
    res.render('admin/report-detail', { messageReports:await require('../services/chatSecurity').enabled(),...result, item, meta, labels, type, requestKey:randomUUID });
};

module.exports = { queue, detail };

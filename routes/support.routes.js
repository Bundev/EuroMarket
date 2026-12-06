const router = require('express').Router();
const multer = require('multer');
const crypto = require('node:crypto');
const db = require('../config/db');
const model = require('../models/support.model');
const csrf = require('../middleware/contactCsrf');
const admin = require('../middleware/admin');
const { createPhoneLimiter } = require('../middleware/phoneRateLimit');
const { encode } = require('../services/listingImages');
const labelKey = require('../services/supportLabels');
const { reasons: blockReasons } = require('../models/accountRestriction.model');
const formats = {'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp'};
const upload = multer({storage:multer.memoryStorage(),limits:{files:5,fileSize:2*1024*1024,fields:10,parts:16,fieldSize:24000}}).array('files',5);
const numeric = value => typeof value==='string' && /^[1-9]\d{0,9}$/.test(value) && Number(value)<=4294967295 ? Number(value) : 0;
const issueKey = () => crypto.randomUUID();

function member(req,res,next) {
    const id = req.session.user?.id ?? (res.locals.accountRestriction && req.session.restrictedUserId);
    if (!id) return res.redirect('/login');
    req.supportActor={id:Number(id),admin:false,restricted:Boolean(res.locals.accountRestriction)};
    next();
}
function guestKey(req) {
    return req.session.supportGuest && crypto.createHash('sha256').update(req.session.supportGuest).digest('hex');
}
function contactThread(req,res,next) {
    if (!req.session.user && !res.locals.accountRestriction && guestKey(req)) {
        req.supportActor = { id:null, admin:false, guestKey:guestKey(req) };
        return next();
    }
    return member(req,res,next);
}
function staff(req,res,next) { req.supportActor={id:Number(res.locals.admin.id),admin:true};next(); }
const limit=createPhoneLimiter({limit:30,windowMs:60000,keyFor:req=>String(req.supportActor.id ?? req.ip)});
let uploading=0;
async function files(req) {
    if (!req.is('multipart/form-data')) return [];
    if (uploading>=4) model.fail(503,'tryLater');
    uploading++;
    try {
        await new Promise((resolve,reject)=>upload(req,{},error=>error?reject(error):resolve()));
        const result=[];
        const { fileTypeFromBuffer } = await import('file-type');
        for(const file of req.files) {
            const extension=require('node:path').extname(file.originalname).toLowerCase();
            const actual = await fileTypeFromBuffer(file.buffer).catch(()=>null);
            if (formats[extension]!==file.mimetype || actual?.mime!==file.mimetype) model.fail(400,'supportFiles');
            const image=await encode(file.buffer);
            if (image.length>2*1024*1024) model.fail(413,'supportFiles');
            result.push(image);
        }
        return result;
    } catch(error) {
        if (error instanceof multer.MulterError || [400,413].includes(error.status)) model.fail(error.status||400,'supportFiles');
        throw error;
    } finally { uploading--; }
}
function handle(action) {
    return async (req,res,next)=>{
        res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'});
        try { await action(req,res); }
        catch(error) {
            if (!error.key) return next(error);
            if (req.accepts(['html','json'])==='json') return res.status(error.status).json({error:res.locals.tr(error.key)});
            res.status(error.status).send(res.locals.tr(error.key));
        }
    };
}
function key(req) {
    const value = req.body?.request_key;
    if (typeof value!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) model.fail(400);
    return value.toLowerCase();
}
function body(req) {
    const value=req.body?.body;
    if (typeof value!=='string'||value.trim().length<10||value.trim().length>5000) model.fail(400,'supportLength');
    return value.trim();
}
const prefix = req => req.supportActor.admin?'/admin/support':'/support';
const shared = (req,res) => ({ staff:req.supportActor.admin,base:prefix(req),statuses:model.statuses,categories:model.categories,priorities:model.priorities,issueKey,
    supportLabel:(type,value)=>res.locals.tr(labelKey(type,value)) });
function supportBreadcrumbs(req,res,last) {
    const staff=req.supportActor.admin;
    const crumbs = [{name:res.locals.tr('home'),path:'/'},
        {name:res.locals.tr(staff?'administration':'account'),path:staff?'/admin':req.supportActor.restricted?'/account-restriction':'/profile'},
        {name:res.locals.tr('supportTitle'),path:prefix(req)}];
    if (req.supportActor.guestKey) crumbs.splice(1, 2, {name:res.locals.tr('siteInfoContacts'),path:'/contacts'});
    if(last) crumbs.push(last);
    return crumbs;
}
const activeStaff = () => db.execute("SELECT id,name FROM users WHERE role='admin' AND status='active' ORDER BY name,id");
async function index(req,res) {
    const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,100):'';
    const filters={q};
    if(req.supportActor.admin && req.query.contact==='1') filters.contact='1';
    if(!req.supportActor.admin && req.query.bucket==='active') filters.bucket='active';
    for (const [name,options] of [['status',model.statuses],['category',model.categories],['priority',model.priorities],['sort',['active','created','priority']]]) {
        if(!req.supportActor.admin && name==='status' && req.query.status==='active'){ filters.bucket='active'; continue; }
        if (req.query[name]!==undefined && req.query[name]!=='' && !options.includes(req.query[name])) model.fail(400);
        if (req.query[name]) filters[name]=req.query[name];
    }
    if(req.supportActor.admin){
        if(req.query.assigned){ filters.assigned=numeric(req.query.assigned); if(!filters.assigned)model.fail(400); }
        if(req.query.date){ if(typeof req.query.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(req.query.date)||new Date(req.query.date).toJSON()?.slice(0,10)!==req.query.date)model.fail(400);filters.date=req.query.date; }
        for(const name of ['unread','unassigned'])if(req.query[name]==='1')filters[name]=1;
    }
    const data=await model.list(req.supportActor,filters,numeric(req.query.page)||1);
    const [stats]=req.supportActor.admin
        ? await db.execute('SELECT status,COUNT(*) AS total FROM support_tickets GROUP BY status')
        : await db.execute('SELECT status,COUNT(*) AS total FROM support_tickets WHERE user_id=? GROUP BY status',[req.supportActor.id]);
    const [assignees]=req.supportActor.admin?await activeStaff():[[]];
    res.render('pages/support-list',{...shared(req,res),...data,stats,filters,assignees,pageBreadcrumbs:supportBreadcrumbs(req,res),pageUrl:page=>prefix(req)+'?'+new URLSearchParams({...filters,page})});
}
async function show(req,res) {
    const id=numeric(req.params.id);
    const data=await model.thread(req.supportActor,id,numeric(req.query.after));
    if (req.path.endsWith('/updates')) return res.json({messages:data.messages,status:data.ticket.status});
    let assignees=[], events=[], owner, relatedListing;
    if(req.supportActor.admin){
        const {ticket}=data;
        const [staffResult,eventResult,ownerResult,listingResult]=await Promise.all([
            activeStaff(),
            db.execute('SELECT action,before_state,after_state,created_at FROM support_ticket_events WHERE ticket_id=? ORDER BY id DESC LIMIT 100',[id]),
            db.execute(`SELECT name,status, (status='blocked' AND account_block_id=? AND
                (account_block_until IS NULL OR account_block_until>UTC_TIMESTAMP(3))) AS current_block FROM users WHERE id=?`,
                [ticket.block_id,ticket.user_id]),
            ticket.listing_id ? db.execute(`SELECT title,status,review_version,review_reason,review_decided_at,moderation_locked,
                (expired_at IS NOT NULL OR COALESCE(expires_at<=UTC_TIMESTAMP(3),0)) AS expired FROM listings WHERE id=?`,[ticket.listing_id]) : [[]]
        ]);
        [assignees]=staffResult; [events]=eventResult; [[owner]]=ownerResult; [[relatedListing]]=listingResult;
    }
    const number = 'SUP-'+data.ticket.created_at.getUTCFullYear()+'-'+String(id).padStart(6,'0');
    res.render('pages/support-thread',{...shared(req,res),...data,assignees,events,owner,relatedListing,blockReasons,
        allowedStatuses:model.transitions[data.ticket.status],pageBreadcrumbs:supportBreadcrumbs(req,res,{name:number,path:prefix(req)+'/'+id})});
}
async function create(req,res) {
    const attachments=await files(req);
    const {category,subject}=req.body||{};
    if (!model.categories.includes(category)||typeof subject!=='string'||subject.trim().length<5||subject.trim().length>150) model.fail(400,'supportLength');
    const refs={};
    for(const name of ['listing','deal']){
        refs[name]=req.body[name]?numeric(req.body[name]):null;
        if(req.body[name]&&!refs[name])model.fail(400);
    }
    const reviewVersion=req.body.reviewVersion ? numeric(req.body.reviewVersion) : null;
    if(req.body.reviewVersion && (!reviewVersion || category!=='moderation' || !refs.listing))model.fail(400);
    const id=await model.create(req.supportActor,{category,subject:subject.trim(),body:body(req),key:key(req),files:attachments,reviewVersion,...refs});
    if(req.accepts(['html','json'])==='json')return res.json({redirect:'/support/'+id});
    res.redirect(303,'/support/'+id);
}
async function change(req,res) {
    const attachments=await files(req);
    const {action,value}=req.body||{};
    if(!['reply','note','status','priority','category','assign','appeal','listingAppeal'].includes(action))model.fail(400);
    if(action==='status'&&!model.statuses.includes(value)||action==='priority'&&!model.priorities.includes(value)||action==='category'&&!model.categories.includes(value)||action==='assign'&&value!==''&&!numeric(value))model.fail(400);
    const id=numeric(req.params.id);
    await model.change(req.supportActor,id,{action,value:action==='assign'?numeric(value)||null:value,body:['reply','note','appeal','listingAppeal'].includes(action)?body(req):'',key:key(req),files:attachments});
    if(req.accepts(['html','json'])==='json')return res.json({redirect:prefix(req)+'/'+id,requestKey:issueKey()});
    res.redirect(303,prefix(req)+'/'+id);
}
async function download(req,res) {
    const bytes=await model.file(req.supportActor,numeric(req.params.id),numeric(req.params.file));
    const disposition=req.supportActor.admin&&req.query.preview==='1'?'inline':'attachment';
    res.set({'Content-Disposition':disposition+'; filename="evidence.webp"','X-Content-Type-Options':'nosniff'}).type('image/webp').send(bytes);
}
router.get('/support',member,handle(index));
router.get('/support/new',member,handle(async (req,res)=>{
    const listingId=numeric(req.query.listing), version=numeric(req.query.reviewVersion);
    let review=null;
    if(listingId && version && !res.locals.accountRestriction){
        [[review]]=await db.execute("SELECT id,review_version,review_reason FROM listings WHERE id=? AND user_id=? AND review_version=? AND status='rejected'",[listingId,req.supportActor.id,version]);
        if(!review)model.fail(404,'listingNotFoundSentence');
    }
    res.render('pages/support-new',{...shared(req,res),appeal:Boolean(res.locals.accountRestriction),review,
        pageBreadcrumbs:supportBreadcrumbs(req,res,{name:res.locals.tr('supportCreate'),path:'/support/new'})});
}));
router.post('/support',member,csrf,limit,handle(create));
router.post('/contacts',csrf,createPhoneLimiter({limit:5,keyFor:req=>req.ip}),handle(async (req,res)=>{
    const attachments = await files(req);
    const {category,subject,honeypot} = req.body || {};
    const contact = require('../services/siteCommercialInput').contact(req.body || {});
    if (honeypot || !model.contactCategories.includes(category) || typeof subject !== 'string' ||
        subject.trim().length < 5 || subject.trim().length > 150) model.fail(400,'supportLength');
    if (res.locals.accountRestriction) model.fail(403,'forbidden');
    req.session.supportGuest ||= crypto.randomBytes(32).toString('hex');
    const actor = {id:req.session.user?.id || null,admin:false};
    if (!actor.id) actor.guestKey = guestKey(req);
    const id = await model.create(actor,{contact,category,subject:subject.trim(),body:body(req),key:key(req),files:attachments,listing:null,deal:null});
    res.set('Cache-Control','private, no-store');
    if (req.accepts(['html','json'])==='json') return res.json({redirect:'/support/'+id});
    res.redirect(303,'/support/'+id);
}));
for(const [base,auth] of [['/support',[contactThread]],['/admin/support',[admin,staff]]]){
    router.get(base+'/:id',...auth,handle(show));
    router.get(base+'/:id/updates',...auth,handle(show));
    router.get(base+'/:id/files/:file',...auth,handle(download));
    router.post(base+'/:id/read',...auth,csrf,handle(async (req,res)=>{
        await model.read(req.supportActor,numeric(req.params.id),numeric(req.body?.through));
        res.sendStatus(204);
    }));
    router.post(base+'/:id',...auth,csrf,limit,handle(change));
}
router.get('/admin/support',admin,staff,handle(index));
module.exports=router;

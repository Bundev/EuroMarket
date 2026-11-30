const backup = require('../services/databaseBackup');
const db = require('../config/db');
const path = require('node:path');
const { verifyPassword } = require('../models/user.model');
const settingsPath = '/admin/backups';
const error = (key,status=400) => Object.assign(new Error(key),{key,status});

function canManage(admin) {
    const ids=(process.env.DB_BACKUP_ADMIN_IDS||'').split(',').map(value=>value.trim());
    return Boolean(admin?.id && ids.includes(String(admin.id)));
}

function permitted(req,res,next) {
    if(!canManage(res.locals.admin))return res.sendStatus(403);
    res.set('Cache-Control','private, no-store');
    next();
}

async function page(req,res) {
    if(!canManage(res.locals.admin)){
        return res.status(403).render('admin/backups-unavailable',{message:'backupAccessRequired'});
    }
    const directory=await backup.storage().catch(e=>{
        if(e.key==='backupStorage')return null;
        throw e;
    });
    if(!directory)return res.status(503).render('admin/backups-unavailable',{message:'backupStorage'});
    const [history,config,free]=await Promise.all([backup.history(directory),backup.settings(directory),backup.disk(directory)]);
    const items=await backup.reconcile(directory,history);
    const ready=items.filter(item=>item.status==='ready');
    const type=['manual','automatic'].includes(req.query.type)?req.query.type:'';
    const day=typeof req.query.day==='string'&&/^\d{4}-\d\d-\d\d$/.test(req.query.day)?req.query.day:'';
    const sort=req.query.sort==='oldest'?'oldest':'newest';
    const filtered=items.filter(item=>item.status!=='deleted'&&(!type||type===item.type)&&(!day||item.started.startsWith(day)));
    if(sort==='oldest')filtered.reverse();
    const totalPages=Math.max(1,Math.ceil(filtered.length/20));
    const page=Math.max(1,Math.min(totalPages,Number.parseInt(req.query.page,10)||1));
    const linkTo=page=>settingsPath+'?'+new URLSearchParams({type,day,sort,page});
    res.render('admin/backups',{rows:filtered.slice((page-1)*20,page*20),page,totalPages,linkTo,config,
        schedulerEnabled:process.env.DB_BACKUP_SCHEDULER==='1',
        nextRun:process.env.DB_BACKUP_SCHEDULER==='1'?backup.nextSchedule(config):null,
        active:items.find(item=>item.status==='running'),ready,free,type,day,sort});
}

async function status(req,res) {
    const directory=await backup.storage();
    const current=await backup.load(directory,req.params.id);
    const item=current.status==='running'?(await backup.reconcile(directory,[current])).find(row=>row.id===current.id):current;
    res.json({ status:item.status, message:res.locals.tr(item.error||({ready:'backupReady',running:'backupRunning'})[item.status]||'backupMissing') });
}

async function start(req,res) {
    const item=await backup.start(res.locals.admin);
    if(req.get('Accept')==='application/json')return res.status(202).json({id:item.id});
    res.redirect(303,settingsPath);
}

async function reauth(req,res) {
    const password=req.body?.password;
    const [[row]]=await db.execute("SELECT password_hash FROM users WHERE id=? AND role='admin' AND status='active'",[res.locals.admin.id]);
    if(typeof password!=='string'||Buffer.byteLength(password)>72||!row||!await verifyPassword(password,row.password_hash))throw error('backupPassword',403);
}

async function check(req,res) {
    await backup.checksum(req.params.id);
    res.redirect(303,settingsPath);
}

async function download(req,res,next) {
    await reauth(req,res);
    const item=await backup.checksum(req.params.id);
    await backup.audit(db,{id:item.id,file:item.file},'backup_download',res.locals.admin.id,res.locals.admin.name);
    res.download(item.file,item.file,{root:await backup.storage(),dotfiles:'deny',acceptRanges:false,cacheControl:false},e=>{if(e)next(e);});
}

async function remove(req,res) {
    await reauth(req,res);
    const directory=await backup.storage(),connection=await backup.lock();
    try {
        const item=await backup.load(directory,req.params.id);
        await backup.audit(connection,{id:item.id,file:item.file},'backup_delete',res.locals.admin.id,res.locals.admin.name);
        await backup.removeFile(directory,item);
    }finally{await backup.unlock(connection);}
    res.redirect(303,settingsPath);
}

async function schedule(req,res) {
    const {enabled,frequency,time,zone}=req.body||{};
    const days=Number(req.body?.days),maximum=Number(req.body?.maximum);
    if(!['0','1'].includes(enabled)||!['daily','weekly','monthly'].includes(frequency)||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)||typeof zone!=='string'||zone.length>80||
        !Number.isInteger(days)||days<1||days>365||!Number.isInteger(maximum)||maximum<1||maximum>365)throw error('checkRequestParameters');
    try{new Intl.DateTimeFormat('en',{timeZone:zone});}catch{throw error('checkRequestParameters');}
    const directory=await backup.storage(),connection=await backup.lock();
    try {
        const previous=await backup.settings(directory);
        const config={enabled:enabled==='1',frequency,time,zone,days,maximum,lastSlot:previous.lastSlot};
        await backup.audit(connection,config,'backup_schedule',res.locals.admin.id,res.locals.admin.name);
        await backup.atomicJson(path.join(directory,'schedule.json'),config);
    }finally{await backup.unlock(connection);}
    res.redirect(303,settingsPath);
}

function handle(fn) {
    return async (req,res,next)=>{
        try{await fn(req,res,next);}
        catch(e){
            if(res.headersSent)return next(e);
            const key=e.key||'backupFailed';
            const status=e.status||({backupMissing:404,backupBusy:409,backupCorrupt:409,backupStorage:503})[key]||500;
            const message=res.locals.tr(key);
            if(req.get('Accept')==='application/json')return res.status(status).json({error:message});
            res.status(status).send(message);
        }
    };
}
module.exports={permitted,handle,page,status,start,download,remove,schedule,check};

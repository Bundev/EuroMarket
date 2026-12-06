const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const backup = require('../services/databaseBackup');
const drive = require('../services/databaseBackupDrive');
const {reauth} = require('./databaseBackup.controller');
const {fail,idPattern} = require('../services/backupDriveClient');
const base = '/admin/backups';

function finish(req,res) {
    req.session.backupDriveNotice='driveBackupSaved';
    return res.redirect(303,base+'#drive-settings');
}

async function connect(req,res) {
    await reauth(req,res);
    const location=drive.handshake(req.session,req.sessionID,res.locals.admin.id);
    await new Promise((resolve,reject)=>req.session.save(error=>error?reject(error):resolve()));
    return res.redirect(303,location);
}

async function callback(req,res) {
    res.set('Referrer-Policy','no-referrer');
    try{
        await drive.connect(req.session,req.sessionID,res.locals.admin,req.query.state,req.query.code);
    }catch(error){
        req.session.backupDriveNotice=error.key==='driveBackupConfig'?'driveBackupConfig':'driveBackupAuth';
        return res.redirect(303,base+'#drive-settings');
    }
    return finish(req,res);
}

async function settings(req,res) {
    await reauth(req,res);
    const actor=res.locals.admin;
    switch(req.params.action){
        case 'disconnect': await drive.disconnect(actor);break;
        case 'check': await drive.check(actor);break;
        case 'folder': {
            const id=req.body?.folderId;
            const name=typeof req.body?.folderName==='string'?req.body.folderName.trim():'';
            if((!name && (typeof id!=='string'||!idPattern.test(id))) || name.length>100 || /[\p{Cc}]/u.test(name)) {
                throw fail('checkRequestParameters',400);
            }
            await drive.setFolder(actor,{id,name});break;
        }
        case 'preferences': {
            const raw=req.body?.types ?? [];
            const types=[...new Set(Array.isArray(raw)?raw:[raw])];
            await drive.preferences(actor,{automatic:req.body?.automatic==='1',types,reviewDays:Number(req.body?.reviewDays)});
            break;
        }
        default: throw fail('checkRequestParameters',400);
    }
    return finish(req,res);
}

async function folders(req,res) {
    return res.json(await drive.folderOptions());
}

async function status(req,res) {
    const {id}=req.params;
    const view=await drive.view(await backup.storage(),[id]);
    const job=view.jobs[id];
    if(!job)return res.sendStatus(404);
    return res.json({status:job.status,percent:job.percent,message:[res.locals.tr(job.label),job.error&&res.locals.tr(job.error)].filter(Boolean).join(' · ')});
}

async function operation(req,res) {
    const id=req.params.id, action=req.params.action;
    const actor=res.locals.admin;
    if(!['send','repeat','verify','download','remove'].includes(action))throw fail('checkRequestParameters',400);
    await reauth(req,res);
    if(action==='send'||action==='repeat'){
        await drive.queue(await backup.storage(),id,actor,{repeat:action==='repeat'});
        return res.redirect(303,base);
    }
    const data=await drive.remote(id,actor,action);
    if(action==='download'){
        res.attachment(data.name).set({'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff'});
        await pipeline(Readable.fromWeb(data.response.body),res);
        return;
    }
    return finish(req,res);
}
module.exports={connect,callback,settings,folders,status,operation};

const {randomUUID}=require('node:crypto');
const db=require('../config/db');
const transaction=require('../config/transaction');
const service=require('../services/accountSecurity');
const totp=require('../services/accountTotp');
const {fault}=require('../services/emailVerification');
const {flash}=require('../middleware/toasts');
const fraud=require('../services/antiFraud');
const {translate}=require('../services/i18n');

const profile='/profile/security';
const challenge='/login/second-factor';

function privatePage(res){
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'});
}
function messageContext(req,res){
    return {brand:res.locals.siteBranding,origin:res.locals.publicOrigin,mock:req.app.locals.testEmailSend};
}
async function form(req,res){
    privatePage(res);
    if(!await service.enabled())return res.status(503).send(res.locals.tr('securityUnavailable'));
    const step=req.path==='/password-reset'?'reset':req.path===challenge?'factor':'request';
    if(step==='factor'&&(!req.session.securityChallenge||req.session.securityChallenge.until<Date.now()))return res.redirect(303,'/login');
    res.render('pages/security-access',{step,notice:null});
}

async function sendReset(req,res){
    privatePage(res);
    if(!await service.enabled())return res.status(503).send(res.locals.tr('securityUnavailable'));
    try{await service.requestReset(req,messageContext(req,res));}
    catch(error){if(error.status!==429)throw error;}
    res.status(202).render('pages/security-access',{step:'request',notice:'securityResetSent'});
}
async function reset(req,res){
    privatePage(res);
    if(!await service.enabled())return res.status(503).send(res.locals.tr('securityUnavailable'));
    try{
        const id=await service.applyPasswordReset(req);
        fraud.observe('password_recovered',{account:id,key:randomUUID(),ip:req.ip});
        await service.rotate(req);
        flash(req,'success',res.locals.tr('securityResetDone'));
        await service.sessionCall(req.session,'save');
        res.redirect(303,'/login');
    }catch(error){
        if(!error.key)throw error;
        if(error.retryAfter)res.set('Retry-After',String(error.retryAfter));
        res.status(error.status).render('pages/security-access',{step:'reset',notice:error.key});
    }
}

async function finishLogin(req,res,user,{multifactor=false}={}){
    const enabled=await service.enabled();
    await service.retire(req);
    await service.rotate(req);
    if(enabled){
        user=await service.createSession(req,user);
        if(!user)return res.status(401).send(res.locals.tr('authInvalid'));
        req.session.securityMfa=multifactor;
    }
    if(user.status!=='active'){
        req.session.restrictedUserId=user.id;
        await service.sessionCall(req.session,'save');
        return res.redirect(303,'/account-restriction');
    }
    req.session.user={id:user.id,name:user.name,role:user.role};
    const prompt=!user.email_verified_at&&!await require('../services/emailAccess').allowed(user.id);
    fraud.observe('login_ok',{account:user.id,ip:req.ip});
    flash(req,'success',translate('ru','authSignedIn'));
    await service.sessionCall(req.session,'save');
    require('../services/sellerConversion').observe(req,user.id);
    res.redirect(req.session.pendingSavedSearch?'/saved-searches/new':prompt?'/profile/email':'/');
}

async function afterPassword(req,res,user){
    const installed=await service.enabled();
    if(!installed&&Number(user.security_epoch)>0)return res.status(503).send(res.locals.tr('securityUnavailable'));
    if(!installed||!await service.factorEnabled(db,user.id))return finishLogin(req,res,user);
    await service.retire(req);
    await service.rotate(req);
    req.session.securityChallenge={id:user.id,epoch:user.security_epoch,role:user.role,until:Date.now()+5*60000};
    await service.sessionCall(req.session,'save');
    res.redirect(303,challenge);
}

async function secondFactor(req,res){
    privatePage(res);
    const pending=req.session.securityChallenge;
    if(!pending||pending.until<Date.now()||!await service.enabled())return res.redirect(303,'/login');
    try{
        await service.rate('second-factor',req,pending.id,10);
        const user=await transaction(async conn=>{
            const current=await service.lockUser(conn,pending.id);
            if(!current||current.security_epoch!==pending.epoch||current.role!==pending.role)return null;
            return await service.consumeFactor(conn,current.id,req.body?.code)?current:null;
        });
        if(!user)throw fault('securityCheckFailed',401);
        return await finishLogin(req,res,user,{multifactor:true});
    }catch(error){
        if(!error.key)throw error;
        if(error.retryAfter)res.set('Retry-After',String(error.retryAfter));
        res.status(error.status).render('pages/security-access',{step:'factor',notice:error.key});
    }
}

async function dashboard(req,res,{status=200,error=null,codes=null}={}){
    privatePage(res);
    if(!await service.enabled())return res.status(503).send(res.locals.tr('securityUnavailable'));
    const id=req.session.user.id;
    const [[[user]],[sessions],[history],hasFactor]=await Promise.all([
        db.execute('SELECT email_verified_at,security_email FROM users WHERE id=?',[id]),
        db.execute('SELECT id,browser,device,platform,created_at,last_seen FROM account_security_sessions WHERE user_id=? AND expires_at>UTC_TIMESTAMP(3) ORDER BY last_seen DESC,id LIMIT 30',[id]),
        db.execute('SELECT kind,created_at FROM account_security_history WHERE user_id=? ORDER BY id DESC LIMIT 40',[id]),
        service.factorEnabled(db,id)
    ]);
    const setup=req.session.securitySetup;
    let enrollment=null;
    if(!hasFactor&&setup?.until>Date.now()){
        const secret=totp.base32(totp.open(id,Buffer.from(setup.box,'base64')));
        const issuer=res.locals.siteBranding.name.slice(0,60).replace(/:/g,'');
        const uri='otpauth://totp/'+encodeURIComponent(issuer+':'+id)+'?'+new URLSearchParams({secret,issuer,algorithm:'SHA1',digits:'6',period:'30'});
        const qr=require('qrcode-generator')(0,'M');
        qr.addData(uri);qr.make();
        enrollment={secret,qr:qr.createDataURL(4,8)};
    }
    const viewSessions=sessions.map(({id:ref,...item})=>({...item,current:ref===req.session.securityRef,handle:ref}));
    res.status(status).render('pages/account-security',{account:user,sessions:viewSessions,history,historyKeys:service.historyKeys,hasFactor,enrollment,error,codes,totpReady:totp.configured()});
}

async function commitAction(req,action){
    const prior=await service.verifyCurrent(req);
    const next=action==='password'&&service.validPassword(req.body?.new_password)&&req.body.new_password===req.body.confirmation?
        await service.hashPassword(req.body.new_password):null;
    if(action==='password'&&!next)throw fault('securityBadPassword');
    return transaction(async conn=>{
        const user=await service.authorise(req,conn,prior);
        const configured=await service.factorEnabled(conn,user.id);
        if(action==='setup'){
            if(!totp.configured())throw fault('securityUnavailable',503);
            if(configured)throw fault('securityCheckFailed',409);
            req.session.securitySetup={until:Date.now()+10*60000,box:totp.seal(user.id,totp.make()).toString('base64')};
            return {};
        }
        let codes=null,kind;
        if(action==='enable'){
            const setup=req.session.securitySetup;
            if(configured||!setup||setup.until<Date.now())throw fault('securityCheckFailed',409);
            const box=Buffer.from(setup.box,'base64');
            const step=totp.resolve(totp.open(user.id,box),req.body?.code);
            if(step===null)throw fault('securityCheckFailed',400);
            await conn.execute('INSERT INTO account_totp(user_id,secret_box,last_step) VALUES (?,?,?)',[user.id,box,step]);
            codes=await service.renewRecovery(conn,user.id);
            kind='totp_enabled';
        }else if(action==='disable'){
            if(!configured)throw fault('securityCheckFailed',409);
            await conn.execute('DELETE FROM account_totp WHERE user_id=?',[user.id]);
            kind='totp_disabled';
        }else if(action==='codes'){
            if(!configured)throw fault('securityCheckFailed',409);
            codes=await service.renewRecovery(conn,user.id);
            kind='recovery_codes';
        }else if(action==='password'){
            await conn.execute('UPDATE users SET password_hash=? WHERE id=?',[next,user.id]);
            kind='password_changed';
        }
        await service.removeAccess(conn,user.id);
        await service.history(conn,user,kind);
        return {user:{...user,security_epoch:user.security_epoch+1},codes,requiresFactor:['enable','codes'].includes(action)||configured&&action==='password'};
    });
}

async function change(req,res){
    privatePage(res);
    if(!await service.enabled())return res.status(503).send(res.locals.tr('securityUnavailable'));
    try{
        const action=req.params.operation;
        if(['setup','enable','disable','codes','password'].includes(action)){
            const result=await commitAction(req,action);
            if(!result.user)return res.redirect(303,profile);
            await service.rotate(req);
            const current=await service.createSession(req,result.user);
            if(!current||current.status!=='active')return res.redirect(303,'/login');
            req.session.user={id:current.id,name:current.name,role:current.role};
            req.session.securityMfa=result.requiresFactor;
            await service.sessionCall(req.session,'save');
            if(result.codes)return dashboard(req,res,{codes:result.codes});
        }else if(['session','others','email'].includes(action)){
            const id=req.session.user.id;
            await service.rate('session-settings',req,id,30);
            const current=req.session.securityRef;
            if(action==='session'&&(typeof req.body?.handle!=='string'||!/^[0-9a-f-]{36}$/i.test(req.body.handle)||req.body.handle===current))
                throw fault('securityCheckFailed');
            await transaction(async conn=>{
                const user=await service.lockUser(conn,id);
                const [[active]]=await conn.execute('SELECT id FROM account_security_sessions WHERE user_id=? AND id=? AND expires_at>UTC_TIMESTAMP(3) FOR UPDATE',[id,current]);
                if(!active||user?.status!=='active'||user.role!==req.session.securityRole||user.security_epoch!==req.session.securityEpoch)
                    throw fault('securityCheckFailed',403);
                if(action==='email'){
                    if(!['0','1'].includes(req.body?.enabled))throw fault('securityCheckFailed');
                    await conn.execute('UPDATE users SET security_email=? WHERE id=?',[Number(req.body.enabled),id]);
                }else{
                    const [changed]=await conn.execute('DELETE FROM account_security_sessions WHERE user_id=? AND id'+(action==='others'?'<>':'=')+'?',
                        [id,action==='others'?current:req.body.handle]);
                    if(changed.affectedRows)await service.history(conn,user,'sessions_revoked',{mailOwner:false});
                }
            });
        }else return res.sendStatus(404);
        flash(req,'success',res.locals.tr('saved'));
        res.redirect(303,profile);
    }catch(error){
        if(!error.key)throw error;
        if(error.retryAfter)res.set('Retry-After',String(error.retryAfter));
        return dashboard(req,res,{status:error.status,error:error.key});
    }
}

async function adminRevoke(req,res){
    privatePage(res);
    if(!await service.enabled())return res.status(503).send(res.locals.tr('securityUnavailable'));
    const id=/^[1-9]\d{0,9}$/.test(req.params.id)?Number(req.params.id):0;
    if(!id||id>4294967295||id===req.session.user.id)return res.status(400).send(res.locals.tr('securityCheckFailed'));
    try{
        const prior=await service.verifyCurrent(req);
        await require('../models/admin.model').mutate(prior.id,'account_security_revoke',id,'Account security',randomUUID(),async conn=>{
            const actor=await service.authorise(req,conn,prior);
            if(actor.role!=='admin')throw fault('securityCheckFailed',403);
            const target=await service.lockUser(conn,id);
            if(!target)throw fault('notFound',404);
            if(target.role==='admin')throw fault('securityCheckFailed',403);
            await service.removeAccess(conn,id);
            await service.history(conn,target,'admin_revoke');
            return {before:{epoch:target.security_epoch},after:{epoch:target.security_epoch+1}};
        });
        flash(req,'success',res.locals.tr('securitySessionsRevoked'));
        res.redirect(303,'/admin/users/'+id);
    }catch(error){
        if(!error.key)throw error;
        if(error.retryAfter)res.set('Retry-After',String(error.retryAfter));
        res.status(error.status).send(res.locals.tr(error.key));
    }
}

module.exports={form,sendReset,reset,afterPassword,secondFactor,dashboard,change,adminRevoke};

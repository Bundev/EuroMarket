const {createHmac,createHash,randomBytes,randomUUID,timingSafeEqual}=require('node:crypto');
const bcrypt=require('bcrypt');
const db=require('../config/db');
const transaction=require('../config/transaction');
const {getAuthSecurity,normalizedEmail}=require('./authSecurity');
const {budget,fault}=require('./emailVerification');
const {createCache}=require('./publicCache');
const totp=require('./accountTotp');
const mail=require('./siteMail');
const {translate}=require('./i18n');
const metrics=require('./performanceMetrics');
const log=require('./logError');

const stateCache=createCache('account security schema',{limit:1,ttl:10000});
const historyKeys={new_browser:'securityNewBrowser',password_changed:'securityPasswordChanged',password_reset:'securityResetDone',
    email_changed:'securityEmailChanged',totp_enabled:'securityTotpEnabled',totp_disabled:'securityTotpDisabled',
    recovery_codes:'securityCodesChanged',sessions_revoked:'securitySessionsRevoked',admin_revoke:'securitySessionsRevoked',restriction:'securityRestriction'};
const activeQueues=[];
const MAX_MAIL_QUEUE=32;
let concurrent=0;
const tokenShape=/^[A-Za-z0-9_-]{43}$/;
const validPassword=value=>typeof value==='string'&&value.length>=8&&Buffer.byteLength(value)<=72;
const hmac=(kind,value)=>createHmac('sha256',process.env.SESSION_SECRET).update(JSON.stringify(['account-security-v1',kind,value])).digest();
const tokenHash=value=>createHash('sha256').update(value).digest();
const equal=(left,right)=>Boolean(Buffer.isBuffer(left)&&Buffer.isBuffer(right)&&left.length===right.length&&timingSafeEqual(left,right));

function enabled(){
    return stateCache.get('schema',async()=>{
        try{
            const [[row]]=await db.query('SELECT id FROM account_security_settings WHERE id=1');
            return Boolean(row);
        }catch(error){
            if(error.code==='ER_NO_SUCH_TABLE')return false;
            throw error;
        }
    });
}

function deviceOf(header){
    const ua=String(header||'').slice(0,350);
    const platform=/Android/i.test(ua)?'Android':/iPhone|iPad/i.test(ua)?'iOS':
        /Windows/i.test(ua)?'Windows':/Mac OS/i.test(ua)?'macOS':/Linux/i.test(ua)?'Linux':'unknown';
    const browser=/Edg(?:A|iOS)?\//i.test(ua)?'Edge':/OPR\/|Opera/i.test(ua)?'Opera':
        /Firefox\/|FxiOS\//i.test(ua)?'Firefox':/Chrome\/|CriOS\//i.test(ua)?'Chrome':/Safari\//i.test(ua)?'Safari':'unknown';
    const device=/iPad|Tablet/i.test(ua)||(/Android/i.test(ua)&&!/Mobile/i.test(ua))?'tablet':
        /iPhone|Android|Mobile/i.test(ua)?'mobile':platform==='unknown'?'unknown':'desktop';
    return {device,platform,browser};
}
const sessionCall=(session,operation)=>new Promise((resolve,reject)=>session[operation](error=>error?reject(error):resolve()));
async function rotate(req){
    const {selectedCountry,pendingSavedSearch}=req.session;
    await sessionCall(req.session,'regenerate');
    if(selectedCountry)req.session.selectedCountry=selectedCountry;
    if(pendingSavedSearch)req.session.pendingSavedSearch=pendingSavedSearch;
}
async function lockUser(conn,id){
    const [[user]]=await conn.execute('SELECT id,name,role,status,email,email_verified_at,preferred_locale,password_hash,security_epoch,security_email FROM users WHERE id=? FOR UPDATE',[id]);
    return user;
}

async function history(conn,user,kind,{key=randomUUID(),mailOwner=true,notifyBell=true}={}){
    const name=historyKeys[kind];
    if(!name)throw new Error('ACCOUNT_HISTORY_INVALID');
    const [row]=await conn.execute(
        'INSERT IGNORE INTO account_security_history(user_id,kind,dedupe,mail_pending) VALUES (?,?,?,?)',
        [user.id,kind,hmac('history',[user.id,kind,key]),Number(mailOwner&&user.email_verified_at&&user.security_email?1:0)]);
    if(row.affectedRows&&notifyBell)await require('../models/notification.model').insertEvent(conn,user.id,'security:'+row.insertId,
        translate(user.preferred_locale||'ru',name),'/profile/security','listing_status');
}

async function createSession(req,user,{legacy=false}={}){
    const metadata=deviceOf(req.get('user-agent'));
    const reference=randomUUID();
    const result=await transaction(async conn=>{
        const current=await lockUser(conn,user.id);
        if(!current||Number(current.security_epoch)!==Number(user.security_epoch||0)||current.role!==user.role)return null;
        if(legacy&&current.security_epoch!==0)return null;
        if(!['active','blocked'].includes(current.status))return null;
        if(!legacy&&current.status==='active'&&metadata.browser!=='unknown'){
            const [[device]]=await conn.execute(
                'SELECT COUNT(*) AS known,MAX(browser=? AND platform=? AND device=?) AS familiar FROM account_security_sessions WHERE user_id=?',
                [metadata.browser,metadata.platform,metadata.device,current.id]);
            if(Number(device.known)>0&&!device.familiar){
                await history(conn,current,'new_browser',{key:Math.floor(Date.now()/3600000)});
                require('./antiFraud').observe('login_unfamiliar',{account:current.id,key:Math.floor(Date.now()/3600000)});
            }
        }
        await conn.execute(
            'INSERT INTO account_security_sessions(id,user_id,sid_hash,browser,platform,device,expires_at) VALUES (?,?,?,?,?,?,UTC_TIMESTAMP(3)+INTERVAL 7 DAY)',
            [reference,current.id,hmac('sid',req.sessionID),metadata.browser,metadata.platform,metadata.device]);
        const [old]=await conn.execute('SELECT id FROM account_security_sessions WHERE user_id=? AND id<>? ORDER BY last_seen DESC,created_at DESC,id DESC LIMIT 100 OFFSET 29',[current.id,reference]);
        if(old.length)await conn.query('DELETE FROM account_security_sessions WHERE user_id=? AND id IN (?) AND id<>?',[current.id,old.map(row=>row.id),reference]);
        return current;
    });
    if(!result)return null;
    req.session.securityRef=reference;
    req.session.securityEpoch=result.security_epoch;
    req.session.securityRole=result.role;
    return result;
}

async function gate(req,res,next){
    const session=req.session;
    const id=session?.user?.id||session?.restrictedUserId;
    if(!id)return next();
    try{
        if(!session.securityRef&&!await enabled())return next();
        res.locals.accountSecurityEnabled=true;
        if(!session.securityRef){
            const [[user]]=await db.execute('SELECT id,role,security_epoch FROM users WHERE id=?',[id]);
            if(user&&(!session.user||session.user.role===user.role)&&await createSession(req,user,{legacy:true}))return next();
        }else{
            const [[row]]=await db.execute(
                'SELECT u.security_epoch,u.role,s.id,s.sid_hash,s.last_seen<UTC_TIMESTAMP(3)-INTERVAL 5 MINUTE AS stale '+
                'FROM users u JOIN account_security_sessions s ON s.user_id=u.id AND s.id=? WHERE u.id=? AND s.expires_at>UTC_TIMESTAMP(3)',
                [session.securityRef,id]);
            if(row&&Number(row.security_epoch)===Number(session.securityEpoch)&&row.role===session.securityRole&&equal(row.sid_hash,hmac('sid',req.sessionID))){
                if(row.stale)void db.execute('UPDATE account_security_sessions SET last_seen=UTC_TIMESTAMP(3) WHERE id=? AND last_seen<UTC_TIMESTAMP(3)-INTERVAL 5 MINUTE',[row.id])
                    .catch(error=>log('ACCOUNT_SESSION_TOUCH',error));
                return next();
            }
        }
        await rotate(req);
        return next();
    }catch(error){return next(error);}
}

async function retire(req,ref=req.session.securityRef){
    const id=req.session.user?.id||req.session.restrictedUserId;
    if(id&&ref)await db.execute('DELETE FROM account_security_sessions WHERE user_id=? AND id=?',[id,ref]);
}

async function factorEnabled(connection,id){
    const [[row]]=await connection.execute('SELECT user_id FROM account_totp WHERE user_id=?',[id]);
    return Boolean(row);
}

async function consumeFactor(conn,id,input){
    const [[row]]=await conn.execute('SELECT secret_box,last_step FROM account_totp WHERE user_id=? FOR UPDATE',[id]);
    if(!row)return false;
    if(typeof input!=='string')return false;
    if(/^\d{6}$/.test(input)){
        const step=totp.resolve(totp.open(id,row.secret_box),input,Number(row.last_step));
        if(step===null)return false;
        await conn.execute('UPDATE account_totp SET last_step=? WHERE user_id=?',[step,id]);
        return true;
    }
    const recovery=input.trim().toLowerCase().replace(/[- ]/g,'');
    if(!/^[a-f0-9]{24}$/.test(recovery))return false;
    const [result]=await conn.execute('DELETE FROM account_recovery_codes WHERE user_id=? AND code_hash=?',[id,totp.recoveryHash(id,recovery)]);
    return result.affectedRows===1;
}

async function renewRecovery(conn,id){
    const codes=totp.recovery();
    await conn.execute('DELETE FROM account_recovery_codes WHERE user_id=?',[id]);
    await conn.query('INSERT INTO account_recovery_codes(user_id,code_hash) VALUES ?',
        [codes.map(code=>[id,totp.recoveryHash(id,code.replace(/-/g,''))])]);
    return codes;
}
async function removeAccess(conn,id){
    await conn.execute('UPDATE users SET security_epoch=security_epoch+1 WHERE id=?',[id]);
    await conn.execute('DELETE FROM account_security_sessions WHERE user_id=?',[id]);
    await conn.execute('DELETE FROM account_password_resets WHERE user_id=?',[id]);
    await conn.execute('DELETE FROM email_verification_codes WHERE user_id=?',[id]);
}

async function rate(scope,req,account,limit=12){
    const rules=[['security-'+scope+'-ip',req.ip,limit*6]];
    if(account)rules.push(['security-'+scope+'-account',account,limit]);
    await budget(rules);
}
async function authorise(req,conn,prior){
    const current=await lockUser(conn,prior.id);
    if(!current||current.status!=='active'||current.role!==prior.role||current.password_hash!==prior.password_hash||
        Number(current.security_epoch)!==Number(req.session.securityEpoch))throw fault('securityCheckFailed',403);
    const [[session]]=await conn.execute('SELECT id FROM account_security_sessions WHERE user_id=? AND id=? AND expires_at>UTC_TIMESTAMP(3) FOR UPDATE',
        [current.id,req.session.securityRef]);
    if(!session)throw fault('securityCheckFailed',403);
    if(await factorEnabled(conn,current.id)&&!await consumeFactor(conn,current.id,req.body?.code))throw fault('securityCheckFailed',403);
    return current;
}
async function verifyCurrent(req){
    const id=req.session.user.id;
    await rate('reauth',req,id);
    const password=req.body?.password;
    if(typeof password!=='string'||!password||Buffer.byteLength(password)>72)throw fault('securityCheckFailed',403);
    const [[user]]=await db.execute('SELECT id,role,password_hash FROM users WHERE id=?',[id]);
    if(!user||!await require('../models/user.model').verifyPassword(password,user.password_hash))throw fault('securityCheckFailed',403);
    return user;
}
const hashPassword=value=>getAuthSecurity().bcryptWork(()=>bcrypt.hash(value,12));

async function applyPasswordReset(req){
    const {token,password,confirmation}=req.body||{};
    await rate('reset-token',req,null,8);
    if(typeof token!=='string'||!tokenShape.test(token)||!validPassword(password)||password!==confirmation)throw fault('securityResetInvalid');
    const digest=tokenHash(token);
    const [[attempt]]=await db.execute('SELECT user_id FROM account_password_resets WHERE token_hash=? AND expires_at>UTC_TIMESTAMP(3)',[digest]);
    if(!attempt)throw fault('securityResetInvalid');
    const next=await hashPassword(password);
    return transaction(async conn=>{
        const user=await lockUser(conn,attempt.user_id);
        const [[current]]=await conn.execute('SELECT token_hash,security_epoch FROM account_password_resets WHERE user_id=? AND expires_at>UTC_TIMESTAMP(3) FOR UPDATE',[attempt.user_id]);
        if(!user?.email_verified_at||!current||current.security_epoch!==user.security_epoch||!equal(digest,current.token_hash))throw fault('securityResetInvalid');
        await conn.execute('UPDATE users SET password_hash=? WHERE id=?',[next,user.id]);
        await removeAccess(conn,user.id);
        await history(conn,user,'password_reset');
        return user.id;
    });
}

function drainMail(){
    if(concurrent>=2||!activeQueues.length)return;
    concurrent++;
    const item=activeQueues.shift();
    void issueReset(item).catch(error=>log('PASSWORD_RECOVERY',error)).finally(()=>{concurrent--;drainMail();});
}
async function requestReset(req,context){
    const email=normalizedEmail(req.body?.email);
    await rate('reset-request',req,email||null,4);
    if(!email||!mail.address(email)||activeQueues.length>=MAX_MAIL_QUEUE)return;
    activeQueues.push({email,ip:req.ip,...context});
    setImmediate(drainMail);
}
async function issueReset({email,ip,brand,origin,mock}){
    const token=randomBytes(32).toString('base64url');
    const digest=tokenHash(token);
    const user=await transaction(async conn=>{
        const [[found]]=await conn.execute('SELECT id FROM users WHERE email=? AND BINARY LOWER(email)=BINARY ?',[email,email]);
        if(!found)return null;
        const current=await lockUser(conn,found.id);
        if(!current?.email_verified_at||normalizedEmail(current.email)!==email)return null;
        const [[recent]]=await conn.execute('SELECT user_id FROM account_password_resets WHERE user_id=? AND expires_at>UTC_TIMESTAMP(3)+INTERVAL 29 MINUTE',[current.id]);
        if(recent)return null;
        await conn.execute('INSERT INTO account_password_resets(user_id,token_hash,security_epoch,expires_at) VALUES (?,?,?,UTC_TIMESTAMP(3)+INTERVAL 30 MINUTE) '+
            'ON DUPLICATE KEY UPDATE token_hash=VALUES(token_hash),security_epoch=VALUES(security_epoch),expires_at=VALUES(expires_at)',
            [current.id,digest,current.security_epoch]);
        return current;
    });
    require('./antiFraud').observe('password_reset',{account:user?.id,ip,key:randomUUID()});
    if(!user)return;
    try{
        const url=new URL('/password-reset',origin);
        if(url.protocol!=='https:'&&process.env.NODE_ENV==='production')throw new Error('PASSWORD_RECOVERY_ORIGIN');
        url.hash=token;
        await mail.send(mail.security({to:user.email,language:user.preferred_locale||'ru',brand,
            key:'securityResetMail',url:url.href}),mock);
    }catch(error){
        await db.execute('DELETE FROM account_password_resets WHERE user_id=? AND token_hash=?',[user.id,digest]);
        await mail.recordError('password_recovery',error);
    }
}

async function tick({brand,mock}={}){
    if(metrics.underPressure()||metrics.poolStatus().some(pool=>pool.queued>0)||!await enabled())return 0;
    const pending=await transaction(async conn=>{
        const [rows]=await conn.query('SELECT h.id,h.kind,u.email,u.email_verified_at,u.security_email,u.preferred_locale FROM account_security_history h '+
            'JOIN users u ON u.id=h.user_id WHERE h.mail_pending=1 ORDER BY h.id LIMIT 5 FOR UPDATE SKIP LOCKED');
        if(rows.length)await conn.query('UPDATE account_security_history SET mail_pending=0 WHERE id IN (?)',[rows.map(row=>row.id)]);
        return rows;
    });
    for(const row of pending){
        if(!row.email_verified_at||!row.security_email)continue;
        try{await mail.send(mail.security({to:row.email,language:row.preferred_locale||'ru',brand,key:historyKeys[row.kind]}),mock);}
        catch(error){await mail.recordError('account_security',error);}
    }
    return pending.length;
}
async function maintain(){
    if(!await enabled()||metrics.underPressure())return;
    const days=(await require('./antiFraud').policy())?.retention_days||30;
    await db.execute('DELETE FROM account_security_history WHERE created_at<UTC_TIMESTAMP(3)-INTERVAL ? DAY LIMIT 500',[days]);
    await db.query('DELETE FROM account_security_sessions WHERE expires_at<UTC_TIMESTAMP(3) LIMIT 500');
    await db.query('DELETE FROM account_password_resets WHERE expires_at<UTC_TIMESTAMP(3) LIMIT 500');
}
function start(){
    let work,lastPrune=0;
    const run=metrics.task('account security notifications',async()=>{
        if(!await enabled())return;
        await tick({brand:await require('./siteBranding').publicRead()});
        if(Date.now()-lastPrune>60000){await maintain();lastPrune=Date.now();}
    });
    const timer=setInterval(()=>{
        if(!work)work=run().catch(error=>log('ACCOUNT_SECURITY_WORKER',error)).finally(()=>{work=null;});
    },5000).unref();
    return async()=>{clearInterval(timer);await work;};
}

module.exports={enabled,gate,rotate,retire,sessionCall,createSession,lockUser,history,historyKeys,rate,factorEnabled,consumeFactor,
    renewRecovery,removeAccess,authorise,verifyCurrent,hashPassword,validPassword,requestReset,applyPasswordReset,start,tick};

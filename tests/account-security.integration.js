const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const {randomBytes,randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const fs=require('node:fs/promises');
const path=require('node:path');
const bcrypt=require('bcrypt');

async function verified(){
    await require('./test-environment')();
    const db=require('../config/db');
    const [[row]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(row.name,'euromarket_test');
    return db;
}

async function server(){
    const inherited=process.env.SESSION_SECRET;
    const db=await verified();
    process.env.SESSION_SECRET=inherited;
    process.env.AUTH_RATE_STORE='mariadb';
    const sessions=require('../config/session');
    const errors=require('../middleware/httpErrors');
    const handle=errors.handleError;
    errors.handleError=(error,req,res,next)=>{
        console.error('Fixture rendering error',error.name,error.stack?.split('\n').filter(line=>line.trim().startsWith('at ')).slice(0,5).join('\n'));
        handle(error,req,res,next);
    };
    const app=require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://configured.example.invalid'},
        trustedProxies:false,sessionMiddleware:sessions});
    app.locals.testEmailSend=async message=>process.send({mail:message});
    const listener=app.listen(0,'127.0.0.1',()=>process.send({port:listener.address().port}));
    process.on('message',async command=>{
        if(command==='mail-tick'){
            await require('../services/accountSecurity').tick({brand:{name:'Fixture'},mock:app.locals.testEmailSend});
            process.send({worked:true});
        }
        if(command==='stop')listener.close(async()=>{
            await sessions.store.close();
            await db.end();
            process.disconnect();
        });
    });
}

async function run(){
    const db=await verified();
    process.env.ACCOUNT_TOTP_KEY=randomBytes(48).toString('hex');
    const migrate=require('./apply-migrations');
    const [previousRollout]=await db.query('SELECT id FROM email_verification_rollout WHERE id=1').catch(error=>{
        if(error.code==='ER_NO_SUCH_TABLE')return [[]];
        throw error;
    });
    await migrate(db,['049_email_verification.sql','059_anti_fraud.sql']);
    const [[beforeSecurity]]=await db.query('SELECT version FROM anti_fraud_policy WHERE id=1');
    await migrate(db,['061_account_security.sql']);
    const [[initial]]=await db.query('SELECT version FROM anti_fraud_policy WHERE id=1');
    await migrate(db,['061_account_security.sql']);
    const [[again]]=await db.query('SELECT version FROM anti_fraud_policy WHERE id=1');
    assert.equal(again.version,initial.version);
    const users=[],children=[],outbox=[];
    const password='Strong fixture pass 01',newPassword='Strong fixture pass 02',finalPassword='Strong fixture pass 03';
    const idPart=randomUUID();
    const owners=[];
    const totp=require('../services/accountTotp');
    try{
        for(const [role,verified] of [['user',true],['user',false],['admin',true],['user',true]]){
            const email='security-fixture-'+owners.length+'-'+idPart+'@example.invalid';
            const [user]=await db.execute('INSERT INTO users(name,email,role,password_hash,email_verified_at) VALUES (?,?,?,?,IF(?,UTC_TIMESTAMP(3),NULL))',
                ['Account fixture',email,role,await bcrypt.hash(password,4),verified]);
            owners.push({id:user.insertId,email});users.push(user.insertId);
        }
        const [owner,unverified,admin,other]=owners;
        async function launch(){
            const worker=fork(__filename,[],{env:{...process.env,AVIZO_ACCOUNT_SECURITY_CHILD:'1'},stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
            children.push(worker);
            const port=await new Promise((resolve,reject)=>{
                const timeout=setTimeout(()=>reject(new Error('Fixture did not start')),15000);
                worker.on('message',message=>{
                    if(message.mail)outbox.push(message.mail);
                    if(message.port){clearTimeout(timeout);resolve(message.port);}
                });
                worker.once('exit',code=>{clearTimeout(timeout);reject(new Error('Fixture terminated '+code));});
            });
            return {origin:'http://127.0.0.1:'+port,worker};
        }
        const [primary,secondary]=await Promise.all([launch(),launch()]);
        class Client {
            constructor(origin=primary.origin){this.origin=origin;this.cookie='';this.csrf='';}
            async request(url,body,status,options={}){
                const headers={cookie:this.cookie,'user-agent':options.agent||'Mozilla/5.0 (Windows NT 10.0) Chrome/121 Safari/537.36',...options.headers};
                if(body!==undefined)headers['X-CSRF-Token']=options.token??this.csrf;
                const response=await fetch(this.origin+url,{method:body===undefined?'GET':'POST',redirect:'manual',headers,
                    ...(body===undefined?{}:{body:new URLSearchParams(body)})});
                const text=await response.text();
                const cookie=response.headers.get('set-cookie');
                if(cookie)this.cookie=cookie.split(';')[0];
                this.csrf=text.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)?.[1]||
                    text.match(/name="_csrf" value="([a-f0-9]{64})"/)?.[1]||this.csrf;
                if(Array.isArray(status))assert.ok(status.includes(response.status),url+' responded '+response.status);
                else assert.equal(response.status,status,url+' responded '+response.status);
                return {text,next:response.headers.get('location'),referrer:response.headers.get('referrer-policy')};
            }
            async login(email,pass=password,agent){
                await this.request('/login',undefined,200,{agent});
                const pre=this.cookie;
                const result=await this.request('/login',{email,password:pass},[302,303],{agent});
                assert.ok(pre&&this.cookie!==pre,'Login must rotate SID');
                return result.next;
            }
        }
        const user=new Client(),otherSession=new Client(secondary.origin);
        assert.equal(await user.login(owner.email),'/');
        assert.equal(await otherSession.login(owner.email),'/');
        const sessionPage=await user.request('/profile/security',undefined,200);
        const fullSid=decodeURIComponent(user.cookie.split('=')[1]);
        assert.ok(!sessionPage.text.includes(fullSid));
        const handle=sessionPage.text.match(/name="handle" type="hidden" value="([0-9a-f-]{36})"/)?.[1];
        assert.ok(handle);
        await user.request('/profile/security/session',{handle},403,{token:'invalid'});
        await user.request('/profile/security/session',{handle},303);
        await otherSession.request('/profile/security',undefined,302);

        const resetClient=new Client(),ghost=new Client(secondary.origin);
        await resetClient.request('/password-recovery',undefined,200);
        await ghost.request('/password-recovery',undefined,200);
        const responses=await Promise.all([
            resetClient.request('/password-recovery',{email:owner.email},202),
            ghost.request('/password-recovery',{email:owner.email},202),
            ghost.request('/password-recovery',{email:unverified.email},202)
        ]);
        assert.equal(responses[0].referrer,'no-referrer');
        assert.ok(responses.every(item=>!item.text.includes(owner.email)));
        for(let step=0;step<80&&!outbox.length;step++)await delay(25);
        assert.equal(outbox.length,1);
        await delay(200);
        assert.equal(outbox.length,1);
        const link=outbox[0].text.split('\n').find(value=>value.startsWith('https://'));
        const url=new URL(link);
        assert.equal(url.origin,'https://configured.example.invalid');
        assert.equal(url.pathname,'/password-reset');
        assert.equal(url.search,'');
        const token=url.hash.slice(1);
        const [[stored]]=await db.execute('SELECT token_hash FROM account_password_resets WHERE user_id=?',[owner.id]);
        assert.ok(stored.token_hash.toString('hex')!==token);
        await resetClient.request('/password-reset',undefined,200);
        await ghost.request('/password-reset',undefined,200);
        await db.execute('UPDATE account_password_resets SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE user_id=?',[owner.id]);
        await resetClient.request('/password-reset',{token,password:newPassword,confirmation:newPassword},400);
        await db.execute('UPDATE account_password_resets SET expires_at=UTC_TIMESTAMP(3)+INTERVAL 20 MINUTE WHERE user_id=?',[owner.id]);
        const resetBody={token,password:newPassword,confirmation:newPassword};
        await resetClient.request('/password-reset',resetBody,403,{token:'invalid'});
        const first=fetch(resetClient.origin+'/password-reset',{method:'POST',redirect:'manual',headers:{cookie:resetClient.cookie,'X-CSRF-Token':resetClient.csrf},body:new URLSearchParams(resetBody)});
        const second=fetch(ghost.origin+'/password-reset',{method:'POST',redirect:'manual',headers:{cookie:ghost.cookie,'X-CSRF-Token':ghost.csrf},body:new URLSearchParams(resetBody)});
        assert.deepEqual((await Promise.all([first,second])).map(result=>result.status).sort(),[303,400]);
        await user.request('/profile/security',undefined,302);
        await resetClient.request('/password-reset',undefined,200);
        await resetClient.request('/password-reset',resetBody,400);

        assert.equal(await user.login(owner.email,newPassword),'/');
        await user.request('/profile/security',undefined,200);
        await user.request('/profile/security/setup',{password:newPassword},303);
        const enrollment=await user.request('/profile/security',undefined,200);
        assert.ok(enrollment.text.includes('data:image/gif;base64,'));
        const key=enrollment.text.match(/<code>([A-Z2-7]{32})<\/code>/)?.[1];
        assert.ok(key);
        const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        const digits=[...key].map(char=>alphabet.indexOf(char).toString(2).padStart(5,'0')).join('');
        const secret=Buffer.from(digits.match(/.{8}/g).map(value=>parseInt(value,2)));
        const step=()=>Math.floor(Date.now()/30000);
        const current=step();
        const created=await user.request('/profile/security/enable',{password:newPassword,code:totp.codeAt(secret,current)},200);
        const codes=[...created.text.matchAll(/<code>([a-f0-9-]{27})<\/code>/g)].map(match=>match[1]);
        assert.equal(codes.length,10);
        const [[factor]]=await db.execute('SELECT secret_box FROM account_totp WHERE user_id=?',[owner.id]);
        assert.ok(!factor.secret_box.includes(secret));
        const [[recovery]]=await db.execute('SELECT code_hash FROM account_recovery_codes WHERE user_id=? LIMIT 1',[owner.id]);
        assert.ok(!recovery.code_hash.toString('hex').includes(codes[0]));
        const challenge=new Client(secondary.origin);
        assert.equal(await challenge.login(owner.email,newPassword),'/login/second-factor');
        await challenge.request('/profile/security',undefined,302);
        await challenge.request('/my-listings',undefined,302);
        await challenge.request('/login/second-factor',undefined,200);
        await challenge.request('/login/second-factor',{code:totp.codeAt(secret,current)},401);
        await challenge.request('/login/second-factor',{code:codes[0]},302);
        await challenge.request('/profile/security',undefined,200);
        const replay=new Client();
        assert.equal(await replay.login(owner.email,newPassword),'/login/second-factor');
        await replay.request('/login/second-factor',undefined,200);
        await replay.request('/login/second-factor',{code:codes[0]},401);
        const recoveryCount=outbox.length;
        await resetClient.request('/password-recovery',undefined,200);
        await resetClient.request('/password-recovery',{email:owner.email},202);
        for(let index=0;index<100&&outbox.length===recoveryCount;index++)await delay(25);
        assert.ok(outbox.length>recoveryCount,'Second recovery link delivered');
        const secondLink=outbox.at(-1).text.split('\n').find(value=>value.startsWith('https://'));
        await resetClient.request('/password-reset',undefined,200);
        await resetClient.request('/password-reset',{token:new URL(secondLink).hash.slice(1),password:finalPassword,confirmation:finalPassword},303);
        assert.equal(await user.login(owner.email,finalPassword),'/login/second-factor');
        await user.request('/login/second-factor',undefined,200);
        await user.request('/login/second-factor',{code:codes[2]},302);
        await user.request('/profile/security',undefined,200);
        await user.request('/profile/security/disable',{password:finalPassword,code:'invalid'},403);
        await user.request('/profile/security/disable',{password:finalPassword,code:codes[1]},303);
        await challenge.request('/profile/security',undefined,302);
        const administrator=new Client();
        assert.equal(await administrator.login(admin.email),'/');
        await administrator.request('/admin/users/'+owner.id,undefined,200);
        await user.request('/profile/security',undefined,200);
        const revoke='/admin/security/anti-fraud/users/'+owner.id+'/revoke-sessions';
        await user.request(revoke,{password:newPassword},403);
        await administrator.request(revoke,{password:'wrong'},403);
        await administrator.request(revoke,{password},303);
        await user.request('/profile/security',undefined,302);
        const alive=new Client(secondary.origin);
        assert.equal(await alive.login(other.email,password,'AVIZO fixture'),'/');
        await alive.request('/profile/security',undefined,200);
        const before=outbox.length;
        await new Promise(resolve=>{
            secondary.worker.once('exit',resolve);
            secondary.worker.send('stop');
        });
        const restarted=await launch();
        restarted.worker.send('mail-tick');
        for(let step=0;step<100&&outbox.length===before;step++)await delay(30);
        assert.ok(outbox.length>before);
        assert.ok(outbox.slice(before).every(message=>!message.text.includes(newPassword)&&!message.text.includes(finalPassword)&&!message.text.includes(token)&&!message.text.includes(codes[0])));

        const fraud=require('../services/antiFraud');
        fraud.observe('login_ok',{account:other.id,ip:'192.0.2.7',key:'normal'});
        fraud.observe('login_unfamiliar',{account:other.id,ip:'192.0.2.7',key:'new-browser'});
        fraud.observe('password_recovered',{account:owner.id,key:'restored'});
        fraud.observe('contact',{account:owner.id,key:'changed-after-reset'});
        await fraud.flush();
        while(await fraud.tick()){}
        const [evidence]=await db.query('SELECT account_id,kind,score,reasons FROM anti_fraud_events WHERE account_id IN (?) ORDER BY id',[users]);
        assert.equal(evidence.find(row=>row.kind==='login_ok').score,0);
        assert.ok(evidence.find(row=>row.kind==='login_unfamiliar').score<30);
        assert.ok(JSON.stringify(evidence.find(row=>row.kind==='contact').reasons).includes('afterRecovery'));
        const [[safe]]=await db.execute('SELECT status FROM users WHERE id=?',[other.id]);
        assert.equal(safe.status,'active');
        if(process.env.AVIZO_ACCOUNT_SECURITY_SCREENSHOTS==='1'){
            await alive.request('/profile/security',undefined,200);
            const directory=path.resolve('docs/account-security-screenshots');
            await fs.mkdir(directory,{recursive:true});
            const cookie=alive.cookie.split('=');
            await require('./capture-admin-screens')(alive.origin+'/profile/security',directory,'.account-content',{
                focus:true,cookie:{name:cookie.shift(),value:cookie.join('=')}
            });
        }
        console.log('Account security passed: reset race, TOTP, recovery replay, CSRF, role checks and cross-process revocation.');
    }finally{
        for(const worker of children)if(worker.connected)worker.send('stop');
        await Promise.all(children.map(worker=>new Promise(resolve=>{
            if(worker.exitCode!==null)return resolve();
            const timeout=setTimeout(()=>{worker.kill();resolve();},4000);
            worker.once('exit',()=>{clearTimeout(timeout);resolve();});
        })));
        if(users.length){
            await db.query('DELETE FROM admin_logs WHERE admin_id IN (?)',[users]);
            await db.query('DELETE FROM anti_fraud_events WHERE account_id IN (?)',[users]);
            await db.query('DELETE FROM users WHERE id IN (?)',[users]);
        }
        await db.query('DELETE FROM account_security_settings WHERE id=1');
        if(!previousRollout.length)await db.query('DELETE FROM email_verification_rollout WHERE id=1');
        await db.execute('UPDATE anti_fraud_policy SET version=? WHERE id=1',[beforeSecurity.version]);
        await db.end();
    }
}

(process.env.AVIZO_ACCOUNT_SECURITY_CHILD==='1'?server():run()).catch(error=>{
    console.error(error.message,error.stack?.split('\n').filter(line=>line.trim().startsWith('at ')).slice(0,5).join('\n'));
    process.exitCode=1;
});

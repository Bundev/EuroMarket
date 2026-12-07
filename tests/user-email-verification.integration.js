const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const express = require('express');
const session = require('express-session');

async function test() {
    await require('./test-environment')();
    const db = require('../config/db');
    let server, originalPolicy;
    try {
        const [[target]] = await db.query('SELECT DATABASE() AS name');
        assert.equal(target.name, 'euromarket_test');
        const users = require('../models/user.model');
        const access = require('../services/emailAccess');
        const password = 'Fixture password 49!';
        const suffix = randomUUID().slice(0,8);
        const oldAddress = 'legacy-' + suffix + '@example.invalid';
        const currentAddress = 'buyer-' + suffix + '@example.invalid';
        const newAddress = 'new-' + suffix + '@example.invalid';
        const oldId = await users.createUser({ name: 'Legacy fixture', email: oldAddress, password });
        const [admin] = await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES ('Email Fixture Admin',?,'fixture','admin')",
            ['admin-' + suffix + '@example.invalid']);
        const apply = require('./apply-migrations');
        await apply(db,['049_email_verification.sql']);
        [[originalPolicy]] = await db.query("SELECT legacy_max_id, DATE_FORMAT(grace_until,'%Y-%m-%d %H:%i:%s.%f') AS grace_until FROM email_verification_rollout WHERE id=1");
        await db.execute('UPDATE email_verification_rollout SET legacy_max_id=?,grace_until=UTC_TIMESTAMP(3)+INTERVAL 30 DAY WHERE id=1',[admin.insertId]);
        const policy = await access.rollout();
        assert.ok(policy.in_grace);
        assert.ok(await access.allowed(oldId));
        assert.equal((await users.findByEmail(oldAddress)).email_verified_at, null);
        const mail = [];
        let fail = false;
        const sessions = session({ secret: process.env.SESSION_SECRET, resave:false, saveUninitialized:false });
        const app = express();
        app.get('/email-fixture/admin', sessions, (req,res) => {
            req.session.user = { id: admin.insertId };
            res.sendStatus(204);
        });
        const site = require('../config/app')({ settings:{ production:false, csp:'enforce', publicOrigin:'https://market.example.invalid' }, sessionMiddleware:sessions });
        site.locals.testEmailSend = message => {
            if (fail) throw Object.assign(new Error('private provider details'), { code:'EAUTH' });
            mail.push(message);
        };
        site.locals.testEmailVerify = () => {};
        app.use(site);
        server = await new Promise(resolve => { const listener = app.listen(0,'127.0.0.1',() => resolve(listener)); });
        const origin = 'http://127.0.0.1:' + server.address().port;
        const request = (path,cookie='',options={}) => fetch(origin+path,{ redirect:'manual', ...options,
            headers:{ Cookie:cookie,'Accept-Language':'uk',...options.headers } });
        function csrf(html) {
            const key = html.match(/name="favorites-csrf-token" content="([a-f0-9]+)"/)?.[1];
            assert.ok(key);
            return key;
        }
        const cookie = response => response.headers.getSetCookie().find(value=>value.startsWith('connect.sid=')).split(';')[0];
        const post = (path,sessionCookie,key,fields) => request(path,sessionCookie,{
            method:'POST',body:new URLSearchParams({_csrf:key,...fields})
        });
        const register = await request('/register');
        const guest = cookie(register);
        const guestKey = csrf(await register.text());
        const details = { name:'Email verification fixture', email:currentAddress, password };
        assert.equal((await post('/register',guest,guestKey,details)).status,303);
        for (let attempt=0;attempt<100 && !mail.length;attempt++) await delay(25);
        assert.equal(mail.length,1);
        assert.equal(mail[0].to,currentAddress);
        assert.match(mail[0].html,/<!doctype html>/i);
        assert.ok(mail[0].subject.includes((await require('../services/siteBranding').read()).name));
        const logo = 'a'.repeat(64) + '.webp';
        const brandedMail = require('../services/siteMail').render({
            to: currentAddress, language:'pl', brand:{name:'Fixture & Brand',images:{logo}},
            origin:'https://market.example.invalid', code:'000123'
        });
        assert.match(brandedMail.html,/alt="Fixture &amp; Brand"/);
        assert.ok(brandedMail.html.includes('https://market.example.invalid/site-brand/'+logo));
        const code = () => mail.at(-1).text.match(/(?:^|\n)(\d{6})(?:\n|$)/)[1];
        const first = code();
        const user = await users.findByEmail(currentAddress);
        assert.equal(user.email_verified_at,null);
        assert.equal(await access.allowed(user.id),false);
        const [[challenge]] = await db.execute('SELECT digest,TIMESTAMPDIFF(MINUTE,sent_at,expires_at) AS ttl FROM email_verification_codes WHERE user_id=?',[user.id]);
        assert.equal(challenge.ttl,15);
        assert.equal(challenge.digest.length,32);
        await apply(db,['049_email_verification.sql']);
        assert.equal((await access.rollout()).legacy_max_id,policy.legacy_max_id);

        assert.equal((await post('/register',guest,guestKey,details)).status,303);
        const login = await post('/login',guest,guestKey,{ email:currentAddress,password });
        assert.equal(login.headers.get('location'),'/profile/email');
        const logged = cookie(login);
        const page = await request('/profile/email',logged);
        assert.equal(page.status,200);
        const html = await page.text();
        assert.match(html,/autocomplete="one-time-code"/);
        const key = csrf(html);
        const path = '/profile/email/';
        const userPost = (action,fields,csrfKey=key) => post(path+action,logged,csrfKey,fields);
        assert.equal((await userPost('confirm',{code:first},'')).status,403);
        const cooldown = await userPost('send',{});
        assert.equal(cooldown.status,429);
        assert.ok(Number(cooldown.headers.get('retry-after'))>0);

        const [[category]] = await db.query('SELECT id FROM categories ORDER BY id LIMIT 1');
        const [[country]] = await db.query('SELECT id,currency FROM countries WHERE is_active=1 ORDER BY id LIMIT 1');
        const listing = require('../models/listing.model');
        const draftId = await listing.createListing({userId:user.id,categoryId:category.id,countryId:country.id,cityId:null,
            title:'Draft fixture',description:'An isolated verification fixture.',price:100,currency:country.currency});
        const blockedPublish = await post('/listings/'+draftId+'/publish',logged,key,{});
        assert.equal(blockedPublish.status,403);
        assert.doesNotMatch(await blockedPublish.text(),/emailVerificationRequired/);
        assert.equal((await post('/messages/start',logged,key,{listing_id:draftId})).status,403);
        const [conversation] = await db.execute('INSERT INTO conversations(listing_id,buyer_id,seller_id,listing_title) VALUES (?,?,?,?)',
            [draftId,user.id,oldId,'Email fixture chat']);
        assert.equal((await request('/messages/'+conversation.insertId,logged)).status,200);
        assert.equal((await request('/api/messages/'+conversation.insertId,logged)).status,200);
        assert.equal((await post('/api/messages/'+conversation.insertId,logged,key,{body:'Blocked',client_key:randomUUID()})).status,403);
        const [[stillDraft]] = await db.execute('SELECT status FROM listings WHERE id=?',[draftId]);
        assert.equal(stillDraft.status,'draft');

        const age = () => db.execute('UPDATE email_verification_codes SET sent_at=UTC_TIMESTAMP(3)-INTERVAL 61 SECOND WHERE user_id=?',[user.id]);
        await age();
        const resend = await Promise.all([userPost('send',{}),userPost('send',{})]);
        assert.deepEqual(resend.map(response=>response.status).sort(),[303,429]);
        assert.equal(mail.length,2);
        const second = code();
        assert.notEqual(second,first);
        for(let attempt=0;attempt<5;attempt++) assert.equal((await userPost('confirm',{ code:first })).status,400);
        assert.equal((await userPost('confirm',{code:second})).status,400);
        await age();
        assert.equal((await userPost('send',{})).status,303);
        await db.execute('UPDATE email_verification_codes SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE user_id=?',[user.id]);
        assert.equal((await userPost('confirm',{code:code()})).status,400);
        await age();
        assert.equal((await userPost('send',{})).status,303);
        const parallel = await Promise.all([userPost('confirm',{code:code()}),userPost('confirm',{code:code()})]);
        assert.deepEqual(parallel.map(response=>response.status).sort(),[303,400]);
        assert.ok((await users.findByEmail(currentAddress)).email_verified_at);
        assert.equal((await post('/listings/'+draftId+'/publish',logged,key,{})).status,302);
        assert.equal((await post('/api/messages/'+conversation.insertId,logged,key,{body:'Verified',client_key:randomUUID()})).status,200);

        await age();
        assert.equal((await userPost('change',{email:newAddress,password:'wrong password'})).status,400);
        assert.equal((await userPost('change',{email:newAddress,password})).status,303);
        assert.equal(mail.at(-1).to,newAddress);
        assert.equal((await users.findByEmail(newAddress)),null);
        assert.ok(await users.findByEmail(currentAddress));
        assert.equal((await userPost('confirm',{code:code()})).status,303);
        assert.equal(await users.findByEmail(currentAddress),null);
        assert.equal((await users.findByEmail(newAddress)).id,user.id);
        await age();
        assert.equal((await userPost('change',{email:'sixth-' + suffix + '@example.invalid',password})).status,429);

        const adminCookie = cookie(await request('/email-fixture/admin'));
        const section='/admin/system/email';
        assert.equal((await request(section,logged)).status,403);
        const control = await request(section,adminCookie);
        assert.equal(control.status,200);
        const adminKey=csrf(await control.text());
        assert.equal((await post(section+'/test',adminCookie,'',{})).status,403);
        assert.equal((await post(section+'/connection',adminCookie,adminKey,{})).status,303);
        assert.equal((await post('/admin/users/'+oldId+'/email/resend',adminCookie,adminKey,{})).status,303);
        const legacyCode = code();
        assert.equal(mail.at(-1).to,oldAddress);
        assert.equal((await post('/admin/users/'+oldId+'/email/resend',adminCookie,adminKey,{})).status,303);
        assert.equal(code(),legacyCode);
        fail = true;
        assert.equal((await post(section+'/test',adminCookie,adminKey,{})).status,303);
        const [[failure]] = await db.query('SELECT * FROM email_delivery_errors ORDER BY id DESC LIMIT 1');
        assert.equal(failure.reason,'authentication');
        assert.doesNotMatch(await (await request(section,adminCookie)).text(),/private provider details/);
        const legacyLoginPage = await request('/login');
        const legacyGuest = cookie(legacyLoginPage);
        const legacyLogin = await post('/login',legacyGuest,csrf(await legacyLoginPage.text()),{email:oldAddress,password});
        assert.equal(legacyLogin.status,302);
        assert.equal(legacyLogin.headers.get('location'),'/');
        const legacySession = cookie(legacyLogin);
        const legacyKey = csrf(await (await request('/profile/email',legacySession)).text());
        const legacyPost = (endpoint,fields) => post(path+endpoint,legacySession,legacyKey,fields);
        await db.execute('UPDATE email_verification_codes SET sent_at=UTC_TIMESTAMP(3)-INTERVAL 61 SECOND WHERE user_id=?',[oldId]);
        assert.equal((await legacyPost('send',{})).status,503);
        assert.equal((await legacyPost('confirm',{ code:legacyCode })).status,400);
        fail = false;
        await db.execute('UPDATE email_verification_codes SET sent_at=UTC_TIMESTAMP(3)-INTERVAL 61 SECOND WHERE user_id=?',[oldId]);
        assert.equal((await legacyPost('change',{email:newAddress,password})).status,303);
        assert.equal((await legacyPost('confirm',{code:code()})).status,400);
        assert.equal((await users.findByEmail(oldAddress)).id,oldId);
        assert.equal((await users.findByEmail(newAddress)).id,user.id);
        const [[audit]] = await db.execute("SELECT COUNT(*) AS total FROM admin_logs WHERE action='email_admin_resend' AND target_id=?",[oldId]);
        assert.equal(Number(audit.total),1);
        const verifiedUsers = await (await request('/admin/users?email_status=verified&search='+user.id,adminCookie)).text();
        assert.ok(verifiedUsers.includes(newAddress));
        const unverifiedUsers = await (await request('/admin/users?email_status=unverified&search='+user.id,adminCookie)).text();
        assert.ok(!unverifiedUsers.includes(newAddress));
        assert.match(await (await request('/admin',adminCookie)).text(),/id="overview-email"/);
        await db.query('UPDATE email_verification_rollout SET grace_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=1');
        assert.equal(await access.allowed(oldId),false);
        assert.equal(await access.allowed(user.id),true);

        console.log('Email verification: registration, resend race, expiry, five attempts, single use, address changes, grace, publication, chat, SMTP errors and admin security passed.');
    } finally {
        if(server){ server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
        try {
            if (originalPolicy) await db.execute('UPDATE email_verification_rollout SET legacy_max_id=?,grace_until=? WHERE id=1',
                [originalPolicy.legacy_max_id,originalPolicy.grace_until]);
        } finally { await db.end(); }
    }
}

test().catch(error=>{ console.error(error.stack); process.exitCode=1; });

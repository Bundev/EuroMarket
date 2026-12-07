const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const express = require('express');
const session = require('express-session');

async function test() {
    await require('./test-environment')();
    const db = require('../config/db');
    const reminders = require('../services/emailReminders');
    const notifications = require('../models/notification.model');
    let server, original;
    try {
        const [[target]] = await db.query('SELECT DATABASE() AS name');
        assert.equal(target.name,'euromarket_test');
        const suffix = randomUUID().slice(0,8);
        const email = 'reminder-' + suffix + '@example.invalid';
        const [admin] = await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES ('Reminders fixture',?,'fixture','admin')",
            ['reminder-admin-' + suffix + '@example.invalid']);
        const apply = require('./apply-migrations');
        const migrations = ['049_email_verification.sql','050_email_reminders.sql'];
        await apply(db,migrations);
        original = await reminders.settings();
        assert.ok(original);
        await db.query('UPDATE email_reminder_settings SET notifications_enabled=1,banner_enabled=1,first_hours=24,second_hours=72,third_hours=168,repeat_hours=168 WHERE id=1');
        const audience = session({ secret:process.env.SESSION_SECRET, resave:false, saveUninitialized:false });
        const app = express();
        app.get('/reminder-fixture/admin', audience, (req,res) => {
            req.session.user = { id:admin.insertId };
            res.sendStatus(204);
        });
        const site = require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},sessionMiddleware:audience});
        const captured = [];
        site.locals.testEmailSend = mail => captured.push(mail);
        app.use(site);
        server = await new Promise(resolve=>{const listener = app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin = 'http://127.0.0.1:' + server.address().port;
        const headers = { 'Accept-Language':'uk' };
        const request = (path,cookie='',options={}) => fetch(origin+path,{redirect:'manual',...options,headers:{...headers,Cookie:cookie,...options.headers}});
        const html = async (path,cookie='') => {
            const response = await request(path,cookie);
            assert.equal(response.status,200,path);
            return response.text();
        };
        const csrf = markup => markup.match(/name="favorites-csrf-token" content="([a-f0-9]+)"/)[1];
        const cookieFor = response => response.headers.getSetCookie().find(value=>value.startsWith('connect.sid=')).split(';')[0];
        const post = (path,cookie,token,fields={}) => request(path,cookie,{method:'POST',body:new URLSearchParams({_csrf:token,...fields})});
        const signup = await request('/register');
        const guest = cookieFor(signup), guestCsrf = csrf(await signup.text());
        const password = 'Reminders fixture password!';
        assert.equal((await post('/register',guest,guestCsrf,{name:'New reminder user',email,password})).status,303);
        const [[user]] = await db.execute('SELECT id FROM users WHERE email=?',[email]);
        const list = () => db.execute("SELECT id,event_key,link,read_at FROM notifications WHERE user_id=? AND event_key LIKE 'email-reminder:%' ORDER BY id",[user.id]).then(([items])=>items);
        assert.deepEqual((await list()).map(row=>row.event_key),['email-reminder:1']);
        assert.equal((await post('/register',guest,guestCsrf,{name:'Duplicate',email,password})).status,303);
        assert.equal((await list()).length,1);
        const login = await post('/login',guest,guestCsrf,{email,password});
        const logged = cookieFor(login);
        assert.equal(login.headers.get('location'),'/profile/email');
        const home = await html('/',logged);
        assert.match(home,/data-email-reminder-banner/);
        assert.doesNotMatch(await html('/'),/data-email-reminder-banner/);
        assert.doesNotMatch(await html('/profile/email',logged),/data-email-reminder-banner/);
        const key = csrf(home);
        const adminCookie = cookieFor(await request('/reminder-fixture/admin'));
        const adminPath = '/admin/system/email';
        const adminKey = csrf(await html(adminPath,adminCookie));
        assert.equal((await request(adminPath,logged)).status,403);

        const [notice] = await list();
        assert.equal((await request('/notifications/'+notice.id+'/open',logged)).headers.get('location'),'/profile/email');
        const notificationPage = await html('/notifications?kind=system',logged);
        assert.ok(notificationPage.includes('/notifications/'+notice.id+'/open'));
        async function pulse() { return (await request('/api/messages/unread?email_reminder=1',logged)).json(); }
        const initial = await pulse();
        assert.equal(initial.emailReminderVisible,true);
        assert.equal(initial.notifications,1);
        assert.equal(initial.latestNotification,String(notice.id));

        const dismiss = '/profile/email/reminder/dismiss';
        assert.equal((await post(dismiss,logged,'',{return_to:'/'})).status,403);
        const redirect = await post(dismiss,logged,key,{return_to:'//example.invalid'});
        assert.equal(redirect.headers.get('location'),'/');
        assert.equal((await pulse()).emailReminderVisible,false);
        assert.doesNotMatch(await html('/',logged),/data-email-reminder-banner/);
        assert.equal((await pulse()).notifications,1);
        const [[snoozed]] = await db.execute("SELECT TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(3),hidden_until) AS secs FROM email_reminder_state WHERE user_id=?",[user.id]);
        assert.ok(snoozed.secs >= 86390 && snoozed.secs <= 86400);
        await db.execute("UPDATE email_reminder_state SET hidden_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE user_id=?",[user.id]);
        assert.match(await html('/',logged),/data-email-reminder-banner/);

        const advance = (age,previousAge) => db.execute(`UPDATE email_reminder_state SET anchor_at=UTC_TIMESTAMP(3)-INTERVAL ? HOUR,
            last_sent_at=UTC_TIMESTAMP(3)-INTERVAL ? HOUR WHERE user_id=?`,[age,previousAge,user.id]);
        // A reloaded/restarted worker shares the same transactional schedule and idempotent event keys.
        delete require.cache[require.resolve('../services/emailReminders')];
        const restarted = require('../services/emailReminders');
        await advance(23,23);
        await reminders.processBatch();
        assert.equal((await list()).length,1);
        const worker = async (age,previousAge) => { await advance(age,previousAge); await Promise.all([reminders.processBatch(),restarted.processBatch()]); };
        await worker(24,24);
        assert.equal((await list()).length,2);
        await worker(72,48);
        assert.equal((await list()).length,3);
        await worker(168,96);
        assert.equal((await list()).length,4);
        await worker(300,167);
        assert.equal((await list()).length,4);
        await worker(336,168);
        assert.equal((await list()).length,5);
        await apply(db,migrations);
        assert.equal((await list()).length,5);

        const schedule = {first_hours:'24',second_hours:'72',third_hours:'168',repeat_hours:'240'};
        const configure = (fields, token=adminKey) => post(adminPath+'/reminders',adminCookie,token,fields);
        assert.equal((await configure(schedule,'')).status,403);
        assert.equal((await configure({...schedule,first_hours:'75'})).status,400);
        assert.equal((await configure({...schedule,banner_enabled:'1'})).status,303);
        await worker(1000,243);
        assert.equal((await list()).length,5);
        assert.equal((await pulse()).emailReminderVisible,true);
        assert.equal((await configure({...schedule,notifications_enabled:'1'})).status,303);
        assert.equal((await pulse()).emailReminderVisible,false);
        await worker(1000,192);
        assert.equal((await list()).length,5);
        await worker(1000,240);
        assert.equal((await list()).length,6);
        assert.equal((await configure({...schedule,notifications_enabled:'1',banner_enabled:'1'})).status,303);
        assert.equal((await pulse()).emailReminderVisible,true);
        const [[audit]] = await db.query("SELECT COUNT(*) AS n FROM admin_logs WHERE action='email_reminder_settings'");
        assert.ok(Number(audit.n)>=3);

        for(let attempt=0;attempt<100 && !captured.length;attempt++) await delay(25);
        const code = captured.find(message=>message.to===email).text.match(/(?:^|\n)(\d{6})(?:\n|$)/)[1];
        await advance(1500,250);
        const [confirmed] = await Promise.all([post('/profile/email/confirm',logged,key,{code}),reminders.processBatch()]);
        assert.equal(confirmed.status,303);
        const entries = await list();
        assert.ok(entries.length>=6 && entries.every(row=>row.read_at && row.link==='/profile'));
        assert.equal((await pulse()).emailReminderVisible,false);
        assert.equal(await notifications.count(user.id),0);
        assert.equal((await request('/notifications/'+notice.id+'/open',logged)).headers.get('location'),'/profile');
        assert.doesNotMatch(await html('/',logged),/data-email-reminder-banner/);
        await Promise.all([reminders.processBatch(),restarted.processBatch()]);
        assert.equal((await list()).length,entries.length);
        assert.match(await html('/profile',logged),/href="\/profile\/email"/);
        console.log('Email reminders: registration, snooze, milestones, concurrent and restarted jobs, admin controls, bell and confirmation passed.');
    } finally {
        if (server) { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
        try {
            if(original) await db.execute(`UPDATE email_reminder_settings SET notifications_enabled=?,banner_enabled=?,first_hours=?,
                second_hours=?,third_hours=?,repeat_hours=? WHERE id=1`,
            [original.notifications_enabled,original.banner_enabled,original.first_hours,original.second_hours,original.third_hours,original.repeat_hours]);
        } finally { await db.end(); }
    }
}

test().catch(error=>{console.error(error.stack);process.exitCode=1;});

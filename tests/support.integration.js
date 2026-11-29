const verify = require('./test-environment');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const session = require('express-session');
const sharp = require('sharp');

async function run() {
    const db = require('../config/db');
    const ids = [];
    let server, createdCountry, createdCategory;
    try {
        await require('./apply-migrations')(db, ['031_support_tickets.sql','032_listing_moderation.sql']);
        for (const role of ['user','user','admin']) {
            const [user] = await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES ('Support fixture',?,'fixture',?)", [randomUUID()+'@example.invalid',role]);
            ids.push(user.insertId);
        }
        const [owner,stranger,staff]=ids;
        const sessions = session({secret:randomUUID()+randomUUID(),saveUninitialized:false,resave:false});
        const app = express();
        app.get('/support-fixture/:id',sessions,(req,res)=>{
            const id=Number(req.params.id);
            if(!ids.includes(id))return res.sendStatus(404);
            req.session.user={id};
            res.sendStatus(204);
        });
        app.use(require('../config/app')({settings:{production:false,csp:'off',publicOrigin:'https://example.invalid'},trustedProxies:false,sessionMiddleware:sessions}));
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const base='http://127.0.0.1:'+server.address().port;
        async function login(id){
            const kickoff=await fetch(base+'/support-fixture/'+id);
            const cookie=kickoff.headers.get('set-cookie').split(';')[0];
            const page=await fetch(base+'/support',{headers:{cookie}});
            const csrf=(await page.text()).match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)?.[1];
            assert.ok(csrf);
            return {cookie,csrf};
        }
        const who=await login(owner), other=await login(stranger), admin=await login(staff);
        function req(actor,url,fields,token=actor.csrf){
            const headers={cookie:actor.cookie,accept:fields?'application/json':'text/html'};
            if(fields)headers['X-CSRF-Token']=token;
            return fetch(base+url,{method:fields?'POST':'GET',headers,redirect:'manual',body:fields instanceof FormData?fields:fields?new URLSearchParams(fields):undefined});
        }
        const ticket={category:'account',subject:'Support ticket fixture',body:'This is a support test.',request_key:randomUUID()};
        assert.equal((await req(who,'/support',ticket,'wrong')).status,403);
        const first=await req(who,'/support',ticket);
        assert.equal(first.status,200);
        const {redirect}=await first.json();
        const ticketId=Number(redirect.split('/').at(-1));
        assert.equal((await req(other,redirect)).status,404);
        assert.equal((await req(other,'/admin/support')).status,403);
        assert.equal((await req(who,redirect,{action:'priority',value:'urgent',request_key:randomUUID()})).status,403);
        const staffPath='/admin'+redirect;
        assert.equal((await req(admin,staffPath)).status,200);
        const queue=await (await req(admin,'/admin/support?status=open')).text();
        assert.match(queue,/support-admin-table/);
        assert.match(queue,/Support ticket fixture/);
        const reply={action:'reply',body:'This is a public reply.',request_key:randomUUID()};
        for(let i=0;i<2;i++)assert.equal((await req(admin,staffPath,reply)).status,200);
        assert.equal((await req(admin,staffPath,{action:'note',body:'Secret moderation note',request_key:randomUUID()})).status,200);
        const updates=await (await req(who,redirect+'/updates')).json();
        assert.equal(updates.messages.filter(m=>m.body===reply.body).length,1);
        assert.ok(!JSON.stringify(updates).includes('Secret moderation note'));
        assert.ok(updates.messages.every(message=>!Object.hasOwn(message,'author_name')));
        const through=String(updates.messages.at(-1).id);
        assert.equal((await req(who,redirect+'/read',{through},'wrong')).status,403);
        assert.equal((await req(other,redirect+'/read',{through})).status,404);
        assert.equal((await req(who,redirect+'/read',{through})).status,204);
        const customerPage=await (await req(who,redirect)).text();
        assert.ok(customerPage.includes(`action="${redirect}" enctype="multipart/form-data" data-support-upload`));
        assert.match(customerPage,/SUP-\d{4}-\d{6,}/);
        const customerReply={action:'reply',body:'Customer reply <script>fixture</script>',request_key:randomUUID()};
        const textReply=new FormData();
        for(const [name,value] of Object.entries(customerReply)) textReply.set(name,value);
        assert.equal((await req(who,redirect,textReply,'wrong')).status,403);
        assert.equal((await req(other,redirect,textReply)).status,404);
        await db.execute("UPDATE support_tickets SET updated_at=UTC_TIMESTAMP(3)-INTERVAL 1 DAY WHERE id=?",[ticketId]);
        const [[before]]=await db.execute('SELECT updated_at FROM support_tickets WHERE id=?',[ticketId]);
        const submissions=await Promise.all([req(who,redirect,textReply),req(who,redirect,textReply)]);
        for(const response of submissions){
            assert.equal(response.status,200);
            const accepted=await response.json();
            assert.equal(accepted.redirect,redirect);
            assert.match(accepted.requestKey,/^[0-9a-f-]{36}$/);
            assert.notEqual(accepted.requestKey,customerReply.request_key);
        }
        const [[after]]=await db.execute('SELECT status,updated_at FROM support_tickets WHERE id=?',[ticketId]);
        assert.equal(after.status,'waiting_support');
        assert.ok(after.updated_at>before.updated_at);
        const [[staffNotice]]=await db.execute('SELECT COUNT(*) AS total FROM notifications WHERE user_id=? AND event_key=? AND link=?',
            [staff,`support:staff:${ticketId}:${customerReply.request_key}`,staffPath]);
        assert.equal(Number(staffNotice.total),1);
        assert.equal((await (await req(who,redirect+'/updates')).json()).messages.filter(message=>message.body===customerReply.body).length,1);
        assert.doesNotMatch(await (await req(who,redirect)).text(),/<script>fixture<\/script>/);
        assert.equal((await req(who,redirect,{action:'status',value:'closed',request_key:randomUUID()})).status,200);
        const retry={action:'reply',body:'Reply after reopening',request_key:randomUUID()};
        const closed=await req(who,redirect,retry);
        assert.equal(closed.status,409);
        assert.equal((await closed.json()).error,require('../services/i18n').translate('ru','supportReplyClosed'));
        assert.equal((await req(who,redirect,{action:'status',value:'waiting_support',request_key:randomUUID()})).status,200);
        assert.equal((await req(who,redirect,retry)).status,200);
        const image=await sharp({create:{width:8,height:8,channels:3,background:'white'}}).png().toBuffer();
        const attachment=new FormData();
        for(const [k,v] of Object.entries({action:'reply',body:'Here is a test image.',request_key:randomUUID()}))attachment.set(k,v);
        attachment.set('files',new Blob([image],{type:'image/png'}),'fixture.png');
        assert.equal((await req(who,redirect,attachment)).status,200);
        const imageId=(await (await req(who,redirect+'/updates')).json()).messages.flatMap(m=>m.attachments).at(-1);
        assert.ok(imageId);
        assert.equal((await req(other,redirect+'/files/'+imageId)).status,404);
        const download=await req(who,redirect+'/files/'+imageId);
        assert.equal(download.status,200);assert.equal(download.headers.get('content-type'),'image/webp');
        assert.match((await req(who,redirect+'/files/'+imageId+'?preview=1')).headers.get('content-disposition'),/^attachment/);
        assert.match((await req(admin,staffPath+'/files/'+imageId+'?preview=1')).headers.get('content-disposition'),/^inline/);
        const [[country]]=await db.execute("SELECT id FROM countries WHERE code='DE'");
        if(!country) createdCountry=(await db.execute("INSERT INTO countries(code,name,currency,language) VALUES ('DE','Germany','EUR','de')"))[0].insertId;
        createdCategory=(await db.execute("INSERT INTO categories(slug,name) VALUES (?,'Moderation fixture')",[randomUUID()]))[0].insertId;
        const [{insertId: listing}]=await db.execute("INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status,review_version) VALUES (?,?,?,'Appeal listing fixture','Fixture',20,'EUR','rejected',3)",[owner,createdCategory,country?.id??createdCountry]);
        const decisionAppeal={category:'moderation',listing:String(listing),reviewVersion:'3',subject:'Review appeal fixture',body:'Please reconsider the listing decision.',request_key:randomUUID()};
        assert.equal((await req(other,'/support',decisionAppeal)).status,400);
        const listingAppeal = await req(who,'/support',decisionAppeal);
        assert.equal(listingAppeal.status,200);
        const listingAppealPath = (await listingAppeal.json()).redirect;
        assert.equal((await req(admin,'/admin'+listingAppealPath,{action:'listingAppeal',value:'requeue',body:'The listing will be reviewed again.',request_key:randomUUID()})).status,200);
        const [[queued]]=await db.execute('SELECT status,review_version FROM listings WHERE id=?',[listing]);
        assert.deepEqual(queued,{status:'pending_review',review_version:4});
        await require('../models/admin.model').setUserStatus(staff,owner,'blocked','Fixture reason',randomUUID(),{code:'spam'});
        assert.equal((await req(who,'/listings/create')).status,403);
        assert.equal((await req(who,'/support/new')).status,200);
        const appeal={category:'appeal',subject:'Appeal fixture',body:'Please review this restriction.',request_key:randomUUID()};
        const appeals=await Promise.all([req(who,'/support',appeal),req(who,'/support',{...appeal,request_key:randomUUID()})]);
        assert.ok(appeals.every(r=>r.status===200));
        const links=await Promise.all(appeals.map(r=>r.json()));
        assert.equal(links[0].redirect,links[1].redirect);
        const banner = await (await req(who,'/')).text();
        assert.match(banner,/data-restriction-banner/);
        assert.ok(banner.includes('href="/account-restriction"'));
        assert.doesNotMatch(await (await req(other,'/')).text(),/data-restriction-banner/);
        const restriction = await (await req(who,'/account-restriction')).text();
        assert.doesNotMatch(restriction,/data-restriction-banner/);
        assert.ok(restriction.includes('href="'+links[0].redirect+'"'));
        const currentAppeal = await (await req(who,links[0].redirect)).text();
        assert.match(currentAppeal,/support-restriction-facts/);
        assert.doesNotMatch(currentAppeal,/data-restriction-banner/);
        assert.match(await (await req(who,redirect)).text(),/data-restriction-banner/);
        const staffAppeal=await (await req(admin,'/admin'+links[0].redirect)).text();
        assert.match(staffAppeal,/Fixture reason/);
        assert.match(staffAppeal,/name="action" value="appeal"/);
        assert.equal((await req(admin,'/admin'+links[0].redirect,{action:'appeal',value:'lift',body:'Appeal accepted after reviewing the evidence.',request_key:randomUUID()})).status,200);
        const [[user]]=await db.execute('SELECT status FROM users WHERE id=?',[owner]);
        assert.equal(user.status,'active');
        assert.doesNotMatch(await (await req(who,'/')).text(),/data-restriction-banner/);
        const [[notices]]=await db.execute("SELECT COUNT(*) AS total FROM notifications WHERE user_id=? AND text=?",[owner,require('../services/i18n').translate('ru','supportReplyNotice')]);
        assert.equal(Number(notices.total),1);
        console.log('Support HTTP checks passed: multipart replies, CSRF, roles, isolation, images, retry, notifications, closed and reopened tickets, and appeals.');
    } finally {
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        for(const id of ids){
            await db.execute('DELETE FROM support_tickets WHERE user_id=?',[id]);
            await db.execute('DELETE FROM admin_logs WHERE admin_id=?',[id]);
            await db.execute('DELETE FROM listings WHERE user_id=?',[id]);
        }
        for(const id of ids)await db.execute('DELETE FROM users WHERE id=?',[id]);
        if(createdCategory)await db.execute('DELETE FROM categories WHERE id=?',[createdCategory]);
        if(createdCountry)await db.execute('DELETE FROM countries WHERE id=?',[createdCountry]);
        await db.end();
    }
}
verify().then(run).catch(error=>{console.error(error.stack);process.exitCode=1;});

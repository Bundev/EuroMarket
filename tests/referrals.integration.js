const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHmac } = require('node:crypto');
const express = require('express');
const session = require('express-session');
const verify = require('./test-environment');

const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const publicOrigin = 'https://market.example.invalid';

function sourcesTest() {
    const { touch, tagsFrom } = require('../services/registrationSources');
    for (const [host, expected] of [
        ['www.google.de', 'google'], ['bing.com', 'bing'], ['l.facebook.com', 'facebook'],
        ['www.instagram.com', 'instagram'], ['t.me', 'telegram'], ['m.tiktok.com', 'tiktok'],
        ['blog.example.invalid', 'other'], ['bing.com.example.invalid', 'other']
    ]) assert.equal(touch({}, 'https://' + host + '/?private=value', [], false).source, expected);
    assert.equal(touch({}, 'https://shop.example.invalid/?x=abc', ['shop.example.invalid'], false), null);
    assert.equal(touch({}, '', [], false).source, 'direct');
    assert.equal(touch({}, 'invalid', [], false).source, 'unknown');
    assert.deepEqual(tagsFrom({
        utm_source: 'google', utm_term: 'contact@example.invalid', utm_content: 'https://site.example',
        utm_medium: ['one', 'two'], utm_campaign: 'x'.repeat(90), password: 'allowed-input-test'
    }), { utm_source: 'google' });
}

async function run() {
    await verify();
    process.env.ANALYTICS_TEST_TRACKING = '1';
    process.env.SMS_WEBHOOK_URL = 'https://sms.example.invalid/fixture';
    process.env.SMS_WEBHOOK_TOKEN = 'test-only';
    process.env.SMS_VERIFICATION_KEY = '46'.repeat(32);
    sourcesTest();
    const db = require('../config/db');
    const referrals = require('../models/referral.model');
    const reports = require('../models/referralReport.model');
    const { keys, translate } = require('../services/i18n');
    const testKey = randomUUID();
    const users = [];
    const identityHashes = [];
    const fixtureIds = new Map();
    let server, original, previousLocales, previousRules;
    let network = 10;
    const suffix = '.example.invalid';
    const email = name => name.toLowerCase() + '-' + testKey + '@signup' + suffix;
    const hash = id => createHmac('sha256', process.env.SESSION_SECRET).update(id).digest();
    const [[target]] = await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name, 'euromarket_test');
    const applyMigrations = require('./apply-migrations');
    try {
        await applyMigrations(db, ['040_registration_referrals.sql']);
        await applyMigrations(db, ['040_registration_referrals.sql']);
        [[original]] = await db.execute('SELECT * FROM referral_settings WHERE id=1');
        assert.equal(original.enabled, 0, 'program starts disabled');
        assert.equal(original.attribution_days, 30);
        [[previousLocales]] = await db.query('SELECT * FROM market_locale_settings WHERE id=1');
        [[previousRules]] = await db.execute('SELECT description,rules FROM referral_program_texts WHERE locale=?', ['ru']);
        await db.execute(
            `INSERT INTO market_locale_settings (id,public_languages,admin_languages,public_default,admin_default)
             VALUES (1,?,?,'ru','ru') ON DUPLICATE KEY UPDATE public_languages=VALUES(public_languages),
             admin_languages=VALUES(admin_languages),public_default='ru',admin_default='ru'`,
            [JSON.stringify(keys), JSON.stringify(keys)]
        );

        async function fixture(name, role = 'user') {
            const [result] = await db.execute(
                "INSERT INTO users (name,email,password_hash,role) VALUES (?,?,'fixture',?)", [name, email(name), role]
            );
            users.push(result.insertId);
            const sessionKey = randomUUID();
            fixtureIds.set(sessionKey, result.insertId);
            return { id: result.insertId, key: sessionKey };
        }
        const administrator = await fixture('AdminReferrals', 'admin');
        const firstOwner = await fixture('MartaSeller');
        const secondOwner = await fixture('LeonSeller');
        const app = express();
        const sessions = session({ secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false });
        app.get('/referral-fixture/:key', sessions, (req, res) => {
            const id = fixtureIds.get(req.params.key);
            if (!id) return res.sendStatus(404);
            req.session.user = { id };
            if (keys.includes(req.query.lang)) {
                req.session.adminLocale = req.session.locale = req.query.lang;
                req.session.localeOverride = true;
            }
            const redirect = req.query.next;
            if (['/admin','/referrals','/admin/referrals','/admin/referrals?tab=codes','/admin/referrals?tab=settings'].includes(redirect)) {
                return res.redirect(redirect);
            }
            return res.sendStatus(204);
        });
        app.use(require('../config/app')({
            settings: { production: false, csp: 'enforce', publicOrigin },
            trustedProxies: ['127.0.0.1/32'], sessionMiddleware: sessions
        }));
        server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
        const origin = 'http://127.0.0.1:' + server.address().port;

        function browser(consent = false) {
            const cookies = new Map();
            const address = '192.0.2.' + network++;
            const analyticsId = consent ? randomBytes(16).toString('hex') : null;
            if (analyticsId) {
                cookies.set('em_analytics_consent', 'v2');
                cookies.set('em_analytics_id', analyticsId);
                identityHashes.push(hash(analyticsId));
            }
            return {
                analyticsId,
                async request(path, { fields, data, csrf, headers = {} } = {}) {
                    const header = {
                        'User-Agent': userAgent, 'X-Forwarded-For': address,
                        Cookie: [...cookies].map(([name,value]) => name + '=' + value).join('; '),
                        ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...headers
                    };
                    if (data) header['Content-Type'] = 'application/json';
                    const response = await fetch(origin + path, { redirect:'manual', method: fields || data ? 'POST' : 'GET',
                        headers:header, body: fields ? new URLSearchParams(fields) : data ? JSON.stringify(data) : undefined });
                    for (const entry of response.headers.getSetCookie()) {
                        const [name,...value] = entry.split(';')[0].split('=');
                        cookies.set(name, value.join('='));
                    }
                    return response;
                }
            };
        }
        async function token(client, path) {
            const page = await client.request(path);
            assert.equal(page.status, 200, path);
            const match = /name="favorites-csrf-token" content="([a-f0-9]{64})"/.exec(await page.text());
            assert.ok(match, path + ' CSRF token');
            return match[1];
        }
        async function signed(fixture, lang = 'ru') {
            const client = browser();
            assert.equal((await client.request('/referral-fixture/' + fixture.key + '?lang=' + lang)).status, 204);
            return client;
        }
        async function signup(client, name, referralCode) {
            const csrf = await token(client,'/register');
            const response = await client.request('/register', { csrf, fields: {
                name, email: email(name), password: 'fixture-password-' + testKey,
                ...(referralCode === undefined ? {} : { referral_code: referralCode })
            }});
            assert.equal(response.status, 303, name + ' registration');
            assert.equal(response.headers.get('location'), '/login');
            const [[user]] = await db.execute('SELECT id FROM users WHERE email=?',[email(name)]);
            assert.ok(user);
            if (!users.includes(user.id)) users.push(user.id);
            return user.id;
        }
        const invite = async id => (await db.execute('SELECT * FROM referral_invitations WHERE invitee_id=?',[id]))[0][0];
        const acquisition = async id => (await db.execute('SELECT * FROM registration_attributions WHERE user_id=?',[id]))[0][0];
        const admin = await signed(administrator);
        const one = await signed(firstOwner), two = await signed(secondOwner);
        const csrfAdmin = await token(admin, '/admin/referrals');
        const csrfOwner = await token(one, '/referrals');
        assert.equal((await browser().request('/admin/referrals')).status, 302);
        assert.equal((await one.request('/admin/referrals')).status, 403);
        assert.equal((await one.request('/admin/referrals/export.csv')).status, 403);
        assert.equal((await one.request('/referrals/code', { fields:{} })).status, 403);
        assert.equal((await one.request('/referrals/code', { csrf:csrfOwner, fields:{} })).status, 409);

        async function configure(options, expected = 303) {
            const [[current]] = await db.query('SELECT revision FROM referral_settings WHERE id=1');
            const reply = await admin.request('/admin/referrals/settings', {
                csrf:csrfAdmin, fields: { revision:current.revision, request_key:randomUUID(), attribution_days:30,
                    referral_days:30, minimum_age_days:1, invitation_limit:0, ...options }
            });
            assert.equal(reply.status, expected, 'configure: ' + (reply.status === expected ? '' : await reply.text()));
        }
        assert.equal((await admin.request('/admin/referrals/settings', { fields:{ enabled:'1' } })).status, 403);
        await configure({ enabled:'1', minimum_age_days:0 }, 400);
        await configure({ enabled:'1' });
        assert.equal((await one.request('/referrals/code', { csrf:csrfOwner, fields:{} })).status, 303);
        const csrfTwo = await token(two, '/referrals');
        assert.equal((await two.request('/referrals/code', { csrf:csrfTwo, fields:{} })).status, 303);
        const codeA = await referrals.profileCode(firstOwner.id), codeB = await referrals.profileCode(secondOwner.id);
        assert.notEqual(codeA.code, codeB.code);
        assert.equal((await one.request('/referrals/code', { csrf:csrfOwner, fields:{} })).status, 303);
        assert.equal((await referrals.profileCode(firstOwner.id)).code, codeA.code);

        const searcher = browser(true);
        assert.equal((await searcher.request('/', { headers:{ Referer:'https://www.google.de/search?q=untracked' } })).status, 200);
        const campaign = 'Winter-' + testKey.slice(0,8);
        const params = new URLSearchParams({ utm_source:'Bing',utm_medium:'cpc',utm_campaign:campaign,
            utm_content:'banner 1',utm_term:'winter boots',private_query:'DO_NOT_STORE' });
        assert.equal((await searcher.request('/search?' + params, { headers:{ Referer:origin + '/' } })).status, 200);
        assert.equal((await searcher.request('/search', { headers:{ Referer:origin + '/' } })).status, 200);
        for (let attempt=0; attempt<30; attempt++) {
            const [[tracked]] = await db.execute('SELECT COUNT(*) AS n FROM site_visits WHERE visitor_hash=?',[hash(searcher.analyticsId)]);
            if (tracked.n) break;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        const searchedId = await signup(searcher, 'Searcher');
        const attribution = await acquisition(searchedId);
        assert.equal(attribution.first_source, 'google');
        assert.equal(attribution.campaign, campaign);
        assert.ok(attribution.visit_id);
        const { decode } = require('../services/registrationSources');
        assert.deepEqual(decode(attribution.last_touch), { source:'campaign',tags:{
            utm_source:'Bing',utm_medium:'cpc',utm_campaign:campaign,utm_content:'banner 1',utm_term:'winter boots'
        }});
        assert.doesNotMatch(JSON.stringify(attribution), /untracked|DO_NOT_STORE/);

        const social = browser(true);
        const socialToken = await token(social, '/register');
        const payload = { path:'/', referer:'https://t.me' };
        assert.equal((await social.request('/api/registration-attribution',{data:payload})).status,403);
        assert.equal((await social.request('/api/registration-attribution',{csrf:socialToken,data:payload})).status,204);
        const socialId = await signup(social, 'Social');
        // First direct contact remains recorded; the consent callback adds the last named source.
        assert.equal(decode((await acquisition(socialId)).last_touch).source,'telegram');
        const withdrew = browser(true);
        const consentToken = await token(withdrew, '/register');
        const [[beforeWithdrawal]] = await db.execute('SELECT COUNT(*) AS n FROM registration_touches WHERE visitor_hash=?',
            [hash(withdrew.analyticsId)]);
        assert.equal(beforeWithdrawal.n, 1);
        assert.equal((await withdrew.request('/api/registration-attribution', { csrf:consentToken,data:{withdraw:true} })).status,204);
        const [[afterWithdrawal]] = await db.execute('SELECT COUNT(*) AS n FROM registration_touches WHERE visitor_hash=?',
            [hash(withdrew.analyticsId)]);
        assert.equal(afterWithdrawal.n, 0);

        const optedOut = browser();
        const landing = await optedOut.request('/?ref=' + codeA.code);
        assert.equal(landing.status,200);
        assert.ok((await landing.text()).includes('/register?ref=' + codeA.code));
        const [[zeroClicks]] = await db.execute('SELECT COUNT(*) AS n FROM referral_clicks WHERE code_id=?',[codeA.id]);
        assert.equal(zeroClicks.n,0);
        const manualId = await signup(optedOut, 'ManualInvite', codeA.code);
        assert.equal((await invite(manualId)).inviter_id, firstOwner.id);
        assert.equal((await acquisition(manualId)).visit_id, null);

        const arrived = browser(true);
        for (let n=0;n<3;n++) assert.equal((await arrived.request('/?ref=' + codeA.code)).status, 200);
        const [[uniqueClick]] = await db.execute('SELECT COUNT(*) AS n FROM referral_clicks WHERE code_id=?',[codeA.id]);
        assert.equal(uniqueClick.n,1);
        const referredId = await signup(arrived, 'Referred');
        assert.equal((await invite(referredId)).inviter_id, firstOwner.id);
        assert.ok((await invite(referredId)).click_id);
        assert.equal(await signup(browser(), 'Referred', codeB.code), referredId);
        assert.equal((await invite(referredId)).inviter_id, firstOwner.id);
        assert.equal(await signup(browser(), 'MartaSeller', codeA.code), firstOwner.id);
        assert.equal(await invite(firstOwner.id), undefined);

        const stale = browser(true);
        await stale.request('/?ref=' + codeA.code, { headers:{ Referer:'https://facebook.com/' } });
        await db.execute(`UPDATE registration_touches SET first_at=UTC_TIMESTAMP(3)-INTERVAL 31 DAY,
            last_at=UTC_TIMESTAMP(3)-INTERVAL 31 DAY,referral_at=UTC_TIMESTAMP(3)-INTERVAL 31 DAY WHERE visitor_hash=?`, [hash(stale.analyticsId)]);
        const staleId = await signup(stale, 'ExpiredAttribution');
        assert.equal(await invite(staleId), undefined);
        assert.notEqual((await acquisition(staleId))?.first_source, 'referral');

        async function toggle(code, mode) {
            const result = await admin.request('/admin/referrals/codes/' + code.id, {
                csrf:csrfAdmin, fields:{ mode, request_key:randomUUID(), period:'7' }
            });
            assert.equal(result.status, 303);
        }
        await toggle(codeA, 'disable');
        assert.equal(await invite(await signup(browser(), 'DisabledCode', codeA.code)), undefined);
        assert.equal(await invite(await signup(browser(), 'UnknownCode', 'EM2222222222')), undefined);
        assert.equal((await invite(referredId)).inviter_id, firstOwner.id);
        await toggle(codeA, 'enable');

        await configure({ enabled:'1', invitation_limit:1 });
        const concurrent = await Promise.all(['ConcurrentOne','ConcurrentTwo'].map(name=>signup(browser(),name,codeB.code)));
        const relations = await Promise.all(concurrent.map(invite));
        assert.equal(relations.filter(Boolean).length, 1);
        await referrals.processBatch();
        assert.equal((await invite(referredId)).status, 'pending');
        await configure({ enabled:'1', minimum_age_days:0, require_phone:'1' });
        await referrals.processBatch();
        assert.equal((await invite(referredId)).status, 'pending');
        await db.execute("UPDATE users SET phone='+380990000014' WHERE id=?", [referredId]);
        await db.execute('UPDATE users SET phone_verified_at=UTC_TIMESTAMP(3) WHERE id=?', [referredId]);
        await db.execute('UPDATE referral_invitations SET review_after=UTC_TIMESTAMP(3) WHERE invitee_id=?', [referredId]);
        await referrals.processBatch();
        await referrals.processBatch();
        assert.equal((await invite(referredId)).status, 'confirmed');
        const [[notices]] = await db.execute(
            'SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND event_key IN (?,?)',
            [firstOwner.id, 'referral:registered:' + referredId, 'referral:confirmed:' + referredId]
        );
        assert.equal(notices.n, 2);
        const [[notice]] = await db.execute("SELECT id FROM notifications WHERE user_id=? AND event_key=?", [firstOwner.id, 'referral:confirmed:' + referredId]);
        assert.equal((await one.request('/notifications/' + notice.id + '/open')).headers.get('location'), '/referrals');

        await configure({ enabled:'1' });
        await arrived.request('/?ref=' + codeA.code);
        const repeatId = await signup(arrived, 'RepeatedBrowser', codeA.code);
        // The same completed click never yields multiple measured conversions.
        assert.equal((await invite(repeatId)).review_flag, 'repeat_browser');
        async function review(id, decision, expected) {
            const result = await admin.request('/admin/referrals/invitations/' + id, {
                csrf:csrfAdmin, fields:{ decision, reason:'Fixture review', request_key:randomUUID(), period:'7' }
            });
            assert.equal(result.status, expected);
        }
        await review(repeatId, 'confirm', 409);
        await review(repeatId, 'reject', 303);
        assert.equal((await invite(repeatId)).status, 'rejected');
        await assert.rejects(db.execute('UPDATE referral_invitations SET inviter_id=? WHERE invitee_id=?',
            [secondOwner.id, referredId]), { code:'ER_SIGNAL_EXCEPTION' });

        await db.execute('UPDATE referral_codes SET burst_since=UTC_TIMESTAMP(3),burst_count=4 WHERE id=?', [codeB.id]);
        const burstId = await signup(browser(), 'RapidReferral', codeB.code);
        assert.equal((await invite(burstId)).review_flag, 'burst');
        await review(burstId, 'clear', 303);
        assert.equal((await invite(burstId)).review_flag, null);

        const [old] = await db.execute(
            'INSERT INTO referral_clicks (code_id,visitor_hash,clicked_at,clicked_day) VALUES (?,?,UTC_TIMESTAMP(3)-INTERVAL 100 DAY,UTC_DATE()-INTERVAL 100 DAY)',
            [codeA.id, randomBytes(32)]
        );
        await db.execute('INSERT INTO referral_click_totals (code_id,day,clicks) VALUES (?,UTC_DATE()-INTERVAL 100 DAY,1)', [codeA.id]);
        await referrals.purge();
        const [[pruned]] = await db.execute('SELECT COUNT(*) AS n FROM referral_clicks WHERE id=?',[old.insertId]);
        const [[kept]] = await db.execute('SELECT clicks FROM referral_click_totals WHERE code_id=? AND day=UTC_DATE()-INTERVAL 100 DAY',[codeA.id]);
        assert.equal(pruned.n, 0);
        assert.equal(kept.clicks, 1);

        const time = (await db.query("SELECT DATE_FORMAT(UTC_DATE(),'%Y-%m-%d') AS d"))[0][0].d;
        const userPage = await admin.request('/admin/users?source=google&campaign=' + campaign + '&registered=' + time);
        assert.equal(userPage.status, 200);
        assert.match(await userPage.text(), /Searcher/);
        const attributed = await admin.request('/admin/users/' + searchedId);
        assert.match(await attributed.text(), /banner 1/);
        const personal = await one.request('/referrals',{headers:{Host:'alternate.example.invalid'}});
        const personalHtml = await personal.text();
        assert.match(personalHtml, /https:\/\/market\.example\.invalid\/\?ref=EM/);
        assert.match(personalHtml, /data:image\/gif;base64/);
        assert.doesNotMatch(personalHtml, /RepeatedBrowser|ManualInvite|signup\.example\.invalid|380990000014/);

        const period = require('../models/siteVisitReport.model').parsePeriod({period:'7'});
        const stats = await reports.programStats(period,{});
        assert.ok(stats.clicks >= stats.converted && stats.converted >= 1);
        const totals = await reports.registrations(period);
        assert.ok(totals.sources.some(row=>row.source==='google'));
        assert.ok(totals.conversion?.converted >= 1);
        for (const path of ['/admin','/admin/referrals','/admin/referrals?tab=invitations','/admin/referrals?tab=codes&sort=confirmed',
            '/admin/referrals?tab=settings', '/admin/referrals?tab=log', '/admin/users?ref=' + codeA.code]) {
            assert.equal((await admin.request(path)).status, 200, path);
        }
        const csv = await admin.request('/admin/registrations/export.csv?source=google&campaign=' + campaign);
        assert.match(csv.headers.get('content-type'), /text\/csv/);
        const csvBody = await csv.text();
        assert.match(csvBody, /Google/);
        assert.doesNotMatch(csvBody, /ManualInvite|Searcher|@signup|visitor_hash/);
        const xlsx = await admin.request('/admin/referrals/export.xlsx?code=' + codeA.code);
        assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0,2).toString(), 'PK');
        for (const lang of keys) {
            const localized = await signed(administrator, lang);
            const html = await (await localized.request('/admin/referrals')).text();
            assert.ok(html.includes(translate(lang,'referralProgramTitle')), lang);
            assert.doesNotMatch(html, />referral(?:ProgramTitle|Clicks|Registrations)</);
        }

        const [[revision]] = await db.query('SELECT revision FROM referral_settings WHERE id=1');
        assert.equal((await admin.request('/admin/referrals/text', { csrf:csrfAdmin, fields:{
            locale:'ru', description:'<b>Fixture description</b>', rules:'Fixture rules',
            revision:revision.revision, request_key:randomUUID()
        }})).status,303);
        const escaped = await (await one.request('/referrals')).text();
        assert.match(escaped, /&lt;b&gt;Fixture description&lt;\/b&gt;/);
        assert.doesNotMatch(escaped, /<b>Fixture description<\/b>/);
        if (previousRules) await db.execute('UPDATE referral_program_texts SET description=?,rules=? WHERE locale=?',
            [previousRules.description,previousRules.rules,'ru']);
        else await db.execute('DELETE FROM referral_program_texts WHERE locale=? AND rules=?',['ru','Fixture rules']);
        if (process.env.REFERRAL_SCREENSHOTS === '1') await require('./referral-browser')(origin, administrator, firstOwner);

        await configure({});
        assert.equal(await invite(await signup(browser(), 'PausedCode', codeA.code)), undefined);
        assert.equal((await invite(referredId)).status, 'confirmed');
        console.log('Referrals: attribution, consent, signup, expiry, code controls, concurrency, review, notifications, localization, reports, exports and privacy passed.');
    } finally {
        if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
        for (const identity of identityHashes) {
            await db.execute('DELETE FROM site_visits WHERE visitor_hash=?', [identity]);
            await db.execute('DELETE FROM site_presence WHERE visitor_hash=?', [identity]);
            await db.execute('DELETE FROM site_visitors WHERE visitor_hash=?', [identity]);
            await db.execute('DELETE FROM registration_touches WHERE visitor_hash=?', [identity]);
        }
        if (users.length) {
            const ids = users.map(() => '?').join(',');
            await db.execute(`DELETE FROM referral_invitations WHERE invitee_id IN (${ids})`, users);
            await db.execute(`DELETE t FROM referral_click_totals t JOIN referral_codes c ON c.id=t.code_id WHERE c.owner_id IN (${ids})`, users);
            await db.execute(`DELETE t FROM referral_clicks t JOIN referral_codes c ON c.id=t.code_id WHERE c.owner_id IN (${ids})`, users);
            await db.execute(`DELETE FROM referral_codes WHERE owner_id IN (${ids})`, users);
            await db.execute(`DELETE FROM admin_logs WHERE admin_id IN (${ids}) AND action LIKE 'referral!_%' ESCAPE '!'`, users);
            await db.execute(`DELETE FROM users WHERE id IN (${ids})`, users);
        }
        if (original) await db.execute(`UPDATE referral_settings SET enabled=?,attribution_days=?,referral_days=?,
            minimum_age_days=?,require_phone=?,require_listing=?,require_deal=?,invitation_limit=?,revision=? WHERE id=1`,
            [original.enabled,original.attribution_days,original.referral_days,original.minimum_age_days,
                original.require_phone,original.require_listing,original.require_deal,original.invitation_limit,original.revision]);
        if (previousRules) await db.execute('UPDATE referral_program_texts SET description=?,rules=? WHERE locale=?',
            [previousRules.description,previousRules.rules,'ru']);
        else await db.execute('DELETE FROM referral_program_texts WHERE locale=? AND rules=?',['ru','Fixture rules']);
        if (previousLocales) await db.execute('UPDATE market_locale_settings SET public_languages=?,admin_languages=?,public_default=?,admin_default=? WHERE id=1',
            [previousLocales.public_languages,previousLocales.admin_languages,previousLocales.public_default,previousLocales.admin_default]);
        else await db.query('DELETE FROM market_locale_settings WHERE id=1');
        await db.end();
    }
}

run().catch(error => { console.error(error.stack || error.code); process.exitCode = 1; });

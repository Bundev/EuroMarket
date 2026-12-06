const assert = require('node:assert/strict');
const express = require('express');
const session = require('express-session');
const sharp = require('sharp');
const { randomUUID } = require('node:crypto');

const section = '/admin/system/site-settings';

async function main() {
    await require('./test-environment')();
    const db = require('../config/db');
    const [[target]] = await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name, 'euromarket_test');
    const branding = require('../services/siteBranding');
    const actors = [];
    let server;
    let startingRevision;
    let fixtureFiles = [];
    try {
        const migrate = require('./apply-migrations');
        await migrate(db, ['045_site_branding.sql']);
        await migrate(db, ['045_site_branding.sql']);
        startingRevision = (await branding.read()).revision;
        assert.equal(startingRevision, 1);
        assert.equal((await branding.read()).name, 'EuroMarket');
        for (const role of ['admin', 'user', 'admin']) {
            const [result] = await db.execute("INSERT INTO users(name,email,password_hash,role) VALUES ('Branding fixture',?,'fixture',?)",
                [randomUUID() + '@example.net', role]);
            actors.push(result.insertId);
        }
        const [admin, user, logoAdmin] = actors;
        const sessions = session({ secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false });
        const app = express();
        app.get('/branding-fixture/:id', sessions, (req, res) => {
            const id = Number(req.params.id);
            if (!actors.includes(id)) return res.sendStatus(404);
            req.session.user = { id };
            res.sendStatus(204);
        });
        app.use(require('../config/app')({ settings: { production: false, csp: 'enforce', publicOrigin: 'https://market.example.invalid' },
            sessionMiddleware: sessions }));
        server = await new Promise(resolve => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        const origin = 'http://127.0.0.1:' + server.address().port;
        const cookieFor = async id => (await fetch(origin + '/branding-fixture/' + id)).headers.get('set-cookie').split(';')[0];
        const adminCookie = await cookieFor(admin);
        const userCookie = await cookieFor(user);
        const request = (path, cookie = '', options = {}) => fetch(origin + path,
            { ...options, redirect: 'manual', headers: { Cookie: cookie, ...options.headers } });
        assert.equal((await request(section)).status, 302);
        assert.equal((await request(section, userCookie)).status, 403);

        async function getHtml(path, cookie) {
            const response = await request(path, cookie);
            assert.equal(response.status, 200, path);
            return response.text();
        }
        async function footerBrand() {
            const html = await getHtml('/', '');
            const match = html.match(/<a class="site-footer-name"[^>]*>([\s\S]*?)<\/a>/);
            assert.ok(match);
            return match[1];
        }

        const token = html => html.match(/name="favorites-csrf-token" content="([a-f0-9]{64})"/)?.[1];
        const adminToken = token(await getHtml(section, adminCookie));
        const userToken = token(await getHtml('/profile', userCookie));
        assert.ok(adminToken && userToken);
        const title = 'Atlas & Co';
        const short = 'Atlas';
        const slogans = { uk: 'Оголошення поруч із вами', pl: 'Ogłoszenia w Twojej okolicy', de: 'Anzeigen in Ihrer Nähe', ru: 'Объявления рядом с вами' };

        function form(revision, overrides = {}) {
            return Object.entries({ name: title, shortName: short, revision,
                ...Object.fromEntries(Object.entries(slogans).map(([locale, value]) => ['slogan_' + locale, value])), ...overrides })
                .reduce((data, [key, value]) => { data.append(key, value); return data; }, new FormData());
        }
        const save = (data, cookie = adminCookie, csrf = adminToken) => request(section, cookie, { method: 'POST',
            headers: { Accept: 'application/json', 'X-CSRF-Token': csrf }, body: data });
        const unsafe = form(startingRevision);
        unsafe.append('logo', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
            { type: 'image/png' }), 'unsafe.png');
        assert.equal((await save(unsafe)).status, 400);
        assert.equal((await save(form(startingRevision), adminCookie, '')).status, 403);
        assert.equal((await save(form(startingRevision), userCookie, userToken)).status, 403);
        assert.equal((await save(form(startingRevision, { name: '<script>alert(1)</script>' }))).status, 400);
        const badLinks = await save(form(startingRevision, {
            footer_facebook: 'https://facebook.com.example.invalid/profile', footer_instagram: 'http://instagram.com/profile',
            footer_telegram: 'javascript:alert(1)', footer_tiktok: 'data:text/html,test', footer_terms: '//example.invalid/privacy'
        }));
        assert.equal(badLinks.status, 400);
        assert.deepEqual(Object.keys((await badLinks.json()).fieldErrors).sort(),
            ['footer_facebook', 'footer_instagram', 'footer_telegram', 'footer_terms', 'footer_tiktok']);
        for (const path of ['/terms', '/not-a-route', '/privacy/../support', '/%2fexample.invalid']) {
            const response = await save(form(startingRevision, { footer_terms: path }));
            assert.equal(response.status, 400, path);
            assert.ok((await response.json()).fieldErrors.footer_terms);
        }
        assert.equal(branding.footerUrl('/support'), '/support');
        assert.equal((await branding.read()).revision, startingRevision);

        const draft = form(startingRevision, { footer_facebook: 'https://www.facebook.com/fixture', footer_terms: 'https://example.invalid/terms' });
        const sizes = { logo: [300, 80], mobileLogo: [120, 64], favicon: [64, 64], socialImage: [800, 420] };
        for (const [slot, [width, height]] of Object.entries(sizes)) {
            const hue = slot === 'socialImage' ? '#194d67' : '#115394';
            const parts = [
                '<rect width="100%" height="100%" rx="10" fill="' + hue + '"/>',
                '<circle cx="' + height * .5 + '" cy="' + height * .5 + '" r="' + height * .23 + '" fill="#a3e6ec"/>',
                width > height * 1.5 ? '<text x="' + height * .8 + '" y="' + height * .64 + '" font-size="' + height * .36 +
                    '" font-family="sans-serif" font-weight="bold" fill="#ffffff">Atlas</text>' : ''
            ];
            const pixels = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + width +
                '" height="' + height + '">' + parts.join('') + '</svg>')).png().toBuffer();
            draft.append(slot, new Blob([pixels], { type: 'image/png' }), 'fixture.png');
        }
        const result = await save(draft);
        assert.equal(result.status, 200, await result.text());
        const applied = await branding.read();
        assert.equal(applied.name, title);
        assert.equal(applied.social.facebook, 'https://www.facebook.com/fixture');
        assert.equal(applied.termsUrl, 'https://example.invalid/terms');
        fixtureFiles = Object.values(applied.images);
        assert.equal(fixtureFiles.length, 4);
        const uploadedBrand = await footerBrand();
        assert.ok(uploadedBrand.includes('src="' + branding.imageUrl(applied, 'logo') + '"'));
        assert.match(uploadedBrand, /alt="Atlas &amp; Co" data-footer-logo/);
        assert.match(uploadedBrand, /data-footer-brand-name hidden>Atlas &amp; Co<\/span>/);
        for (const [slot, asset] of Object.entries(branding.assets)) {
            const response = await request(branding.imageUrl(applied, slot));
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('content-type'), asset.mime);
            assert.match(response.headers.get('cache-control'), /immutable/);
            assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).format,
                asset.extension === 'jpg' ? 'jpeg' : asset.extension);
        }
        assert.equal((await request('/site-brand/missing.svg')).status, 404);
        for (const [locale, slogan] of Object.entries(slogans)) {
            const response = await request('/' + locale);
            if (response.status === 302 && locale === 'ru') continue; // Russian may be admin-only.
            assert.equal(response.status, 200, locale);
            const html = await response.text();
            assert.match(html, /<title>Atlas &amp; Co/);
            assert.match(html, /property="og:site_name" content="Atlas &amp; Co"/);
            assert.ok(html.includes(slogan));
            assert.match(html, /<footer class="site-footer">[\s\S]*facebook\.com\/fixture[\s\S]*example\.invalid\/terms/);
            assert.ok(html.includes(branding.imageUrl(applied, 'logo')));
            assert.ok(html.includes(branding.imageUrl(applied, 'mobileLogo')));
            assert.ok(html.includes(branding.imageUrl(applied, 'favicon')));
            assert.ok(html.includes(branding.imageUrl(applied, 'socialImage')));
            assert.match(html, /"name":"Atlas \\u0026 Co"/);
        }
        for (const path of ['/login','/register','/profile',section]) {
            assert.match(await getHtml(path, path === '/profile' || path === section ? adminCookie : ''), /<title>[^<]*Atlas &amp; Co/);
        }

        const invalidLogin = await request('/login', '', { method: 'POST', body: new URLSearchParams() });
        assert.equal(invalidLogin.status, 403);
        assert.match(await invalidLogin.text(), /<title>[^<]*Atlas &amp; Co/);

        const previousText = require('../services/i18n').translate('ru','supportReplyNotice');
        await db.execute("INSERT INTO notifications(user_id,event_key,type,text,link) VALUES (?,'support:reply:1:1','listing_status',?,'/support/1')",
            [user, previousText]);
        const notification = await request('/api/notifications', userCookie);
        assert.equal(notification.status, 200);
        assert.ok((await notification.json()).items.some(item => item.text.includes(title)));

        const urls = ['/admin/seo?tab=general','/admin/logs'];
        for (const url of urls) assert.match(await getHtml(url, adminCookie), /\/admin\/system\/site-settings/);

        const reset = await request(section + '/reset', adminCookie, { method: 'POST',
            body: new URLSearchParams({ revision: applied.revision, _csrf: adminToken }) });
        assert.equal(reset.status, 303);
        const resetConfig = await branding.read();
        assert.equal(resetConfig.name, 'EuroMarket');
        assert.deepEqual(resetConfig.images, {});
        const defaultBrand = await footerBrand();
        assert.doesNotMatch(defaultBrand, /data-footer-logo/);
        assert.match(defaultBrand, /data-footer-brand-name>EuroMarket<\/span>/);
        assert.equal((await save(form(applied.revision))).status, 409);
        const restore = await request(section + '/history/' + applied.revision, adminCookie, { method: 'POST',
            body: new URLSearchParams({ revision: resetConfig.revision, _csrf: adminToken }) });
        assert.equal(restore.status, 303);
        const restored = await branding.read();
        assert.equal(restored.name, title);
        assert.deepEqual(restored.images, applied.images);
        assert.deepEqual(restored.social, applied.social);
        const remove = await save(form(restored.revision, { remove_favicon: '1', footer_terms: '/privacy#optional-traffic',
            footer_facebook: '', footer_instagram: ' ', footer_telegram: '', footer_tiktok: '', footer_youtube: '' }));
        assert.equal(remove.status, 200);
        const cleared = await branding.read();
        assert.equal(branding.imageUrl(cleared, 'favicon'), null);
        assert.ok(Object.values(cleared.social).every(url => url === null));
        assert.equal(cleared.termsUrl, '/privacy#optional-traffic');
        const footer = (await getHtml('/', '')).match(/<footer class="site-footer">[\s\S]*?<\/footer>/)[0];
        assert.doesNotMatch(footer, /site-footer-social/);
        assert.match(footer, /href="\/privacy#optional-traffic" rel="noopener noreferrer"/);
        const retiredFavicon = await request(branding.imageUrl(applied, 'favicon'));
        assert.equal(retiredFavicon.status, 200); // The revision can still be restored.
        const logoAdminCookie = await cookieFor(logoAdmin);
        const logoAdminToken = token(await getHtml(section, logoAdminCookie));
        assert.ok(logoAdminToken);
        const replacement = form(cleared.revision);
        const replacementPixels = await sharp({
            create: { width: 160, height: 64, channels: 3, background: '#194d67' }
        }).png().toBuffer();
        replacement.append('logo', new Blob([replacementPixels], { type: 'image/png' }), 'replacement.png');
        assert.equal((await save(replacement, logoAdminCookie, logoAdminToken)).status, 200);
        const replaced = await branding.read();
        fixtureFiles.push(replaced.images.logo);
        const replacementUrl = branding.imageUrl(replaced, 'logo');
        assert.notEqual(replacementUrl, branding.imageUrl(applied, 'logo'));
        const replacementBrand = await footerBrand();
        assert.ok(replacementBrand.includes('src="' + replacementUrl + '"'));
        assert.match(replacementBrand, /data-footer-brand-name hidden>Atlas &amp; Co<\/span>/);

        assert.equal((await save(form(replaced.revision, { remove_logo: '1' }), logoAdminCookie, logoAdminToken)).status, 200);
        const textBrand = await footerBrand();
        assert.doesNotMatch(textBrand, /data-footer-logo/);
        assert.match(textBrand, /data-footer-brand-name>Atlas &amp; Co<\/span>/);

        const [[{ total }]] = await db.query("SELECT COUNT(*) AS total FROM admin_logs WHERE action LIKE 'site_branding_%'");
        assert.equal(Number(total), 6);
        console.log('Brand settings: idempotent migration, roles, CSRF, raster decoding, locale, SEO, notifications, stale edits, audit, restore and footer logo lifecycle passed.');
    } finally {
        if (server) await new Promise(resolve => server.close(resolve));
        if (actors.length) {
            await db.query('DELETE FROM site_branding_revisions WHERE actor_id IN (?)', [actors]);
            if (fixtureFiles.length) await db.query('DELETE FROM site_branding_assets WHERE file_name IN (?)', [fixtureFiles]);
            await db.query("DELETE FROM admin_logs WHERE admin_id IN (?) AND action LIKE 'site_branding_%'", [actors]);
            await db.query('DELETE FROM users WHERE id IN (?)', [actors]);
        }
        await db.end();
    }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });

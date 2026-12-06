const router = require('express').Router();
const db = require('../config/db');
const { getAllCategories } = require('../models/category.model');
const seo = require('../services/seo');
const i18n = require('../services/i18n');
const market = require('../services/marketSettings');
const seoSettings = require('../services/seoSettings');

const chunkSize = 10000;
const publicListings = `FROM listings l JOIN users u ON u.id=l.user_id AND u.status='active' JOIN countries co ON co.id=l.country_id AND co.is_active=1
    WHERE l.status='active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked=0`;
const xml = value => String(value).replace(/[<>&"']/g, char => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;'
})[char]);

function sendXml(res, root, entries) {
    res.removeHeader('X-Robots-Tag');
    res.set('Cache-Control', 'no-cache');
    return res.type('application/xml').send(
        '<?xml version="1.0" encoding="UTF-8"?>\n<' + root +
        ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' + entries.join('\n') + '\n</' + root + '>'
    );
}

function entry(res, path, updatedAt, languages = []) {
    const date = updatedAt && new Date(updatedAt);
    const lastmod = date && Number.isFinite(date.getTime()) ? '<lastmod>' + date.toISOString() + '</lastmod>' : '';
    const { public:enabled,publicDefault } = res.locals.marketLocale;
    const config = res.locals.seoConfig;
    const target = language => language === 'ru' ? path : i18n.prefix(language,path);
    if (!config?.enabled) {
        const alternate = languages.length ? [...new Set(['ru',...languages])].filter(language=>enabled.includes(language)).concat('x-default').map(language =>
            '<xhtml:link rel="alternate" hreflang="' + xml(language) + '" href="' +
            xml(seo.absolute(res,target(language==='x-default'?(languages.includes(publicDefault)?publicDefault:'ru'):language))) + '"/>').join('') : '';
        const canonical = languages.includes(publicDefault) || path==='/' ? target(publicDefault) : path;
        return '<url><loc>' + xml(seo.absolute(res, canonical)) + '</loc>' + lastmod + alternate + '</url>';
    }
    if (enabled.every(language => seoSettings.page(config, language, path)?.index_mode === 'noindex')) return null;
    const available = [...new Set([...(enabled.includes('ru') ? ['ru'] : []),...languages])].filter(language=>enabled.includes(language) && seoSettings.page(config,language,path)?.index_mode!=='noindex');
    const alternate = available.length > 1 ? available.concat('x-default').map(language =>
        '<xhtml:link rel="alternate" hreflang="' + xml(language) + '" href="' +
        xml(seo.absolute(res,target(language==='x-default'?(available.includes(publicDefault)?publicDefault:available[0]):language))) + '"/>').join('') : '';
    if (!available.length) return null;
    const canonical = target(available.includes(publicDefault)?publicDefault:available[0]);
    return '<url><loc>' + xml(seo.absolute(res, canonical)) + '</loc>' + lastmod + alternate + '</url>';
}

async function catalogEntries(res) {
    const categories = await getAllCategories();
    const [rows] = await db.query('SELECT t.category_id,t.locale FROM category_translations t JOIN categories c ON c.id=t.category_id AND c.is_active=1');
    const byId = new Map();
    for (const row of rows.filter(item => i18n.valid(item.locale))) {
        if (!byId.has(row.category_id)) byId.set(row.category_id,[]);
        byId.get(row.category_id).push(row.locale);
    }
    return [entry(res, '/', null, i18n.keys), ...require('../services/siteInfoPages').pages.map(page=>entry(res,page.path,null,i18n.keys)), ...categories.map(category =>
        entry(res, seo.categoryPath(category.slug), null, byId.get(category.id)||[]))].filter(Boolean);
}

async function listingEntries(res,listings) {
    if (!listings.length) return [];
    const [rows] = await db.query(
        `SELECT t.listing_id,t.locale FROM listing_translations t JOIN listings l ON l.id=t.listing_id
         WHERE t.listing_id IN (?) AND t.status='ready' AND l.status='active' AND l.moderation_locked=0
           AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))
           AND BINARY t.source_hash=BINARY SHA2(CONCAT(OCTET_LENGTH(l.title),':',l.title,l.description),256)`,
        [listings.map(item => item.id)]);
    const byId = new Map();
    for (const row of rows.filter(item => i18n.valid(item.locale))) {
        if (!byId.has(row.listing_id)) byId.set(row.listing_id,[]);
        byId.get(row.listing_id).push(row.locale);
    }
    return listings.map(listing => entry(res,seo.listingPath(listing),listing.updated_at,byId.get(listing.id)||[])).filter(Boolean);
}

router.get('/sitemap.xml', async (req, res) => {
    res.locals.marketLocale = await market.read();
    res.locals.seoConfig = await seoSettings.snapshot();
    const [listings] = await db.execute('SELECT l.id,l.title,l.updated_at ' + publicListings + ' ORDER BY l.id LIMIT ?', [chunkSize + 1]);
    const catalog = await catalogEntries(res);
    if (catalog.length + listings.length <= chunkSize) {
        return sendXml(res, 'urlset', [...catalog, ...await listingEntries(res, listings)]);
    }
    const [listingChunks] = await db.execute('SELECT DISTINCT l.id DIV ? AS bucket ' + publicListings + ' ORDER BY bucket', [chunkSize]);
    const catalogChunks = Math.ceil(catalog.length / chunkSize);
    const paths = Array.from({ length: catalogChunks }, (_, i) => '/sitemap-catalog-' + i + '.xml');
    paths.push(...listingChunks.map(({ bucket }) => '/sitemap-listings-' + bucket + '.xml'));
    if (paths.length > 50000) throw new Error('Sitemap index exceeds capacity');
    return sendXml(res, 'sitemapindex', paths.map(path => '<sitemap><loc>' + xml(seo.absolute(res, path)) + '</loc></sitemap>'));
});

router.get('/sitemap-:name.xml', async (req, res, next) => {
    const match = /^(catalog|listings)-(0|[1-9]\d{0,5})$/.exec(req.params.name);
    if (!match) return next();
    res.locals.marketLocale = await market.read();
    res.locals.seoConfig = await seoSettings.snapshot();
    const offset = Number(match[2]) * chunkSize;
    if (match[1] === 'catalog') {
        const catalog = await catalogEntries(res);
        return offset < catalog.length ? sendXml(res, 'urlset', catalog.slice(offset, offset + chunkSize)) : next();
    }
    const [listings] = await db.execute('SELECT l.id,l.title,l.updated_at ' + publicListings +
        ' AND l.id>=? AND l.id<? ORDER BY l.id', [offset, offset + chunkSize]);
    return listings.length ? sendXml(res, 'urlset', await listingEntries(res, listings)) : next();
});

router.get('/robots.txt', async (req, res) => {
    res.removeHeader('X-Robots-Tag');
    const privatePaths = ['/profile', '/referrals', '/advertising/click', '/advertising/impression', '/my-listings', '/my-purchases', '/deals', '/disputes', '/admin', '/messages', '/notifications',
        '/following', '/saved-searches', '/recently-viewed', '/recommendations', '/compare', '/seller-stats', '/offers', '/favorites', '/api/', '/login', '/register', '/logout',
        '/listings/create', '/listings/*/edit'];
    const extra = (await seoSettings.snapshot()).robots;
    res.type('text/plain').send(['User-agent: *', ...new Set([...privatePaths,...extra].map(path => 'Disallow: ' + path)),
        '', 'Sitemap: ' + seo.absolute(res, '/sitemap.xml'), ''].join('\n'));
});

module.exports = router;

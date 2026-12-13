const db = require('../config/db');
const i18n = require('./i18n');
const { plain } = require('./seo');

let cached;
let expiry = 0;
const fail = (key, status = 400) => { throw Object.assign(new Error(key), { status }); };
const empty = () => ({ enabled: false, globals: new Map(), pages: new Map(), templates: new Map(),
    redirects: new Map(), robots: [],categories:new Map(),categoryIds:new Map() });
const key = (locale, path) => locale + ':' + path;
const pathOnly = value => String(value || '').split('?')[0];
const privatePath = value => /^\/(?:admin|api|profile|referrals|my-[^/]*|messages|notifications|deals|disputes|offers|following|favorites|compare|seller-stats|saved-searches|recently-viewed|recommendations|support|account-restriction|listings|login|register|logout|uploads)(?:\/|$)/i.test(value);

function safePath(value, { allowQuery = false } = {}) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.length > 240 ||
        /[\\#\x00-\x1f<>]/.test(value) || /%(?:2f|5c|2e|00)/i.test(value) ||
        (!allowQuery && value.includes('?')) || privatePath(pathOnly(value))) fail('seoPathInvalid');
    try { if (decodeURIComponent(value).split('/').includes('..')) fail('seoPathInvalid'); }
    catch { fail('seoPathInvalid'); }
    return value;
}

function text(value, max, { multiline = false } = {}) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || [...value].length > max || /[<>\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value) ||
        (!multiline && /[\r\n]/.test(value))) fail('seoTextInvalid');
    return value.trim() || null;
}
function image(value) {
    if (!value) return null;
    if (typeof value !== 'string' || value.length > 255 ||
        !/^\/(?:images|uploads\/listings)\/[a-zA-Z0-9_./-]+\.(?:png|jpe?g|webp)$/i.test(value) || value.includes('..')) fail('seoImageInvalid');
    return value;
}
const variables = new Set(['title','category','country','city','price','currency','site_name']);
function template(value, max) {
    const result = text(value, max);
    if (result && /[{}]/.test(result.replace(/\{([a-z_]+)\}/g, (_, name) => variables.has(name) ? '' : '}'))) fail('seoTemplateInvalid');
    return result;
}
function expand(value, values) {
    return value?.replace(/\{([a-z_]+)\}/g, (_, name) => name === 'site_name' ? String(values.site_name ?? '') : variables.has(name) ? plain(values[name] ?? '', 200) : '') || null;
}

async function snapshot({ fresh = false } = {}) {
    if (!fresh && cached && Date.now() < expiry) return cached;
    const [[check]] = await db.query(`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
        AND TABLE_NAME IN ('seo_global_settings','seo_page_settings','seo_listing_templates','seo_redirects','seo_change_history','seo_audit_runs','seo_robots_rules','seo_sitemap_state')`);
    if (Number(check.n) !== 8) {
        expiry = Date.now() + 15000;
        return cached = empty();
    }
    const [globals, pages, templates, redirects, robots, categories] = await Promise.all([
        db.query('SELECT * FROM seo_global_settings'),db.query('SELECT * FROM seo_page_settings'),
        db.query('SELECT * FROM seo_listing_templates'),db.query('SELECT * FROM seo_redirects WHERE is_active=1'),
        db.query('SELECT path FROM seo_robots_rules WHERE is_active=1'),db.query('SELECT id,parent_id,slug FROM categories')
    ]);
    cached = { enabled: true,
        globals: new Map(globals[0].map(row => [row.locale,row])),
        pages: new Map(pages[0].map(row => [key(row.locale,row.target_path),row])),
        templates: new Map(templates[0].map(row => [row.locale,row])),
        redirects: new Map(redirects[0].map(row => [row.source_path,row])),robots:robots[0].map(row=>row.path),
        categories:new Map(categories[0].map(row=>[row.slug,row])),categoryIds:new Map(categories[0].map(row=>[row.id,row])) };
    expiry = Date.now() + 15000;
    return cached;
}
function invalidate() { cached = null; expiry = 0; }
function page(config, locale, path) {
    const direct=config?.pages.get(key(locale,pathOnly(path)));
    const slug=/^\/category\/([a-zA-Z0-9_-]+)$/.exec(pathOnly(path))?.[1];
    let category=slug && config?.categories.get(slug);
    let inherited=null;
    for (let depth=0;category?.parent_id && depth<12;depth++) {
        category=config.categoryIds.get(category.parent_id);
        if (category) {
            const candidate=config.pages.get(key(locale,'/category/'+category.slug));
            if (candidate) { inherited=candidate; break; }
        }
    }
    if (!inherited) return direct || null;
    // Category copy can be inherited without duplicating the parent's title and H1.
    return { ...direct,seo_text:direct?.seo_text || inherited.seo_text,
        index_mode:direct?.index_mode && direct.index_mode!=='inherit' ? direct.index_mode :
            inherited.index_mode==='noindex' ? 'noindex' : 'inherit' };
}
function redirect(config, path) { return config?.redirects.get(pathOnly(path)) || null; }
function validateGlobal(body) {
    const locale = String(body.locale || '');
    if (!i18n.valid(locale)) fail('seoLocaleInvalid');
    const verification = value => {
        const token = text(value,160);
        if (token && !/^[a-zA-Z0-9_-]+$/.test(token)) fail('seoVerificationInvalid');
        return token;
    };
    return { locale,site_name:text(body.site_name,120) || i18n.defaultSiteName,meta_title:text(body.meta_title,300),
        meta_description:text(body.meta_description,1000),social_name:text(body.social_name,120),og_image:image(body.og_image),
        title_template:template(body.title_template,300),title_separator:text(body.title_separator,8) || ' — ',
        google_verification:verification(body.google_verification),bing_verification:verification(body.bing_verification) };
}
function validatePage(body) {
    const locale=String(body.locale || '');
    if (!i18n.valid(locale)) fail('seoLocaleInvalid');
    const target_path=safePath(body.target_path);
    if (!['/','/search'].includes(target_path) && !require('./regionalSeo').parse(target_path) && !require('./siteInfoPages').isSiteInfoPage(target_path) && !/^\/(?:category\/[a-zA-Z0-9_-]+|listing\/\d+\/[a-zA-Z0-9_%.-]+|users\/\d+)$/.test(target_path)) fail('seoPathInvalid');
    const index_mode=body.index_mode || 'inherit';
    if (!['inherit','index','noindex'].includes(index_mode)) fail('seoPathInvalid');
    return { target_path,locale,meta_title:text(body.meta_title,300),meta_description:text(body.meta_description,1000),
        h1:text(body.h1,240),og_title:text(body.og_title,300),og_description:text(body.og_description,1000),
        og_image:image(body.og_image),index_mode,seo_text:text(body.seo_text,10000,{multiline:true}) };
}
function validateTemplate(body) {
    const locale=String(body.locale || '');
    if (!i18n.valid(locale)) fail('seoLocaleInvalid');
    return { locale,meta_title:template(body.meta_title,300),meta_description:template(body.meta_description,1000) };
}
function validateRedirect(body) {
    const source_path=safePath(body.source_path),target_path=safePath(body.target_path,{allowQuery:true});
    const code=Number(body.code);
    if (![301,302].includes(code) || source_path===pathOnly(target_path) || !['0','1'].includes(String(body.is_active))) fail('seoRedirectInvalid');
    return { source_path,target_path,code,is_active:Number(body.is_active) };
}
async function checkRedirect(candidate, connection = db) {
    const [rows]=await connection.query('SELECT source_path,target_path FROM seo_redirects WHERE is_active=1');
    const map=new Map(rows.map(row=>[row.source_path,row.target_path]));
    if (candidate.is_active) map.set(candidate.source_path,candidate.target_path);
    else map.delete(candidate.source_path);
    for (const source of map.keys()) {
        let at=source;
        const seen=new Set();
        for (let i=0;i<32&&map.has(at);i++) {
            if (seen.has(at)) fail('seoRedirectCycle');
            seen.add(at);at=pathOnly(map.get(at));
        }
        if (map.has(at)) fail('seoRedirectCycle');
    }
}
module.exports={ snapshot,invalidate,page,redirect,validateGlobal,validatePage,validateTemplate,validateRedirect,
    checkRedirect,expand,plain,safePath,pathOnly,privatePath,fail };

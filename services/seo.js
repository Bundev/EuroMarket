const { URL } = require('node:url');
const {isIP}=require('node:net');
const i18n = require('./i18n');

// Language and market are independent.
const russian = Object.freeze({ language: 'ru', socialLocale: 'ru_RU' });

function publicOrigin(value, production, port = 3000) {
    if (!value && !production) return 'http://localhost:' + port;
    const url = new URL(value || '');
    if ((production ? url.protocol !== 'https:' : !['http:', 'https:'].includes(url.protocol)) ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
        (production && (url.hostname==='localhost'||isIP(url.hostname.replace(/^\[|\]$/g,''))))) {
        throw new Error('Invalid public origin');
    }
    return url.origin;
}

function plain(value, max = 160) {
    return Array.from(String(value ?? '').normalize('NFKC').replace(/<[^>]*>/g, ' ')
        .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, ' ')
        .replace(/\+?\d[\d ().-]{6,}\d/g, ' ')
        .replace(/[\s\p{Cc}]+/gu, ' ').trim()).slice(0, max).join('').trim();
}

function listingPath(listing) {
    const slug = plain(listing.title, 90).normalize('NFKC').toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    return '/listing/' + listing.id + '/' + encodeURIComponent(slug || 'item');
}

const categoryPath = slug => '/category/' + encodeURIComponent(slug);
const pagedPath = (path, page) => path + (page > 1 ? '?page=' + page : '');
const sellerProfilePath = id => '/users/' + id;
const sellerPath = id => sellerProfilePath(id) + '/reviews';
const noIndex = 'noindex, nofollow';

function absolute(res, path) {
    return (res.locals.publicOrigin || 'http://localhost:3000') + path;
}

function localImage(path) {
    return typeof path === 'string' && /^\/uploads\/listings\/[a-zA-Z0-9_-]+\.(?:jpe?g|png|webp)$/i.test(path) ? path : null;
}

function jsonForHtml(data) {
    return JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

const localePath = (language,path) => language && language !== 'ru' ? i18n.prefix(language,path) : path;

function indexLanguages(config,enabled,path,languages,exact=false) {
    const {page}=require('./seoSettings');
    return [...new Set(exact?languages:['ru',...languages])].filter(language=>enabled.includes(language) &&
        page(config,language,path)?.index_mode!=='noindex');
}

function apply(res, { path, title, description, image, structured, indexable = true, languages = [], exactLanguages = false, templateValues }) {
    const settings = require('./seoSettings');
    const config = res.locals.seoConfig;
    const available = res.locals.publicLanguages || i18n.keys;
    const preferred = res.locals.publicDefault || 'ru';
    const active = config?.enabled ? (res.locals.contentLocale?.language || preferred) :
        (res.locals.explicitLocale || (languages.includes(preferred) ? preferred : 'ru'));
    const global = config?.globals.get(active);
    const override = settings.page(config, active, path);
    const brand = res.locals.siteBranding;
    const siteName = brand?.configured ? brand.name : global?.site_name || i18n.defaultSiteName;
    const branded = value => typeof value === 'string' ? value.replace(/\{site_name\}|\bEuroMarket\b/g, () => siteName) : value;
    const values = { ...templateValues, title, site_name: siteName };
    const regional = path.startsWith('/market/');
    const listingTemplate = !regional && templateValues && config?.templates.get(active);
    const expand = value => settings.expand(value.replace(/\bEuroMarket\b/g, '{site_name}'), values);
    const homeTitle = path === '/' && global?.meta_title;
    const pageValue=value=>regional && value ? expand(value) : branded(value);
    title = pageValue(override?.meta_title) || (listingTemplate?.meta_title && expand(listingTemplate.meta_title)) ||
        branded(homeTitle) || (global?.title_template && expand(global.title_template)) || title;
    if (!override?.meta_title && !listingTemplate?.meta_title && !global?.title_template && !homeTitle &&
        !brand?.configured && global?.site_name && typeof title === 'string' && title.endsWith(i18n.defaultSiteName)) {
        const suffix = title.slice(0, -i18n.defaultSiteName.length);
        if (/\s(?:\u2014|\|)\s$/.test(suffix)) title = suffix.slice(0, -3) + (global.title_separator || ' \u2014 ') + siteName;
    }
    description = pageValue(override?.meta_description) || (listingTemplate?.meta_description && expand(listingTemplate.meta_description)) ||
        (path === '/' && branded(global?.meta_description)) || description;
    image = override?.og_image || image || (brand?.configured ? res.locals.brandImage?.('socialImage') : global?.og_image);
    if (override?.index_mode === 'noindex'||res.locals.seoNoindex) indexable = false;
    res.locals.seoH1 = pageValue(override?.h1) || null;
    res.locals.seoText = pageValue(override?.seo_text) || null;
    if (active && (exactLanguages || active !== 'ru') && !languages.includes(active)) indexable = false;
    if (config?.enabled && !available.includes(active)) indexable = false;
    const variant = localePath;
    const canonical = absolute(res, variant(active,path));
    if(indexable && structured?.['@graph']){
        for(const node of structured['@graph'])if(node['@type']==='Product'){
            node.url=canonical;
            if(node.offers)node.offers.url=canonical;
        }
    }
    const trail = res.locals.pageBreadcrumbs;
    if (path === '/' && indexable) {
        const organization = { '@type':'Organization',name:siteName,url:absolute(res,'/'),
            ...(res.locals.brandImage?.('logo') ? {logo:absolute(res,res.locals.brandImage('logo'))} : {}) };
        const website = { '@type':'WebSite',name:siteName,url:absolute(res,'/'),
            ...(brand?.configured ? {alternateName:brand.shortName} : {}) };
        structured = { '@context':'https://schema.org','@graph':[organization,website] };
    }
    if (indexable && trail?.length > 1) {
        const chain = breadcrumbs(res, trail.map((item,index) => ({ name:(res.locals.uiText || (value => value))(item.name),
            path:variant(active,index === trail.length-1 ? path : item.path) })));
        structured = structured ? { ...structured, '@graph': [...structured['@graph'], chain] }
            : { '@context': 'https://schema.org', ...chain };
    }
    const realLanguages = regional ? languages : indexLanguages(config,available,path,languages,exactLanguages);
    const defaultAlternate = realLanguages.includes(preferred) ? preferred : realLanguages[0];
    const oldAlternates = languages.length ? [
        ...[...new Set(['ru',...languages])].filter(language=>available.includes(language))
            .map(language=>({language,href:absolute(res,variant(language,path))})),
        {language:'x-default',href:absolute(res,variant(languages.includes(preferred)?preferred:'ru',path))}
    ] : [];
    res.locals.seo = {
        title, description, canonical: indexable ? canonical : null,
        alternates: indexable && !config?.enabled && !exactLanguages ? oldAlternates : indexable && realLanguages.length > 1 ? [
            ...realLanguages.map(language => ({ language, href:absolute(res,variant(language,path)) })),
            { language:'x-default',href:absolute(res,variant(defaultAlternate,path)) }
        ] : [],
        image: image && absolute(res, image), json: !res.locals.seoNoindex && structured && jsonForHtml(structured),
        indexable, socialLocale: (res.locals.contentLocale || russian).socialLocale,
        ogTitle:pageValue(override?.og_title) || title,ogDescription:pageValue(override?.og_description) || description,
        socialName: brand?.configured ? siteName : global?.social_name || siteName,
        ogType:structured?.['@graph']?.some(item=>item['@type']==='Product')?'product':'website',
        googleVerification:global?.google_verification || null,bingVerification:global?.bing_verification || null
    };
    res.set('X-Robots-Tag', indexable ? 'index, follow' : 'noindex, follow');
}

function breadcrumbs(res, items) {
    return {
        '@type': 'BreadcrumbList',
        itemListElement: items.map(({ name, path }, index) => ({
            '@type': 'ListItem', position: index + 1, name: plain(name, 150) || res.locals.siteBranding?.name || i18n.defaultSiteName, item: absolute(res, path)
        }))
    };
}

function init(origin,seoNoindex=false) {
    return (req, res, next) => {
        res.locals.publicOrigin = origin;
        res.locals.seoNoindex=seoNoindex;
        res.locals.contentLocale = russian;
        res.set('X-Robots-Tag', noIndex);
        next();
    };
}

module.exports = { localePath, indexLanguages, publicOrigin, plain, listingPath, categoryPath, pagedPath, sellerProfilePath, sellerPath, absolute, localImage, apply, breadcrumbs, init };

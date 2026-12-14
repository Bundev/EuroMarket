const router = require('express').Router();
const db = require('../config/db');
const { getAllCategories } = require('../models/category.model');
const seo = require('../services/seo');
const i18n = require('../services/i18n');
const market = require('../services/marketSettings');
const seoSettings = require('../services/seoSettings');
const {busy} = require('../middleware/httpErrors');
let rendering = 0;
const waiting = [];
const indexCache=require('../services/publicCache').createCache('sitemap index paths',{limit:2,ttl:60000});
const {coalesce}=require('../services/publicCache');
const joinIndex=coalesce(2);
const joinRoot=coalesce(2);
let rootIndex=null;

function bounded(work) {
    if (rendering >= 2) {
        if (waiting.length >= 8) return Promise.resolve(false);
        return new Promise((resolve,reject)=>waiting.push(()=>bounded(work).then(resolve,reject)));
    }
    rendering++;
    return Promise.resolve().then(work).then(()=>true).finally(()=>{
        rendering--;
        waiting.shift()?.();
    });
}

const sitemap = handler => async (req,res,next) => {
    if(res.locals.seoNoindex)return res.sendStatus(404);
    if (!await bounded(()=>res.destroyed ? undefined : handler(req,res,next))) busy(req,res);
};

// Eight language variants must remain below 50,000 entries in every file.
const chunkSize = 500;
const publicListings = `FROM listings l JOIN users u ON u.id=l.user_id AND u.status='active' JOIN countries co ON co.id=l.country_id AND co.is_active=1
    WHERE l.status='active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked=0
    AND LEFT(l.title,7)<>'[DEMO] '`;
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

function entry(res, path, updatedAt, languages = [], exact = false) {
    const date = updatedAt && new Date(updatedAt);
    const lastmod = date && Number.isFinite(date.getTime()) ? '<lastmod>' + date.toISOString() + '</lastmod>' : '';
    const { public:enabled,publicDefault } = res.locals.marketLocale;
    const config = res.locals.seoConfig;
    const target = language => seo.localePath(language,path);
    if (!config?.enabled) {
        const alternate = languages.length ? [...new Set(['ru',...languages])].filter(language=>enabled.includes(language)).concat('x-default').map(language =>
            '<xhtml:link rel="alternate" hreflang="' + xml(language) + '" href="' +
            xml(seo.absolute(res,target(language==='x-default'?(languages.includes(publicDefault)?publicDefault:'ru'):language))) + '"/>').join('') : '';
        const canonical = languages.includes(publicDefault) || path==='/' ? target(publicDefault) : path;
        return '<url><loc>' + xml(seo.absolute(res, canonical)) + '</loc>' + lastmod + alternate + '</url>';
    }
    const available = seo.indexLanguages(config,enabled,path,languages,exact);
    const alternate = available.length > 1 ? available.concat('x-default').map(language =>
        '<xhtml:link rel="alternate" hreflang="' + xml(language) + '" href="' +
        xml(seo.absolute(res,target(language==='x-default'?(available.includes(publicDefault)?publicDefault:available[0]):language))) + '"/>').join('') : '';
    return available.map(language=>'<url><loc>' + xml(seo.absolute(res,target(language))) + '</loc>' + lastmod + alternate + '</url>');
}

async function catalogEntries(res,regionalPages) {
    const regional = regionalPages || await require('../services/regionalSeo').inventory(res.locals.seoConfig,res.locals.marketLocale);
    const categories = await getAllCategories();
    const [rows] = await db.query('SELECT t.category_id,t.locale FROM category_translations t JOIN categories c ON c.id=t.category_id AND c.is_active=1');
    const byId = new Map();
    for (const row of rows.filter(item => i18n.valid(item.locale))) {
        if (!byId.has(row.category_id)) byId.set(row.category_id,[]);
        byId.get(row.category_id).push(row.locale);
    }
    return [entry(res, '/', null, i18n.keys), ...require('../services/siteInfoPages').pages.map(page=>entry(res,page.path,null,i18n.keys)), ...categories.map(category =>
        entry(res, seo.categoryPath(category.slug), null, byId.get(category.id)||[])),
        ...regional.map(row=>entry(res,row.path,null,row.languages,true))].flat().filter(Boolean);
}

async function listingEntries(res,listings) {
    if (!listings.length) return [];
    const [rows] = await db.query(
        `SELECT t.listing_id,t.locale,t.source_locale FROM listing_translations t JOIN listings l ON l.id=t.listing_id
         WHERE t.listing_id IN (?) AND t.status='ready' AND t.title<>'' AND t.description<>'' AND l.status='active' AND l.moderation_locked=0
           AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))
           AND BINARY t.source_hash=BINARY SHA2(CONCAT(OCTET_LENGTH(l.title),':',l.title,l.description),256)`,
        [listings.map(item => item.id)]);
    const byId = new Map();
    for (const row of rows.filter(item => i18n.valid(item.locale))) {
        if (!byId.has(row.listing_id)) byId.set(row.listing_id,[]);
        byId.get(row.listing_id).push(row);
    }
    const exact=await require('../services/listingTranslationQueue').installed();
    const {variantLanguages}=require('../models/translations.model');
    return listings.flatMap(listing=>{
        const variants=variantLanguages(byId.get(listing.id)||[],exact);
        return entry(res,seo.listingPath(listing),listing.updated_at,variants.languages,variants.exact)||[];
    });
}

async function rootEntries(res){
    res.locals.marketLocale = await market.read();
    res.locals.seoConfig = await seoSettings.snapshot();
    const [listings] = await db.execute('SELECT l.id,l.title,l.updated_at ' + publicListings + ' ORDER BY l.id LIMIT ?', [chunkSize + 1]);
    const catalog = await catalogEntries(res);
    if (listings.length <= chunkSize) {
        const entries=[...catalog,...await listingEntries(res,listings)];
        // Keep the established direct URL set for small catalogs with a bounded XML size.
        if(entries.length<=4000 && entries.reduce((sum,row)=>sum+Buffer.byteLength(row)+1,0)<45*1024*1024)
            return {root:'urlset',entries};
    }
    const origin=res.locals.publicOrigin;
    const listingChunks=await indexCache.get(origin,()=>joinIndex(origin,async()=>{
        await new Promise(resolve=>setImmediate(resolve));
        const snapshot=await inventory(origin,res.locals.seoConfig,res.locals.marketLocale);
        return snapshot.listingChunks;
    }));
    const catalogChunks = Math.ceil(catalog.length / chunkSize);
    const paths = Array.from({ length: catalogChunks }, (_, i) => '/sitemap-catalog-' + i + '.xml');
    paths.push(...listingChunks.map(bucket => '/sitemap-listings-' + bucket + '.xml'));
    if (paths.length > 50000) throw new Error('Sitemap index exceeds capacity');
    return {root:'sitemapindex',entries:paths.map(path => '<sitemap><loc>' + xml(seo.absolute(res, path)) + '</loc></sitemap>')};
}

router.get('/sitemap.xml',async(req,res)=>{
    if(res.locals.seoNoindex)return res.sendStatus(404);
    const origin=res.locals.publicOrigin;
    const cached=rootIndex?.origin===origin&&rootIndex.expires>Date.now()?rootIndex.output:null;
    const output=cached||await joinRoot(origin,async()=>{
        let result;
        await bounded(async()=>{result=await rootEntries({locals:{publicOrigin:origin}});});
        // Cache the segment inventory only. A direct URL set must reflect current listing visibility.
        if(result?.root==='sitemapindex')rootIndex={origin,expires:Date.now()+30000,output:result};
        return result;
    });
    return output?sendXml(res,output.root,output.entries):busy(req,res);
});

router.get('/sitemap-:name.xml', sitemap(async (req, res, next) => {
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
    const entries=await listingEntries(res,listings);
    return entries.length ? sendXml(res, 'urlset', entries) : next();
}));

router.get('/robots.txt', async (req, res) => {
    if(res.locals.seoNoindex)return res.type('text/plain').send('User-agent: *\nDisallow: /\n');
    res.removeHeader('X-Robots-Tag');
    const privatePaths = ['/profile', '/referrals', '/advertising/click', '/advertising/impression', '/my-listings', '/my-purchases', '/deals', '/disputes', '/admin', '/messages', '/notifications',
        '/following', '/saved-searches', '/recently-viewed', '/recommendations', '/compare', '/seller-stats', '/offers', '/favorites', '/api/', '/login', '/register', '/logout',
        '/listings/create', '/listings/*/edit'];
    const extra = (await seoSettings.snapshot()).robots;
    res.type('text/plain').send(['User-agent: *', ...new Set([...privatePaths,...extra].map(path => 'Disallow: ' + path)),
        '', 'Sitemap: ' + seo.absolute(res, '/sitemap.xml'), ''].join('\n'));
});

async function inventory(origin,config,marketLocale,{visit,since=null,category=null,country=null,pace=25}={}) {
    const res={locals:{publicOrigin:origin,seoConfig:config,marketLocale}};
    const regional=await require('../services/regionalSeo').inventory(config,marketLocale);
    const catalog=await catalogEntries(res,regional);
    const extract=entries=>entries.map(value=>value.match(/<loc>(.*?)<\/loc>/)?.[1]).filter(Boolean)
        .map(value=>value.replace(/&amp;/g,'&'));
    const catalogUrls=extract(catalog);
    if(visit){
        const matches=regional.filter(row=>(!category || row.category_id===category) && (!country || row.code===country));
        await visit(catalogUrls.filter(url=>!new URL(url).pathname.includes('/market/')).map(url=>({url,expected:true})));
        for(let index=0;index<matches.length;index+=100){
            const rows=matches.slice(index,index+100).flatMap(row=>marketLocale.public.map(language=>({
                url:origin+seo.localePath(language,row.path),expected:row.languages.includes(language),
                category:row.category_id,country:row.code,regional:true
            })));
            if(await visit(rows)===false)break;
        }
    }
    const listingUrls=[];
    const buckets=new Set();
    let count=catalog.length, candidates=0, lastId=0;
    while (true) {
        await new Promise(resolve=>setTimeout(resolve,pace));
        const [batch]=await db.execute('SELECT l.id,l.title,l.updated_at,l.category_id,co.code AS country '+publicListings+
            ' AND l.id>?'+(category?' AND l.category_id=?':'')+(country?' AND co.code=?':'')+
            (since?' AND (l.updated_at>=? OR EXISTS (SELECT 1 FROM listing_translations t WHERE t.listing_id=l.id AND t.translated_at>=?))':'')+
            ' ORDER BY l.id LIMIT 1000',[lastId,...(category?[category]:[]),...(country?[country]:[]),...(since?[since,since]:[])]);
        if(!batch.length)break;
        lastId=batch.at(-1).id;
        const entries=await listingEntries(res,batch);
        count+=entries.length;
        candidates+=batch.length;
        const discovered=extract(entries);
        if(visit){
            const source=new Map(batch.map(row=>[Number(row.id),row]));
            const present=new Set();
            const rows=discovered.map(url=>{
                const id=Number(new URL(url).pathname.match(/\/listing\/(\d+)\//)?.[1]);
                present.add(id);
                return {url,expected:true,category:source.get(id)?.category_id,country:source.get(id)?.country};
            });
            for(const row of batch)if(!present.has(Number(row.id)))rows.push({url:origin+seo.listingPath(row),expected:false,
                category:row.category_id,country:row.country});
            if(await visit(rows)===false)break;
        }
        for(const url of discovered){
            const id=Number(new URL(url).pathname.match(/\/listing\/(\d+)\//)?.[1]);
            if(id)buckets.add(Math.floor(id/chunkSize));
            if(listingUrls.length<60)listingUrls.push(url);
        }
    }
    return {count,candidates,catalogUrls,listingUrls,listingChunks:[...buckets]};
}
router.inventory=inventory;
router.chunkSize=chunkSize;
router.invalidateIndex=()=>{indexCache.invalidate();rootIndex=null;};
router.primeIndex=(origin,buckets)=>{
    router.invalidateIndex();
    return indexCache.get(origin,()=>buckets);
};
router.get('/:proof.txt', require('../services/searchEngineIntegrations').proof);

module.exports = router;

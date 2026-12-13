const http = require('node:http');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const db = require('../config/db');
const seo = require('./seo');
const settings = require('./seoSettings');
const market = require('./marketSettings');
const i18n = require('./i18n');
const logError = require('./logError');
const sitemap = require('../routes/seo.routes');

const severity = {
    seoMissingTitle:'critical',seoMissingDescription:'warning',seoMissingH1:'warning',
    seoDuplicateTitle:'warning',seoDuplicateDescription:'warning',seoDuplicatePage:'warning',
    seoCanonicalIssue:'critical',seoHreflangIssue:'warning',seoSchemaIssue:'warning',
    seoOgIssue:'recommendation',seoAltIssue:'recommendation',seoBrokenTarget:'critical',seoOrphanPage:'warning',
    seoRedirectLoop:'critical',seoHttp404:'critical',seoHttp500:'critical',seoSitemapIssue:'critical',
    seoRobotsIssue:'critical',seoExcludedFromSitemap:'recommendation',seoSampleUnavailable:'warning'
};
const pending=new Map();
const stopTimeout=8000;
const sampleLimit=120;

function pathWithin(value,base) {
    try {
        const url=new URL(value,base);
        if(url.origin!==base || url.username || url.password || url.pathname.length>1100 ||
            /%(?:00|2f|5c)/i.test(url.pathname)) return null;
        return url.pathname+url.search;
    } catch { return null; }
}

function publicPage(path) {
    const pathname=path.split('?')[0];
    return !/^\/(?:[a-z]{2}\/)?(?:listings\/create|advertising\/(?:click|impression))/i.test(pathname) &&
        (i18n.publicPath(pathname.replace(/^\/[a-z]{2}(?=\/)/,'')) || /^\/users\/[1-9]\d*(?:\/reviews)?$/.test(pathname));
}

const text = value => value?.replace(/<[^>]*>/g,' ').replace(/&(?:amp|quot|lt|gt|#39);/g,entity=>
    ({'&amp;':'&','&quot;':'"','&lt;':'<','&gt;':'>','&#39;':"'"})[entity]).replace(/\s+/g,' ').trim() || '';
const attrs = raw => Object.fromEntries(Array.from(raw.matchAll(/([^\s="'<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g),
    m=>[m[1].toLowerCase(),text(m[2]??m[3]??m[4])]));
const tags=(html,tag)=>Array.from(html.matchAll(new RegExp('<'+tag+'\\b([^>]*)>','gi')),m=>attrs(m[1]));

function parseDocument(html,headers) {
    const main=html.replace(/<!--[\s\S]*?-->|<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi,'');
    const meta=new Map(tags(main,'meta').map(row=>[row.name || row.property,row.content]));
    const links=tags(main,'link');
    const schema=[];
    for(const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
        if(attrs(match[1]).type!=='application/ld+json')continue;
        try { schema.push(JSON.parse(match[2])); } catch { schema.push(null); }
    }
    const headings=Array.from(main.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi),match=>text(match[1]));
    return {title:text(main.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]),
        description:meta.get('description'),noindex:/\b(?:noindex|none)\b/i.test((headers.get('x-robots-tag')||'')+' '+(meta.get('robots')||'')),
        canonical:links.filter(row=>row.rel==='canonical').map(row=>row.href),
        alternates:links.filter(row=>row.rel==='alternate' && row.hreflang),headings,schema,
        og:meta.get('og:title') && meta.get('og:description') && meta.get('og:url') && meta.get('og:type'),
        links:tags(main,'a').map(row=>row.href).filter(Boolean),
        missingAlt:tags(main,'img').some(row=>/^\/uploads\/listings\//.test(row.src||'')&&!row.alt)};
}

function validSchema(root) {
    if (!root || !['https://schema.org','http://schema.org'].includes(root['@context'])) return false;
    const nodes=root['@graph'] || [root];
    if(!Array.isArray(nodes) || !nodes.length)return false;
    return nodes.every(node=>node && typeof node['@type']==='string' &&
        (node['@type']!=='Product' || Boolean(node.name) &&
            (!node.offers || Boolean(node.offers.priceCurrency && node.offers.price !== undefined))) &&
        (node['@type']!=='BreadcrumbList' || Array.isArray(node.itemListElement) &&
            node.itemListElement.every((entry,index)=>entry?.position===index+1 && entry.name && entry.item)));
}

async function withCrawler(app,origin,allowed,run) {
    const token=randomUUID();
    const server=http.createServer((req,res)=>{
        if(req.method!=='GET' || req.headers['x-avizo-audit']!==token || !allowed(req.url)){
            res.writeHead(404).end();
            return;
        }
        req.internalSeoAudit=true;
        req.socket.encrypted=new URL(origin).protocol==='https:';
        app(req,res);
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port;
    async function crawl(path) {
        const visited=new Set();
        let target=path;
        while(target && allowed(target)){
            if(visited.has(target) || visited.size===6)return {loop:true};
            visited.add(target);
            let response;
            try {
                response=await fetch(base+target,{redirect:'manual',signal:AbortSignal.timeout(stopTimeout),
                    headers:{'x-avizo-audit':token,'user-agent':'AVIZO SEO Audit Bot','accept':'text/html,application/xml'}});
                if([301,302,303,307,308].includes(response.status)){
                    await response.body.cancel();
                    target=pathWithin(response.headers.get('location'),origin);
                    continue;
                }
                let body='', bytes=0;
                const decoder=new TextDecoder();
                for await(const chunk of response.body || []){
                    if((bytes+=chunk.length)>12*1024*1024)return {unavailable:true};
                    body+=decoder.decode(chunk,{stream:true});
                }
                return {status:response.status,path:target,body:body+decoder.decode(),headers:response.headers};
            } catch { return {unavailable:true}; }
        }
        return {unavailable:true};
    }
    try { return await run(crawl); }
    finally { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
}

async function audit(app,origin,config,marketConfig,inventory) {
    const mapPaths=new Set([...inventory.catalogUrls,...inventory.listingUrls].map(url=>pathWithin(url,origin)).filter(Boolean));
    const configured=new Set(config.redirects.keys());
    const destinations=new Set([...config.redirects.values()].map(row=>row.target_path).filter(path=>
        /^\/(?!\/)(?!advertising\/(?:click|impression))(?!locale(?:\/|$))[a-z0-9][a-z0-9/_-]*$/i.test(path) &&
        !settings.privatePath(path)));
    const catalogOffsets=new Map(inventory.catalogUrls.map((url,index)=>[pathWithin(url,origin),index]));
    const sitemapPath=path=>/^\/sitemap(?:-(?:catalog|listings)-\d{1,6})?\.xml$/.test(path);
    const allowed=path=>Boolean(path && (publicPage(path) || sitemapPath(path) || configured.has(path) || destinations.has(path)));
    const samples=new Set();
    for(const language of marketConfig.public)samples.add(seo.localePath(language,'/'));
    for(const redirect of Array.from(configured).slice(0,15))samples.add(redirect);
    for(const item of Array.from(config.pages.values()).filter(item=>item.index_mode==='noindex').slice(0,10)){
        if(marketConfig.public.includes(item.locale))samples.add(seo.localePath(item.locale,item.target_path));
    }
    for(const path of inventory.listingUrls.slice(0,40).map(url=>pathWithin(url,origin)))samples.add(path);
    for(const path of Array.from(mapPaths).filter(path=>!path.includes('/listing/')).slice(0,55))samples.add(path);
    const results=new Map(), findings=[], totals={}, title=new Map(),desc=new Map(),canon=new Map();
    let checked=0,indexable=0,noindex=0;
    const recorded=new Set();
    const add=(path,code)=>{
        const key=path+'\0'+code;
        if(recorded.has(key))return;
        recorded.add(key);
        totals[code]=(totals[code]||0)+1;
        if(findings.length<1500)findings.push({path,code,severity:severity[code]});
    };
    const duplicate=(seen,value,path,code)=>{
        const key=value?.toLocaleLowerCase();
        if(!key)return;
        if(seen.has(key)&&seen.get(key)!==path)add(path,code);
        else seen.set(key,path);
    };
    await withCrawler(app,origin,allowed,async crawl=>{
        async function read(path) {
            if(!results.has(path)){
                await new Promise(resolve=>setTimeout(resolve,40));
                results.set(path,await crawl(path));
            }
            return results.get(path);
        }
        const file=await read('/sitemap.xml');
        if(file.status!==200 || !/<(?:sitemapindex|urlset)\b/.test(file.body||''))add('/sitemap.xml','seoSitemapIssue');
        const extract=response=>new Set(Array.from((response.body||'').matchAll(/<loc>([^<]+)<\/loc>/g),
            match=>pathWithin(text(match[1]),origin)).filter(Boolean));
        const declared=extract(file);
        const light=/<urlset\b/.test(file.body||'');
        const documents=[];
        for(const path of samples){
            if(checked>=sampleLimit)break;
            if(!allowed(path))continue;
            const result=await read(path);
            checked++;
            if(result.loop){add(path,'seoRedirectLoop');continue;}
            if(result.status===404){add(path,'seoHttp404');continue;}
            if(result.status>=500 && result.status!==503){add(path,'seoHttp500');continue;}
            if(result.status!==200){add(path,'seoSampleUnavailable');continue;}
            const document=parseDocument(result.body,result.headers);
            documents.push([path,result.path,document]);
            if(document.noindex){noindex++;add(path,'seoExcludedFromSitemap');}
            else indexable++;
            if(!document.title)add(path,'seoMissingTitle');
            if(!document.description)add(path,'seoMissingDescription');
            if(document.headings.length!==1 || !document.headings[0])add(path,'seoMissingH1');
            if(document.missingAlt)add(path,'seoAltIssue');
            if(!document.noindex && !document.og)add(path,'seoOgIssue');
            if(!document.noindex && (document.schema.some(root=>!validSchema(root)) ||
                (/^\/(?:[a-z]{2}\/)?(?:$|listing\/|category\/)/.test(path) && !document.schema.length)))add(path,'seoSchemaIssue');
            const canonical=document.canonical.map(value=>pathWithin(value,origin)).filter(Boolean);
            if(!document.noindex && (canonical.length!==1 || canonical[0]!==result.path))add(path,'seoCanonicalIssue');
            if(document.noindex && mapPaths.has(path))add(path,'seoSitemapIssue');
            if(mapPaths.has(path)){
                const listing=/\/listing\/(\d+)\//.exec(path);
                const child=listing?'/sitemap-listings-'+Math.floor(Number(listing[1])/sitemap.chunkSize)+'.xml':
                    '/sitemap-catalog-'+Math.floor(catalogOffsets.get(path)/sitemap.chunkSize)+'.xml';
                if(light && !declared.has(path) || !light && (!declared.has(child) || !extract(await read(child)).has(path)))
                    add(path,'seoSitemapIssue');
                if(config.robots.some(rule=>path.startsWith(rule)))add(path,'seoRobotsIssue');
            }
            if(!document.noindex && path===result.path){
                duplicate(title,document.title,path,'seoDuplicateTitle');
                duplicate(desc,document.description,path,'seoDuplicateDescription');
                duplicate(canon,canonical[0],path,'seoDuplicatePage');
            }
        }
        let extra=0;
        for(const [path,target,document] of documents){
            const languages=new Set();
            let invalid=false, hasSelf=false;
            for(const alternative of document.alternates){
                const lang=alternative.hreflang;
                const href=pathWithin(alternative.href,origin);
                if(!href || !allowed(href) || languages.has(lang) ||
                    lang!=='x-default' && !marketConfig.public.includes(lang)) {invalid=true;continue;}
                languages.add(lang);
                if(href===target && lang!=='x-default')hasSelf=true;
                if(!results.has(href) && extra++>=40)continue;
                const result=await read(href);
                if(result.status!==200){invalid=true;continue;}
                const peer=parseDocument(result.body,result.headers);
                if(peer.noindex || !peer.alternates.some(row=>pathWithin(row.href,origin)===target))invalid=true;
            }
            if(invalid || document.alternates.length && !hasSelf)add(path,'seoHreflangIssue');
            for(const value of new Set(document.links.map(href=>pathWithin(href,origin)))){
                if(!value || !publicPage(value) || value.includes('?') || !results.has(value) && extra++>=40)continue;
                const result=await read(value);
                if(result.status===404 || result.status>=500 && result.status!==503 || result.loop){
                    add(value,'seoBrokenTarget');
                    add(value,result.loop?'seoRedirectLoop':result.status===404?'seoHttp404':'seoHttp500');
                }
            }
        }
    });
    return {state:'done',findings,totals,checked,indexable,noindex,sitemapCount:inventory.count,candidates:inventory.candidates};
}

async function enqueue(kind,{app,origin,actor,onSitemap}) {
    if(pending.size)return false;
    pending.set(kind,true);
    let lock;
    async function release() {
        try { if(lock)await lock.query("SELECT RELEASE_LOCK(CONCAT('avizo:seo:',DATABASE()))"); }
        catch { lock.destroy(); lock=null; }
        finally { lock?.release(); pending.delete(kind); }
    }
    try {
        lock=await db.getConnection();
        const [[row]]=await lock.query("SELECT GET_LOCK(CONCAT('avizo:seo:',DATABASE()),0) AS acquired");
        if(!row.acquired){lock.release();pending.delete(kind);return false;}
        const id=kind==='audit' ? (await db.execute('INSERT INTO seo_audit_runs(actor_id,url_count,findings) VALUES (?,?,?)',
            [actor,0,JSON.stringify({state:'running'})]))[0].insertId : null;
        setImmediate(async()=>{
            try {
                const config=await settings.snapshot(),marketConfig=await market.read();
                const items=await sitemap.inventory(origin,config,marketConfig);
                if(kind==='sitemap')await onSitemap(items.count,items.listingChunks);
                else {
                    await sitemap.primeIndex(origin,items.listingChunks);
                    const report=await audit(app,origin,config,marketConfig,items);
                    await db.execute('UPDATE seo_audit_runs SET url_count=?,findings=? WHERE id=?',
                        [report.checked,JSON.stringify(report),id]);
                }
            } catch(error) {
                logError('SEO_BACKGROUND',error);
                if(id)await db.execute('UPDATE seo_audit_runs SET findings=? WHERE id=?',[JSON.stringify({state:'failed'}),id])
                    .catch(problem=>logError('SEO_AUDIT_STATE',problem));
                else await onSitemap(null).catch(problem=>logError('SEO_SITEMAP_STATE',problem));
            } finally { await release(); }
        });
        return true;
    } catch(error) { await release(); throw error; }
}

function unpack(row) {
    const data=typeof row?.findings==='string'?JSON.parse(row.findings):row?.findings;
    if(Array.isArray(data))return {state:'done',checked:row.url_count,findings:data.map(item=>({...item,severity:severity[item.code]||'warning'}))};
    if(data?.state==='running' && !pending.has('audit'))return {...data,state:'failed'};
    return data || {};
}

const levelLabels={critical:'seoLevelCritical',warning:'seoLevelWarning',recommendation:'seoLevelRecommendation'};
module.exports={enqueue,unpack,severity,levelLabels,audit,withCrawler,parseDocument,validSchema,publicPage,pathWithin,running:kind=>pending.has(kind)};

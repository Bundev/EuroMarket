const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {SaxesParser}=require('saxes');
const db=require('../config/db');
const log=require('./logError');
const seo=require('./seo');
const settings=require('./seoSettings');
const market=require('./marketSettings');
const i18n=require('./i18n');
const {underPressure,poolStatus,taskRunning}=require('./performanceMetrics');
const legacy=require('./seoAudit');
const maps=require('../routes/seo.routes');
const {insertEvent}=require('../models/notification.model');
const modes=['quick','full','incremental'];
const chunk=24;
const parallelPages=3;
let schema,checkedAt=0,worker;
const stopped=Symbol('audit stopped');
const parsed=value=>typeof value==='string'?JSON.parse(value):value;
const digest=value=>value ? createHash('sha256').update(value.trim().toLocaleLowerCase()).digest() : null;
const sitemapPath=path=>/^\/sitemap(?:-(?:catalog|listings)-\d{1,6})?\.xml$/.test(path);

async function installed(){
    if(Date.now()-checkedAt<15000)return schema;
    const [[row]]=await db.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('seo_audit_urls','seo_audit_schedule')");
    checkedAt=Date.now();
    return schema=Number(row.n)===2;
}

function options(input,origin){
    const mode=input.mode || 'quick';
    if(!modes.includes(mode))throw Object.assign(new Error('seoPathInvalid'),{status:400});
    const url=input.url ? legacy.pathWithin(input.url,origin) : '';
    if(input.url && (!url || url.includes('?') || !legacy.publicPage(url)))throw Object.assign(new Error('seoPathInvalid'),{status:400});
    const category=input.category ? Number(input.category) : null;
    const country=input.country || '';
    const language=input.language || '';
    if(url && (category || country || language))throw Object.assign(new Error('seoPathInvalid'),{status:400});
    if((input.category && (!Number.isSafeInteger(category) || category<1)) ||
        (country && !/^[A-Z]{2}$/.test(country)) || (language && !i18n.valid(language)))
        throw Object.assign(new Error('seoPathInvalid'),{status:400});
    return {mode,url,category,country,language};
}

async function lock(connection,name){
    const [[row]]=await connection.execute('SELECT GET_LOCK(CONCAT(?,DATABASE()),0) AS got',[name]);
    return Boolean(row.got);
}

async function release(connection,name){
    try {await connection.execute('SELECT RELEASE_LOCK(CONCAT(?,DATABASE()))',[name]);}
    catch {connection.destroy();return;}
    connection.release();
}

async function enqueue(input,actor,origin,dueMode=null){
    const scope=options(input,origin);
    const locale=await market.publicLanguages();
    if(scope.language && !locale.public.includes(scope.language))throw Object.assign(new Error('seoPathInvalid'),{status:400});
    const connection=await db.getConnection();
    const name='avizo:seo:enqueue:';
    let owned=false;
    try {
        owned=await lock(connection,name);
        if(!owned)return null;
        const [[busy]]=await connection.query("SELECT id FROM seo_audit_runs WHERE automation_state IN ('queued','running','paused') LIMIT 1");
        if(busy)return null;
        await connection.beginTransaction();
        if(dueMode){
            const [due]=await connection.execute('UPDATE seo_audit_schedule SET next_at=UTC_TIMESTAMP(3)+INTERVAL interval_minutes MINUTE WHERE mode=? AND actor_id=? AND next_at<=UTC_TIMESTAMP(3)',[dueMode,actor]);
            if(!due.affectedRows){await connection.rollback();return null;}
        }
        const [row]=await connection.execute("INSERT INTO seo_audit_runs(actor_id,url_count,findings,automation_state,automation_options) VALUES (?,0,'{}','queued',?)",
            [actor,JSON.stringify(scope)]);
        await connection.commit();
        return row.insertId;
    } catch(error){
        await connection.rollback();
        throw error;
    } finally {
        if(owned)await release(connection,name);
        else connection.release();
    }
}

async function control(id,action){
    const transitions={pause:['paused',['queued','running']],resume:['queued',['paused']],cancel:['cancelled',['queued','running','paused']]};
    const transition=Object.hasOwn(transitions,action)?transitions[action]:null;
    if(!transition || !Number.isSafeInteger(id) || id<1)return false;
    const [state,before]=transition;
    const [row]=await db.query("UPDATE seo_audit_runs SET automation_state=?,automation_finished=IF(?='cancelled',UTC_TIMESTAMP(3),NULL) WHERE id=? AND automation_state IN (?)",
        [state,state,id,before]);
    return row.affectedRows===1;
}

async function schedule(input,actor){
    const mode=input.mode,minutes=Number(input.minutes);
    if(!modes.includes(mode) || !Number.isSafeInteger(minutes) || minutes<15 || minutes>43200 || !['0','1'].includes(input.enabled))
        return false;
    await db.execute('UPDATE seo_audit_schedule SET interval_minutes=?,actor_id=?,next_at=IF(?,UTC_TIMESTAMP(3)+INTERVAL ? MINUTE,NULL) WHERE mode=?',
        [minutes,actor,Number(input.enabled),minutes,mode]);
    return true;
}

async function heavy(){
    const [[row]]=await db.query("SELECT IS_FREE_LOCK(CONCAT('euromarket-backup:',DATABASE())) AS backup, IS_FREE_LOCK(CONCAT('euromarket-migration-job:',DATABASE())) AS migration");
    return !row.backup || !row.migration;
}

function pressured(){
    return underPressure() || poolStatus().some(pool=>pool.queued>0) ||
        taskRunning(['imports','photos','prices','cloud backup','database backup']);
}

function localeOf(path,fallback){
    const code=/^\/([a-z]{2})(?=\/)/.exec(path)?.[1];
    return i18n.valid(code) ? code : fallback;
}

function xmlLocations(body){
    const parser=new SaxesParser({xmlns:true});
    const entries=[];
    const alternates=new Map();
    let root='',inLoc=false,value='',entry=null;
    parser.on('doctype',()=>{throw new Error('Unexpected sitemap DTD');});
    parser.on('opentag',node=>{
        if(!root){
            root=node.local;
            if(node.uri!=='http://www.sitemaps.org/schemas/sitemap/0.9' || !['urlset','sitemapindex'].includes(root))
                throw new Error('Unexpected sitemap document');
        }
        if(node.local==='url' && node.uri==='http://www.sitemaps.org/schemas/sitemap/0.9')entry={url:'',links:[]};
        if(node.local==='loc' && node.uri==='http://www.sitemaps.org/schemas/sitemap/0.9'){inLoc=true;value='';}
        if(entry && node.local==='link' && node.uri==='http://www.w3.org/1999/xhtml')
            entry.links.push({rel:node.attributes.rel?.value,href:node.attributes.href?.value,language:node.attributes.hreflang?.value});
    });
    parser.on('text',part=>{if(inLoc)value+=part;});
    parser.on('closetag',node=>{
        if(node.local==='loc' && inLoc){entries.push(value.trim());if(entry)entry.url=value.trim();inLoc=false;}
        if(node.local==='url' && entry){if(entry.links.length)alternates.set(entry.url,entry.links);entry=null;}
    });
    parser.write(body).close();
    if(entries.length>50000)throw new Error('Sitemap overflow');
    return {root,entries,alternates};
}

async function queue(run,items,markMap=false){
    for(let start=0;start<items.length;start+=250){
        const values=items.slice(start,start+250).map(row=>[run,createHash('sha256').update(row.path).digest(),row.path,
            row.category||null,row.country||null,row.language||null,Number(Boolean(row.expected)),Number(markMap)]);
        await db.query('INSERT INTO seo_audit_urls(run_id,url_key,path,category_id,country,language,expected,seen_in_map) VALUES ?'+
            ' ON DUPLICATE KEY UPDATE expected=GREATEST(expected,VALUES(expected)),seen_in_map=LEAST(65535,seen_in_map+VALUES(seen_in_map))',[values]);
    }
}

async function prepare(app,origin,run,scope,config,locale,boundary){
    const after=scope.mode==='incremental' && !scope.url;
    const [[prior]]=after?await db.execute("SELECT automation_started AS stamp FROM seo_audit_runs WHERE automation_state='done' AND id<? AND JSON_VALUE(automation_options,'$.mode') IN ('full','incremental') AND COALESCE(JSON_VALUE(automation_options,'$.country'),'')='' AND COALESCE(JSON_VALUE(automation_options,'$.category'),'')='' AND COALESCE(JSON_VALUE(automation_options,'$.language'),'')='' AND COALESCE(JSON_VALUE(automation_options,'$.url'),'')='' ORDER BY id DESC LIMIT 1",[run]):[[]];
    const fit=row=>{
        const path=legacy.pathWithin(row.url,origin);
        if(!path || path.includes('?') || !legacy.publicPage(path))return null;
        const language=localeOf(path,locale.public.includes('ru')?'ru':locale.publicDefault);
        if(scope.language && scope.language!==language)return null;
        if(scope.category && !row.category || scope.country && !row.country)return null;
        return {...row,path,language};
    };
    const issues=[];
    if(scope.url)await queue(run,[{path:scope.url,language:localeOf(scope.url,locale.publicDefault)}]);
    else {
        const sample=scope.mode==='quick';
        const scoped=scope.country || scope.category || scope.language;
        let sampled=0;
        const visit=sample && !scoped?undefined:async items=>{
            await boundary();
            const matching=items.map(fit).filter(Boolean);
            if(!sample){await queue(run,matching);return;}
            const selected=matching.slice(0,95-sampled);
            await queue(run,selected);
            sampled+=selected.length;
            return sampled<95;
        };
        const inventory=await maps.inventory(origin,config,locale,{visit,since:prior?.stamp||null,
            category:scope.category,country:scope.country,pace:25});
        if(sample && !scoped){
            const base=[...inventory.catalogUrls.slice(0,55),...inventory.listingUrls.slice(0,40)];
            await queue(run,base.map(url=>fit({url,expected:true})).filter(Boolean));
        }
        if(scope.category && !scope.country){
            const category=config.categoryIds.get(scope.category);
            if(category)await queue(run,locale.public.map(language=>fit({url:seo.localePath(language,seo.categoryPath(category.slug)),category:scope.category})).filter(Boolean));
        }
        if(!scope.category && !scope.country){
            const extras=[...locale.public.map(language=>seo.localePath(language,'/')),...config.redirects.keys(),
                ...Array.from(config.pages.values()).filter(row=>row.index_mode==='noindex' && locale.public.includes(row.locale))
                    .map(row=>seo.localePath(row.locale,row.target_path))];
            if(!sample) {
                const [sellers]=await db.execute("SELECT u.id FROM users u WHERE u.status='active' AND EXISTS (SELECT 1 FROM listings l WHERE l.user_id=u.id AND l.status IN ('active','sold')"+
                    (prior?.stamp?' AND l.updated_at>=?':'')+") ORDER BY u.id",prior?.stamp?[prior.stamp]:[]);
                for(const row of sellers)extras.push('/users/'+row.id,'/users/'+row.id+'/reviews');
            }
            await queue(run,[...new Set(extras)].map(path=>fit({url:path})).filter(Boolean));
        }
        if(sample){
            await legacy.withCrawler(app,origin,sitemapPath,async crawl=>{
                await boundary();
                const root=await crawl('/sitemap.xml');
                try {
                    if(root.status!==200)throw new Error('Unavailable sitemap');
                    const parsedRoot=xmlLocations(root.body);
                    if(parsedRoot.root==='sitemapindex')for(const url of parsedRoot.entries.slice(0,3)){
                        const child=legacy.pathWithin(url,origin);
                        if(!child || !sitemapPath(child) || child==='/sitemap.xml')throw new Error('Invalid sitemap segment');
                        const response=await crawl(child);
                        if(response.status!==200 || xmlLocations(response.body).root!=='urlset')issues.push({path:child,code:'seoSitemapIssue'});
                    }
                } catch {issues.push({path:'/sitemap.xml',code:'seoSitemapIssue'});}
            });
        }
        if(scope.mode==='full' && !scope.category && !scope.country && !scope.language){
            await db.execute('UPDATE seo_audit_urls SET seen_in_map=0 WHERE run_id=?',[run]);
            await maps.primeIndex(origin,inventory.listingChunks);
            await legacy.withCrawler(app,origin,sitemapPath,async crawl=>{
                async function file(path){
                    await boundary();
                    const response=await crawl(path);
                    if(response.status!==200 || response.path!==path){issues.push({path,code:'seoSitemapIssue'});return null;}
                    try{return xmlLocations(response.body);}
                    catch{issues.push({path,code:'seoSitemapIssue'});return null;}
                }
                async function ingest(data,path){
                    if(!data || data.root!=='urlset'){if(data)issues.push({path,code:'seoSitemapIssue'});return;}
                    const items=[];
                    const local=new Set(data.entries);
                    const catalog=new Set(inventory.catalogUrls);
                    for(const [url,links] of data.alternates){
                        const langs=new Set();
                        let validSelf=false;
                        let invalid=false;
                        for(const link of links){
                            const href=legacy.pathWithin(link.href,origin);
                            const language=link.language;
                            if(link.rel!=='alternate' || !href || langs.has(language) ||
                                language!=='x-default' && !locale.public.includes(language) ||
                                !local.has(link.href) && !catalog.has(link.href))invalid=true;
                            if(language!=='x-default' && link.href===url)validSelf=true;
                            const other=data.alternates.get(link.href);
                            if(other && href && !other.some(peer=>peer.href===url))invalid=true;
                            langs.add(language);
                        }
                        if((invalid || !validSelf) && !issues.some(entry=>entry.path===path && entry.code==='seoHreflangIssue'))
                            issues.push({path,code:'seoHreflangIssue'});
                    }
                    for(const url of data.entries){
                        const row=fit({url});
                        if(row)items.push(row);
                        else if(!issues.some(entry=>entry.path===path))issues.push({path,code:'seoSitemapIssue'});
                    }
                    await queue(run,items,true);
                }
                const root=await file('/sitemap.xml');
                if(root?.root==='urlset')return ingest(root,'/sitemap.xml');
                const seen=new Set();
                for(const url of root?.entries||[]){
                    const path=legacy.pathWithin(url,origin);
                    if(!sitemapPath(path||'') || path==='/sitemap.xml' || seen.has(path)){issues.push({path:'/sitemap.xml',code:'seoSitemapIssue'});continue;}
                    seen.add(path);
                    await ingest(await file(path),path);
                }
            });
        }
    }
    const [[count]]=await db.execute('SELECT COUNT(*) AS n FROM seo_audit_urls WHERE run_id=?',[run]);
    await db.execute('UPDATE seo_audit_runs SET automation_prepared=1,automation_planned=?,findings=? WHERE id=?',
        [count.n,JSON.stringify({sitemapIssues:issues.slice(0,300)}),run]);
}

function inspect(response,path,origin,codes){
    if(response.loop){codes.add('seoRedirectLoop');return {};}
    if(response.status===404){codes.add('seoHttp404');return {};}
    if(response.status>=500 && response.status!==503){codes.add('seoHttp500');return {};}
    if(response.status!==200){codes.add('seoSampleUnavailable');return {};}
    const page=legacy.parseDocument(response.body,response.headers);
    if(!page.title)codes.add('seoMissingTitle');
    if(!page.description)codes.add('seoMissingDescription');
    if(page.headings.length!==1 || !page.headings[0])codes.add('seoMissingH1');
    if(page.missingAlt)codes.add('seoAltIssue');
    if(page.noindex)codes.add('seoExcludedFromSitemap');
    else {
        if(page.canonical.length!==1 || legacy.pathWithin(page.canonical[0],origin)!==response.path)codes.add('seoCanonicalIssue');
        if(!page.og)codes.add('seoOgIssue');
        const needsSchema=/^\/(?:[a-z]{2}\/)?(?:$|listing\/|category\/|market\/)/.test(path);
        if((needsSchema && !page.schema.length) || page.schema.some(item=>!legacy.validSchema(item)))codes.add('seoSchemaIssue');
        const langs=new Set(page.alternates.map(item=>item.hreflang));
        if(langs.size!==page.alternates.length || page.alternates.some(item=>!legacy.pathWithin(item.href,origin)) ||
            (page.alternates.length && !page.alternates.some(item=>item.hreflang!=='x-default' && legacy.pathWithin(item.href,origin)===response.path)))
            codes.add('seoHreflangIssue');
    }
    return page;
}

async function finish(run){
    const [[job]]=await db.execute('SELECT actor_id,findings,automation_options FROM seo_audit_runs WHERE id=?',[run]);
    const [[count]]=await db.execute("SELECT COUNT(*) AS checked, SUM(skipped IS NOT NULL) AS skipped, SUM(status=200 AND NOT JSON_CONTAINS(result,'\"seoExcludedFromSitemap\"')) AS idx, SUM(status=200 AND JSON_CONTAINS(result,'\"seoExcludedFromSitemap\"')) AS excluded FROM seo_audit_urls WHERE run_id=? AND checked=1",[run]);
    const [breakdown]=await db.execute("SELECT j.code,COUNT(*) AS n FROM seo_audit_urls u JOIN JSON_TABLE(u.result,'$[*]' COLUMNS(code VARCHAR(100) PATH '$')) j WHERE u.run_id=? GROUP BY j.code",[run]);
    const [groups]=await db.execute("SELECT u.category_id AS category,u.country,u.language,COUNT(*) AS issues FROM seo_audit_urls u JOIN JSON_TABLE(u.result,'$[*]' COLUMNS(code VARCHAR(100) PATH '$')) j WHERE u.run_id=? GROUP BY u.category_id,u.country,u.language ORDER BY issues DESC LIMIT 80",[run]);
    const [first]=await db.execute('SELECT path,result FROM seo_audit_urls WHERE run_id=? AND JSON_LENGTH(result)>0 ORDER BY id LIMIT 1500',[run]);
    const mapIssues=parsed(job.findings)?.sitemapIssues||[];
    const findings=[...mapIssues,...first.flatMap(row=>parsed(row.result).map(code=>({path:row.path,code})))].slice(0,1500);
    const totals=Object.fromEntries(breakdown.map(row=>[row.code,Number(row.n)]));
    for(const issue of mapIssues)totals[issue.code]=(totals[issue.code]||0)+1;
    const [skipRows]=await db.execute('SELECT skipped,COUNT(*) AS n FROM seo_audit_urls WHERE run_id=? AND skipped IS NOT NULL GROUP BY skipped',[run]);
    const skippedByReason=Object.fromEntries(skipRows.map(row=>[row.skipped,Number(row.n)]));
    const [[prior]]=await db.execute("SELECT id FROM seo_audit_runs WHERE automation_state='done' AND id<? AND automation_options=(SELECT automation_options FROM seo_audit_runs WHERE id=?) ORDER BY id DESC LIMIT 1",[run,run]);
    const deltas={new:0,repeat:0,fixed:0};
    if(prior){
        const [changes]=await db.execute(`
            SELECT 'new' AS kind,j.code,COUNT(*) AS n FROM seo_audit_urls a
            JOIN JSON_TABLE(a.result,'$[*]' COLUMNS(code VARCHAR(100) PATH '$')) j
            LEFT JOIN seo_audit_urls b ON b.run_id=? AND b.url_key=a.url_key
            WHERE a.run_id=? AND a.checked=1 AND a.skipped IS NULL AND (b.id IS NULL OR NOT JSON_CONTAINS(b.result,JSON_QUOTE(j.code))) GROUP BY j.code
            UNION ALL SELECT 'repeat',NULL,COUNT(*) FROM seo_audit_urls a
            JOIN JSON_TABLE(a.result,'$[*]' COLUMNS(code VARCHAR(100) PATH '$')) j
            JOIN seo_audit_urls b ON b.run_id=? AND b.url_key=a.url_key AND b.checked=1 AND b.skipped IS NULL
            WHERE a.run_id=? AND a.checked=1 AND a.skipped IS NULL AND JSON_CONTAINS(b.result,JSON_QUOTE(j.code))
            UNION ALL SELECT 'fixed',NULL,COUNT(*) FROM seo_audit_urls b
            JOIN JSON_TABLE(b.result,'$[*]' COLUMNS(code VARCHAR(100) PATH '$')) j
            JOIN seo_audit_urls a ON a.run_id=? AND a.url_key=b.url_key AND a.checked=1 AND a.skipped IS NULL AND a.status=200
            WHERE b.run_id=? AND b.checked=1 AND b.skipped IS NULL AND NOT JSON_CONTAINS(a.result,JSON_QUOTE(j.code))
        `,[prior.id,run,prior.id,run,run,prior.id]);
        for(const row of changes){
            deltas[row.kind]+=Number(row.n);
            if(row.kind==='new' && legacy.severity[row.code]==='critical')deltas.newCritical=(deltas.newCritical||0)+Number(row.n);
        }
    }
    const criticalCount=Object.entries(totals).filter(([code])=>legacy.severity[code]==='critical').reduce((n,[,count])=>n+count,0);
    const warningCount=Object.entries(totals).filter(([code])=>legacy.severity[code]==='warning').reduce((n,[,count])=>n+count,0);
    const report={state:'done',sitemapIssues:mapIssues,groups,critical:criticalCount,warning:warningCount,checked:Number(count.checked),indexable:Number(count.idx||0),noindex:Number(count.excluded||0),
        skipped:Number(count.skipped||0),skippedByReason,totals,deltas,previous:prior?.id,
        findings:findings.map(item=>({...item,severity:legacy.severity[item.code]||'warning'}))};
    await require('../config/transaction')(async connection=>{
        const [updated]=await connection.execute("UPDATE seo_audit_runs SET automation_state='done',automation_finished=UTC_TIMESTAMP(3),url_count=?,findings=? WHERE id=? AND automation_state='running'",
            [report.checked,JSON.stringify(report),run]);
        if(!updated.affectedRows)return;
        const [[actor]]=await connection.execute("SELECT preferred_locale FROM users WHERE id=? AND role='admin' AND status='active'",[job.actor_id]);
        if(!actor)return;
        const locale=actor.preferred_locale||'ru',link='/admin/seo?tab=audit&run='+run;
        const key='seo:audit:'+run;
        await insertEvent(connection,job.actor_id,key,i18n.translate(locale,'seoAuditStateDone'),link,'listing_status');
        if(totals.seoSitemapIssue)await insertEvent(connection,job.actor_id,key+':map',i18n.translate(locale,'seoSitemapIssue'),link,'listing_status');
        if((prior?deltas.newCritical:criticalCount)>0)
            await insertEvent(connection,job.actor_id,key+':critical',i18n.translate(locale,'seoLevelCritical'),link,'listing_status');
    });
}

function htmlEdges(page,path,origin){
    const local=href=>{
        try{return legacy.pathWithin(new URL(href,origin+path).href,origin);}
        catch{return null;}
    };
    const acceptable=href=>href && !href.includes('?') && legacy.publicPage(href);
    const links=[...new Set(page.links?.map(local).filter(acceptable))].filter(href=>href!==path);
    const ordered=links.filter(href=>href.includes('/market/')).concat(links.filter(href=>!href.includes('/market/')));
    const alternates=(page.alternates||[]).filter(item=>item.hreflang!=='x-default').map(item=>local(item.href)).filter(acceptable);
    return {links:ordered.slice(0,48),alternates:[...new Set(alternates)].slice(0,8)};
}

async function checkEdges(run,crawl,boundary,complete){
    const incoming=new Set(),unknown=new Map();
    let after=0;
    if(complete){
        const [paths]=await db.execute("SELECT path FROM seo_audit_urls WHERE run_id=? AND expected=1 AND path LIKE '%/market/%' AND skipped IS NULL AND status=200",[run]);
        for(const row of paths)incoming.add(row.path);
    }
    while(true){
        await boundary();
        const [pages]=await db.execute('SELECT id,path,html_edges FROM seo_audit_urls WHERE run_id=? AND id>? AND html_edges IS NOT NULL ORDER BY id LIMIT 80',[run,after]);
        if(!pages.length)break;
        after=pages.at(-1).id;
        const paths=new Set();
        for(const row of pages){
            row.edges=parsed(row.html_edges);
            for(const href of row.edges.links){paths.add(href);incoming.delete(href);}
            for(const href of row.edges.alternates)paths.add(href);
        }
        if(!paths.size)continue;
        const [targets]=await db.query("SELECT path,status,skipped,html_edges FROM seo_audit_urls WHERE run_id=? AND url_key IN (?)",
            [run,[...paths].map(path=>createHash('sha256').update(path).digest())]);
        const byPath=new Map(targets.map(row=>[row.path,row]));
        for(const row of pages){
            const broken=(peer)=>peer && !peer.skipped && (peer.status===404 || peer.status===410 || peer.status>=500);
            for(const href of row.edges.links){
                if(byPath.has(href) || !complete || unknown.has(href) || unknown.size>=150)continue;
                await boundary();
                const response=await crawl(href);
                unknown.set(href,response.status===404 || response.status===410 || response.status===500 || response.loop);
            }
            const missing=row.edges.links.some(href=>broken(byPath.get(href))||unknown.get(href));
            const backlink=row.edges.alternates.some(href=>{
                const peer=byPath.get(href);
                return broken(peer) || (peer?.html_edges && !parsed(peer.html_edges).alternates.includes(row.path));
            });
            for(const code of [missing?'seoBrokenTarget':null,backlink?'seoHreflangIssue':null].filter(Boolean))
                await db.execute("UPDATE seo_audit_urls SET result=JSON_ARRAY_APPEND(result,'$',?) WHERE id=? AND NOT JSON_CONTAINS(result,JSON_QUOTE(?))",[code,row.id,code]);
        }
    }
    for(const path of incoming){
        await db.execute("UPDATE seo_audit_urls SET result=JSON_ARRAY_APPEND(result,'$','seoOrphanPage') WHERE run_id=? AND url_key=? AND NOT JSON_CONTAINS(result,JSON_QUOTE('seoOrphanPage'))",
            [run,createHash('sha256').update(path).digest()]);
    }
}

async function work(app,origin,job,stop){
    const run=job.id,scope=parsed(job.automation_options);
    const config=await settings.snapshot(),locale=await market.publicLanguages();
    async function boundary(){
        const [[row]]=await db.execute('SELECT automation_state AS state FROM seo_audit_runs WHERE id=?',[run]);
        if(stop() || row?.state!=='running')throw stopped;
        while(pressured() || await heavy()){
            await delay(1000);
            const [[current]]=await db.execute('SELECT automation_state AS state FROM seo_audit_runs WHERE id=?',[run]);
            if(stop() || current?.state!=='running')throw stopped;
        }
    }
    await boundary();
    if(!job.automation_prepared)await prepare(app,origin,run,scope,config,locale,boundary);
    const completeMap=scope.mode==='full' && !scope.url && !scope.category && !scope.country && !scope.language;
    const storedEdges=await require('./regionalSeo').installed();
    const [[checkpoint]]=await db.execute('SELECT COUNT(*) AS n FROM seo_audit_urls WHERE run_id=? AND checked=1',[run]);
    let completed=Number(checkpoint.n);
    const [checkpointIssues]=await db.execute("SELECT j.code,COUNT(*) AS n FROM seo_audit_urls u JOIN JSON_TABLE(u.result,'$[*]' COLUMNS(code VARCHAR(100) PATH '$')) j WHERE u.run_id=? AND u.checked=1 GROUP BY j.code",[run]);
    let critical=0,warning=0;
    for(const item of checkpointIssues){
        if(legacy.severity[item.code]==='critical')critical+=Number(item.n);
        if(legacy.severity[item.code]==='warning')warning+=Number(item.n);
    }
    const [[skippedCheckpoint]]=await db.execute('SELECT COUNT(*) AS n FROM seo_audit_urls WHERE run_id=? AND checked=1 AND skipped IS NOT NULL',[run]);
    let skippedTotal=Number(skippedCheckpoint.n);
    await legacy.withCrawler(app,origin,path=>legacy.publicPage(path) || config.redirects.has(path),async crawl=>{
        while(true){
            await boundary();
            const [rows]=await db.execute("SELECT id,path,expected,seen_in_map,language FROM seo_audit_urls WHERE run_id=? AND checked=0 ORDER BY id LIMIT "+chunk,[run]);
            if(!rows.length)break;
            for(let offset=0;offset<rows.length;offset+=parallelPages){
                if(stop())throw stopped;
                if(pressured())await boundary();
                const batch=await Promise.all(rows.slice(offset,offset+parallelPages).map(async row=>{
                    let response=await crawl(row.path);
                    for(let retry=0;response.status===503 && retry<2;retry++){
                        await delay(1000);
                        await boundary();
                        response=await crawl(row.path);
                    }
                    return {row,response};
                }));
                for(const {row,response} of batch){
                    const codes=new Set(),page=inspect(response,row.path,origin,codes);
                    const skipped=response.status===503?'overload':response.unavailable?'unavailable':null;
                    const staleInSitemap=row.seen_in_map && !skipped && (!row.expected || response.status!==200 ||
                        page.noindex || response.path!==row.path || codes.has('seoCanonicalIssue'));
                    if(row.seen_in_map>1 || staleInSitemap || (completeMap && row.expected && !row.seen_in_map))codes.add('seoSitemapIssue');
                    if(row.seen_in_map && config.robots.some(rule=>row.path.startsWith(rule)))codes.add('seoRobotsIssue');
                    const title=page.noindex?null:digest(page.title),description=page.noindex?null:digest(page.description);
                    if(title || description){
                        const [[match]]=await db.execute('SELECT EXISTS(SELECT 1 FROM seo_audit_urls WHERE run_id=? AND language=? AND title_hash=?) AS title, EXISTS(SELECT 1 FROM seo_audit_urls WHERE run_id=? AND language=? AND description_hash=?) AS description',
                            [run,row.language,title,run,row.language,description]);
                        if(match.title)codes.add('seoDuplicateTitle');
                        if(match.description)codes.add('seoDuplicateDescription');
                    }
                    const edges=storedEdges?[response.status===200?JSON.stringify(htmlEdges(page,response.path,origin)):null]:[];
                    await db.execute('UPDATE seo_audit_urls SET checked=1,skipped=?,status=?,title_hash=?,description_hash=?,result=?'+
                        (storedEdges?',html_edges=?':'')+' WHERE id=?',[skipped,response.status||0,title,description,JSON.stringify([...codes]),...edges,row.id]);
                    completed++;
                    if(skipped)skippedTotal++;
                    for(const code of codes){
                        if(legacy.severity[code]==='critical')critical++;
                        if(legacy.severity[code]==='warning')warning++;
                    }
                }
                await delay(25);
            }
            await db.execute("UPDATE seo_audit_runs SET automation_checked=?,findings=JSON_SET(findings,'$.critical',?,'$.warning',?,'$.skipped',?) WHERE id=?",[completed,critical,warning,skippedTotal,run]);
        }
        if(storedEdges)await checkEdges(run,crawl,boundary,completeMap);
    });
    await finish(run);
}

async function tick(app,origin,stop){
    if(!await installed() || pressured() || await heavy())return;
    const connection=await db.getConnection();
    const name='avizo:seo:';
    let owned=false;
    let job;
    try {
        owned=await lock(connection,name);
        if(!owned)return;
        [[job]]=await db.query("SELECT id,automation_options,automation_prepared FROM seo_audit_runs WHERE automation_state IN ('running','queued') ORDER BY id LIMIT 1");
        if(!job){
            const [[due]]=await db.query("SELECT s.* FROM seo_audit_schedule s JOIN users u ON u.id=s.actor_id AND u.role='admin' AND u.status='active' WHERE next_at<=UTC_TIMESTAMP(3) ORDER BY next_at LIMIT 1");
            if(due)await enqueue({mode:due.mode},due.actor_id,origin,due.mode);
            return;
        }
        await db.execute("UPDATE seo_audit_runs SET automation_state='running',automation_started=COALESCE(automation_started,UTC_TIMESTAMP(3)) WHERE id=? AND automation_state IN ('queued','running')",[job.id]);
        await work(app,origin,job,stop);
    } catch(error) {
        if(error===stopped)return;
        log('SEO_AUTOMATION',error);
        if(job)await require('../config/transaction')(async tx=>{
            const [updated]=await tx.execute("UPDATE seo_audit_runs SET automation_state='failed',automation_finished=UTC_TIMESTAMP(3) WHERE id=? AND automation_state='running'",[job.id]);
            if(updated.affectedRows){
                const [[actor]]=await tx.execute('SELECT u.id,u.preferred_locale FROM seo_audit_runs a JOIN users u ON a.actor_id=u.id WHERE a.id=? AND u.role=\'admin\' AND u.status=\'active\'',[job.id]);
                if(actor)await insertEvent(tx,actor.id,'seo:audit:'+job.id,i18n.translate(actor.preferred_locale||'ru','seoJobFailed'),'/admin/seo?tab=audit&run='+job.id,'listing_status');
            }
        });
    } finally{
        if(owned)await release(connection,name);
        else connection.release();
    }
}

function start(app,origin){
    let stopping=false;
    const run=()=>{
        if(!worker)worker=tick(app,origin,()=>stopping).catch(error=>log('SEO_WORKER',error)).finally(()=>{worker=null;});
    };
    const timer=setInterval(run,5000).unref();
    run();
    return async()=>{stopping=true;clearInterval(timer);await worker;};
}

function matchingCodes(filters) {
    if(filters.code)return [filters.code].filter(code=>!filters.level || legacy.severity[code]===filters.level);
    return Object.keys(legacy.severity).filter(code=>!filters.level || legacy.severity[code]===filters.level);
}

async function findingPage(run,filters) {
    const codes=matchingCodes(filters);
    if(!codes.length)return {rows:[],pages:0,current:1};
    const {sql,params}=locationFilter(filters,'u.');
    const from=" FROM seo_audit_urls u JOIN JSON_TABLE(u.result,'$[*]' COLUMNS(code VARCHAR(100) PATH '$')) j"+
        ' WHERE u.run_id=? AND j.code IN (?)'+sql;
    const [[row]]=await db.query('SELECT COUNT(*) AS n'+from,[run,codes,...params]);
    const pages=Math.ceil(Number(row.n)/50);
    const current=Math.min(Math.max(1,pages),filters.requestedPage);
    const [rows]=await db.query('SELECT u.path,j.code'+from+' ORDER BY u.id,j.code LIMIT 50 OFFSET ?',[run,codes,...params,(current-1)*50]);
    return {rows:rows.map(row=>({...row,severity:legacy.severity[row.code]})),pages,current};
}

function locationFilter(filters,prefix='') {
    const clauses=[['category_id',filters.category],['country',filters.country],['language',filters.language]].filter(([,value])=>value);
    return {sql:clauses.map(([key])=>' AND '+prefix+key+'=?').join(''),params:clauses.map(([,value])=>value)};
}

async function* findings(run,filters) {
    const codes=new Set(matchingCodes(filters));
    let after=0;
    const {sql,params}=locationFilter(filters);
    while(true){
        const [rows]=await db.execute('SELECT id,path,result FROM seo_audit_urls WHERE run_id=? AND id>? AND JSON_LENGTH(result)>0'+sql+' ORDER BY id LIMIT 250',[run,after,...params]);
        if(!rows.length)return;
        for(const row of rows)for(const code of parsed(row.result))if(codes.has(code))
            yield {path:row.path,code,severity:legacy.severity[code]};
        after=rows.at(-1).id;
    }
}

module.exports={installed,enqueue,control,schedule,start,options,xmlLocations,findingPage,findings};

const { randomUUID } = require('crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const db = require('../config/db');
const settings = require('../services/seoSettings');
const market = require('../services/marketSettings');
const i18n = require('../services/i18n');
const { mutate } = require('../models/admin.model');
const seo = require('../services/seo');
const auditJobs = require('../services/seoAudit');
const automation = require('../services/seoAuditAutomation');
const engines = require('../services/searchEngineIntegrations');
const connections = require('../services/seoConnections');
const {flash}=require('../middleware/toasts');

const base='/admin/seo';
const tabs=new Set(['overview','general','pages','categories','regions','templates','sitemap','redirects','audit','console']);
const fail=(key,status=400)=>{throw Object.assign(new Error(key),{status});};
const fields={
    global:['locale','site_name','meta_title','meta_description','social_name','og_image','title_template','title_separator','google_verification','bing_verification'],
    page:['target_path','locale','meta_title','meta_description','h1','og_title','og_description','og_image','index_mode','seo_text'],
    template:['locale','meta_title','meta_description'],
    redirect:['source_path','target_path','code','is_active']
};
const table={global:'seo_global_settings',page:'seo_page_settings',template:'seo_listing_templates',redirect:'seo_redirects'};
const where={global:'locale=?',page:'target_path=? AND locale=?',template:'locale=?',redirect:'source_path=?'};
const identifiers={global:row=>[row.locale],page:row=>[row.target_path,row.locale],template:row=>[row.locale],redirect:row=>[row.source_path]};

async function readRow(connection,kind,row) {
    const [[found]]=await connection.execute(`SELECT * FROM ${table[kind]} WHERE ${where[kind]} FOR UPDATE`,identifiers[kind](row));
    return found || null;
}
async function upsert(connection,kind,row) {
    const names=fields[kind],values=names.map(name=>row[name]??null);
    const mutable=names.filter(name=>!['locale','target_path','source_path'].includes(name));
    await connection.execute(`INSERT INTO ${table[kind]}(${names.join(',')}) VALUES (${names.map(()=>'?').join(',')})
        ON DUPLICATE KEY UPDATE ${mutable.map(name=>name+'=VALUES('+name+')').join(',')}`,
        values);
}
async function record(actor,kind,key,row,reason='seoManagement', preserve=[]) {
    await mutate(actor,'seo_'+kind,0,reason,randomUUID(),async connection=>{
        const before=await readRow(connection,kind,row);
        for (const field of preserve) if (before) row[field] = before[field];
        if(kind==='redirect') await settings.checkRedirect(row,connection);
        await upsert(connection,kind,row);
        await connection.execute('INSERT INTO seo_change_history(actor_id,kind,target_key,before_json,after_json) VALUES (?,?,?,?,?)',
            [actor,kind,key,before?JSON.stringify(before):null,JSON.stringify(row)]);
        return {before,after:row};
    });
    settings.invalidate();
    require('../routes/seo.routes').invalidateIndex();
}

async function validateTarget(row) {
    if(row.target_path==='/' || row.target_path==='/search') return;
    const regional=require('../services/regionalSeo');
    if(regional.parse(row.target_path)){if(!await regional.resolve(row.target_path))fail('seoPathInvalid');return;}
    if(require('../services/siteInfoPages').isSiteInfoPage(row.target_path))return;
    const category=/^\/category\/([^/]+)$/.exec(row.target_path);
    if(category){const [[found]]=await db.execute('SELECT id FROM categories WHERE slug=?',[category[1]]);if(!found)fail('seoPathInvalid');return;}
    const listing=/^\/listing\/(\d+)\/([^/]+)$/.exec(row.target_path);
    if(listing){const [[found]]=await db.execute('SELECT id,title FROM listings WHERE id=?',[Number(listing[1])]);if(!found||seo.listingPath(found)!==row.target_path)fail('seoPathInvalid');return;}
    const seller=/^\/users\/(\d+)$/.exec(row.target_path);
    if(seller){const [[found]]=await db.execute('SELECT id FROM users WHERE id=?',[Number(seller[1])]);if(!found)fail('seoPathInvalid');return;}
    fail('seoPathInvalid');
}
async function validateRedirectSource(row) {
    const path=row.source_path;
    if(require('../services/regionalSeo').parse(path))fail('seoRedirectConflict');
    if(['/', '/sitemap.xml','/robots.txt','/search'].includes(path) || /^\/(?:listings|category|listing|users)(?:\/|$)/.test(path)) {
        if(/^\/category\/[^/]+$/.test(path)) {
            const [[found]]=await db.execute('SELECT id FROM categories WHERE slug=?',[path.slice(10)]);
            if(!found)return;
        }
        fail('seoRedirectConflict');
    }
}

async function page(req,res) {
    const config=await settings.snapshot();
    if(!config.enabled) return res.status(503).send(res.locals.tr('seoMigrationNeeded'));
    const tab=tabs.has(req.query.tab)?req.query.tab:'overview';
    const locale=i18n.valid(req.query.locale)?req.query.locale:res.locals.contentLocale.language;
    const marketConfig=await market.publicLanguages();
    const automated=['overview','audit'].includes(tab) && await automation.installed();
    const auditColumns=automated?',automation_state,automation_options,automation_planned,automation_checked,automation_started,automation_finished':'';
    const auditId=/^[1-9]\d{0,15}$/.test(req.query.run ?? '') ? Number(req.query.run) : null;
    const [categories,countries,redirects,history,audits,sitemapState,runHistory]=await Promise.all([
        db.query('SELECT id,parent_id,slug,name,is_active FROM categories ORDER BY name'),
        db.query('SELECT c.id,c.code,c.name,c.is_active,COUNT(ci.id) AS cities FROM countries c LEFT JOIN cities ci ON ci.country_id=c.id GROUP BY c.id ORDER BY c.name'),
        db.query('SELECT * FROM seo_redirects ORDER BY created_at DESC LIMIT 100'),
        db.query('SELECT id,kind,target_key,created_at FROM seo_change_history ORDER BY id DESC LIMIT 30'),
        ['overview','audit'].includes(tab) ? db.execute('SELECT id,url_count,findings,created_at'+auditColumns+' FROM seo_audit_runs'+
            (tab==='audit' && auditId ? ' WHERE id=?' : '')+' ORDER BY id DESC LIMIT 1',tab==='audit' && auditId ? [auditId] : []) : [[]],
        ['overview','sitemap'].includes(tab) ? db.query('SELECT * FROM seo_sitemap_state WHERE id=1') : [[]],
        tab==='audit' ? db.query("SELECT id,created_at,JSON_VALUE(findings,'$.critical') AS critical FROM seo_audit_runs ORDER BY id DESC LIMIT 30") : [[]]
    ]);
    const pagePath=typeof req.query.path==='string'?req.query.path.slice(0,240):'/';
    const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,100):'';
    const row=audits[0][0];
    const report=auditJobs.unpack(row);
    if(row?.automation_state)report.state=row.automation_state;
    const schedules=tab==='audit' && automated ? (await db.query('SELECT mode,interval_minutes,next_at FROM seo_audit_schedule ORDER BY mode'))[0] : [];
    const filters=filterAudit(req.query,report);
    if(tab==='audit' && row?.automation_state==='done'){
        Object.assign(filters,await automation.findingPage(row.id,filters));
        filters.sitemap=sitemapFindings(report,filters);
    }
    const sitemapCount=sitemapState[0][0]?.refreshed_at ? sitemapState[0][0].url_count : report.sitemapCount;
    const regionalSeo=tab==='regions'?await require('../services/regionalSeo').report(config,marketConfig,locale,q,req.query.region_page):null;
    const regionalDemand=tab==='regions'?await require('../services/marketDemandReport').seoSuggestions(config,marketConfig,res.locals):null;
    const regionalTarget=Boolean(require('../services/regionalSeo').parse(pagePath));
    const enginesDashboard=tab==='console'?await engines.dashboard(res.locals.publicOrigin):null;
    const consoleLabels={configured:'seoConsoleConfigured',connected:'seoConsoleConnected',disconnected:'seoConsoleDisconnected',unavailable:'seoConsoleUnavailable'};
    const googleLink=tab==='overview'?await connections.status('google',res.locals.publicOrigin):null;
    const consoleLabel=googleLink?.configured?(googleLink.verified?consoleLabels.connected:consoleLabels.configured):consoleLabels.disconnected;
    const auditModeLabels={quick:'seoAuditQuick',full:'seoAuditFull',incremental:'seoAuditIncremental'};
    const auditStateLabels={queued:'seoAuditStateQueued',running:'seoJobRunning',paused:'seoAuditStatePaused',cancelled:'seoAuditStateCancelled',done:'seoAuditStateDone',failed:'seoJobFailed'};
    res.render('admin/seo',{regionalSeo,regionalDemand,regionalTarget,automated,schedules,auditModeLabels,auditStateLabels,enginesDashboard,consoleLabels,consoleLabel,levelLabels:auditJobs.levelLabels,section:'seo',tab,locale,locales:i18n.keys,config,marketConfig,
        global:config.globals.get(locale)||{},target:config.pages.get(locale+':'+pagePath)||{},
        inheritedTarget:settings.page(config,locale,pagePath),template:config.templates.get(locale)||{},
        pagePath,q,categories:categories[0].filter(row=>!q||`${row.name} ${row.slug}`.toLowerCase().includes(q.toLowerCase())),
        countries:countries[0],redirects:redirects[0],history:history[0],lastAudit:audits[0][0],
        sitemapState:sitemapState[0][0],sitemapCount,sitemapRunning:auditJobs.running('sitemap'),siteOrigin:res.locals.publicOrigin,report,filters,runHistory:runHistory[0]});
}
async function regionPolicy(req,res) {
    const open=Number(req.body?.min_open),keep=Number(req.body?.min_keep);
    if(!Number.isSafeInteger(open)||!Number.isSafeInteger(keep)||keep<2||open<=keep||open>1000)
        return res.status(400).send(res.locals.tr('seoRegionThresholdHelp'));
    if(!await require('../services/regionalSeo').installed())return res.sendStatus(503);
    await mutate(res.locals.admin.id,'seo_region_policy',1,'seoManagement',randomUUID(),connection=>
        connection.execute('UPDATE seo_region_policy SET min_open=?,min_keep=?,refreshed_at=NULL WHERE id=1',[open,keep]));
    return res.redirect(303,base+'?tab=regions');
}
async function saveGlobal(req,res) {
    const row=settings.validateGlobal(req.body||{});
    await record(res.locals.admin.id,'global',row.locale,row,'seoManagement',
        res.locals.siteBranding.configured ? ['site_name','social_name','og_image'] : []);
    res.redirect(303,base+'?tab=general&locale='+row.locale);
}
async function savePage(req,res) {
    const row=settings.validatePage(req.body||{});
    await validateTarget(row);
    await record(res.locals.admin.id,'page',row.locale+':'+row.target_path,row);
    res.redirect(303,base+'?tab='+(row.target_path.startsWith('/category/')?'categories':'pages')+'&locale='+row.locale+'&path='+encodeURIComponent(row.target_path));
}
async function saveTemplate(req,res) {
    const row=settings.validateTemplate(req.body||{});
    await record(res.locals.admin.id,'template',row.locale,row);
    res.redirect(303,base+'?tab=templates&locale='+row.locale);
}
async function saveRedirect(req,res) {
    const row=settings.validateRedirect(req.body||{});
    await validateRedirectSource(row);
    await record(res.locals.admin.id,'redirect',row.source_path,row);
    res.redirect(303,base+'?tab=redirects');
}
async function robots(req,res) {
    const path=settings.safePath(req.body?.path);
    if(path==='/' || !['0','1'].includes(req.body?.is_active))fail('seoPathInvalid');
    await mutate(res.locals.admin.id,'seo_robots',0,'seoManagement',randomUUID(),async connection=>{
        const [[before]]=await connection.execute('SELECT * FROM seo_robots_rules WHERE path=? FOR UPDATE',[path]);
        await connection.execute('INSERT INTO seo_robots_rules(path,is_active) VALUES (?,?) ON DUPLICATE KEY UPDATE is_active=VALUES(is_active)',[path,Number(req.body.is_active)]);
        return {before:before||null,after:{path,is_active:Number(req.body.is_active)}};
    });
    settings.invalidate();res.redirect(303,base+'?tab=sitemap');
}
function filterAudit(query,report) {
    const code=Object.hasOwn(auditJobs.severity,query.issue) ? query.issue : '';
    const level=['critical','warning','recommendation'].includes(query.level) ? query.level : '';
    const matches=(report.findings||[]).filter(row=>(!code||row.code===code) && (!level||row.severity===level));
    const limit=50;
    const current=Math.min(Math.max(1,Math.ceil(matches.length/limit)),Math.max(1,Math.floor(Number(query.page)||1)));
    return {matches,rows:matches.slice((current-1)*limit,current*limit),code,level,current,pages:Math.ceil(matches.length/limit),
        requestedPage:Math.max(1,Math.floor(Number(query.page)||1)),
        category:/^[1-9]\d{0,9}$/.test(query.category||'')?Number(query.category):null,
        country:/^[A-Z]{2}$/.test(query.country||'')?query.country:'',language:i18n.valid(query.language)?query.language:''};
}

async function refreshSitemap(req,res) {
    const actor=res.locals.admin.id;
    const queued=await auditJobs.enqueue('sitemap',{origin:res.locals.publicOrigin,actor,onSitemap:async (count,buckets)=>{
        if(count!==null)await require('../routes/seo.routes').primeIndex(res.locals.publicOrigin,buckets);
        await mutate(actor,'seo_sitemap',0,'seoManagement',randomUUID(),async connection=>{
            const [[before]]=await connection.query('SELECT * FROM seo_sitemap_state WHERE id=1 FOR UPDATE');
            if(count===null)await connection.execute('UPDATE seo_sitemap_state SET error_text=? WHERE id=1',['seoJobFailed']);
            else await connection.execute('UPDATE seo_sitemap_state SET refreshed_at=CURRENT_TIMESTAMP(3),url_count=?,error_text=NULL WHERE id=1',[count]);
            return {before,after:{url_count:count}};
        });
    }});
    if(!queued) return res.status(409).send(res.locals.tr('seoJobRunning'));
    return res.redirect(303,base+'?tab=sitemap&queued=1');
}

async function audit(req,res) {
    if(await automation.installed()){
        const id=await automation.enqueue(req.body||{},res.locals.admin.id,res.locals.publicOrigin);
        if(!id)return res.status(409).send(res.locals.tr('seoJobRunning'));
        return res.redirect(303,base+'?tab=audit&run='+id);
    }
    if (req.body?.mode && req.body.mode!=='quick')return res.status(503).send(res.locals.tr('seoMigrationNeeded'));
    const queued=await auditJobs.enqueue('audit',{app:req.app,origin:res.locals.publicOrigin,actor:res.locals.admin.id});
    if(!queued) return res.status(409).send(res.locals.tr('seoJobRunning'));
    return res.redirect(303,base+'?tab=audit');
}

async function auditStatus(req,res) {
    if(!await automation.installed())return res.sendStatus(404);
    const id=Number(req.params.id);
    if(!Number.isSafeInteger(id)||id<1)return res.sendStatus(400);
    const [[row]]=await db.execute("SELECT automation_state AS state,automation_planned AS planned,automation_checked AS checked,automation_started AS started,automation_finished AS finished,JSON_VALUE(findings,'$.critical') AS critical,JSON_VALUE(findings,'$.warning') AS warning,JSON_VALUE(findings,'$.skipped') AS skipped FROM seo_audit_runs WHERE id=?",[id]);
    if(!row?.state)return res.sendStatus(404);
    return res.set('Cache-Control','private, no-store').json(row);
}

async function auditControl(req,res) {
    if(!await automation.installed())return res.sendStatus(503);
    if(!await automation.control(Number(req.params.id),req.body?.action))return res.sendStatus(409);
    return res.redirect(303,base+'?tab=audit&run='+req.params.id);
}

async function auditSchedule(req,res) {
    if(!await automation.installed())return res.sendStatus(503);
    if(!await automation.schedule(req.body||{},res.locals.admin.id))return res.sendStatus(400);
    return res.redirect(303,base+'?tab=audit');
}

function sitemapFindings(report,filters) {
    if(filters.category || filters.country || filters.language)return [];
    return (report.sitemapIssues||[])
        .map(item=>({...item,severity:auditJobs.severity[item.code]}))
        .filter(item=>(!filters.code || item.code===filters.code) && (!filters.level || item.severity===filters.level));
}

async function auditCsv(req,res) {
    const id=/^[1-9]\d{0,15}$/.test(req.query.run ?? '') ? Number(req.query.run) : null;
    const columns=await automation.installed()?',automation_state':'';
    const [[row]]=await db.execute('SELECT id,url_count,findings'+columns+' FROM seo_audit_runs'+
        (id ? ' WHERE id=?' : '')+' ORDER BY id DESC LIMIT 1',id?[id]:[]);
    const report=auditJobs.unpack(row);
    if(report.state!=='done')return res.sendStatus(404);
    const filters=filterAudit(req.query,report);
    const headings=[res.locals.tr('seoTarget'),res.locals.tr('seoAuditFindings'),res.locals.tr('seoSeverity')];
    const cell=value=>'"'+String(value||'').replace(/^[\s]*[=+\-@\t\r]/,"'$&").replace(/"/g,'""')+'"';
    const encode=values=>values.map(cell).join(',')+'\r\n';
    const record=item=>encode([item.path,res.locals.tr(item.code),res.locals.tr(auditJobs.levelLabels[item.severity])]);
    res.set('Cache-Control','private, no-store').attachment('seo-audit-'+row.id+'.csv').type('text/csv');
    if(row.automation_state==='done'){
        async function* output(){
            yield '\ufeff'+encode(headings);
            for(const item of sitemapFindings(report,filters))yield record(item);
            for await(const item of automation.findings(row.id,filters))yield record(item);
        }
        await pipeline(Readable.from(output()),res);
        return;
    }
    return res.send('\ufeff'+encode(headings)+filters.matches.map(record).join(''));
}

async function restore(req,res) {
    const id=Number(req.params.id);
    if(!Number.isSafeInteger(id)||id<1)fail('seoPathInvalid');
    const [[history]]=await db.execute('SELECT kind,target_key,before_json,after_json FROM seo_change_history WHERE id=?',[id]);
    if(!history||!table[history.kind])fail('seoRestoreUnavailable');
    if (!history.before_json) {
        const created=typeof history.after_json==='string'?JSON.parse(history.after_json):history.after_json;
        if(!created)fail('seoRestoreUnavailable');
        await mutate(res.locals.admin.id,'seo_'+history.kind,0,'seoRestore',randomUUID(),async connection=>{
            const before=await readRow(connection,history.kind,created);
            if(!before)fail('seoRestoreUnavailable');
            await connection.execute(`DELETE FROM ${table[history.kind]} WHERE ${where[history.kind]}`,identifiers[history.kind](created));
            await connection.execute('INSERT INTO seo_change_history(actor_id,kind,target_key,before_json,after_json) VALUES (?,?,?,?,NULL)',
                [res.locals.admin.id,history.kind,history.target_key,JSON.stringify(before)]);
            return {before,after:null};
        });
        settings.invalidate();
    } else {
        const prior=typeof history.before_json==='string'?JSON.parse(history.before_json):history.before_json;
        if(history.kind==='redirect') await validateRedirectSource(prior);
        await record(res.locals.admin.id,history.kind,history.target_key,prior,'seoRestore');
    }
    res.redirect(303,base+'?tab=overview');
}
async function submitSitemap(req,res) {
    return queueEngine(req,res,'google','sitemap');
}

async function queueEngine(req,res,provider=req.body.provider,operation=req.body.operation) {
    const status=await engines.enqueue(res.locals.publicOrigin,provider,operation,req.body.target,res.locals.admin.id);
    if(status!==303)return res.status(status).send(res.locals.tr(status===409?'seoConsoleDisconnected':status===429?'seoEngineQueueLimit':'seoPathInvalid'));
    if(operation==='verify')flash(req,'success',res.locals.tr('seoConnectionCheckQueued'));
    return res.redirect(303,base+'?tab=console#seo-connection-'+provider);
}

async function changeEngine(req,res) {
    const {provider,enabled}=req.body;
    if(!['0','1'].includes(enabled))return res.sendStatus(400);
    if(!await engines.set(res.locals.admin.id,provider,enabled==='1',res.locals.publicOrigin))
        return res.status(409).send(res.locals.tr('seoConsoleUnavailable'));
    return res.redirect(303,base+'?tab=console');
}

const connectionReturn=base+'?tab=console';
const connectionPanel=provider=>connectionReturn+'#seo-connection-'+provider;

async function saveConnection(req,res){
    const body=req.body||{};
    const provider=connections.providers.includes(body.provider)?body.provider:null;
    if(!provider)return res.sendStatus(400);
    try{
        await connections.save(res.locals.admin.id,res.locals.publicOrigin,body);
        engines.invalidateSettings();
        flash(req,'success',res.locals.tr('seoConnectionSaved'));
    }catch(error){
        if(![400,409].includes(error.status))throw error;
        flash(req,'error',res.locals.tr(error.message));
    }
    return res.redirect(303,connectionPanel(provider));
}

async function startGoogle(req,res){
    res.set('Referrer-Policy','no-referrer');
    try{
        const destination=await connections.startGoogle(res.locals.admin.id,res.locals.publicOrigin,req.session);
        return res.redirect(303,destination);
    }catch(error){
        if(error.status!==409)throw error;
        flash(req,'error',res.locals.tr(error.message));
        return res.redirect(303,connectionPanel('google'));
    }
}

async function finishGoogle(req,res){
    res.set('Referrer-Policy','no-referrer');
    try{
        await connections.finishGoogle(res.locals.admin.id,res.locals.publicOrigin,req.session,req.query);
        engines.invalidateSettings();
        flash(req,'success',res.locals.tr('seoConnectionCheckQueued'));
    }catch(error){
        if(![400,409].includes(error.status))throw error;
        flash(req,'error',res.locals.tr(error.message));
    }
    return res.redirect(303,connectionPanel('google'));
}

const engineJob=(req,res)=>queueEngine(req,res);
module.exports={regionPolicy,auditStatus,auditControl,auditSchedule,submitSitemap,engineJob,changeEngine,saveConnection,startGoogle,finishGoogle,page,saveGlobal,savePage,saveTemplate,saveRedirect,robots,refreshSitemap,audit,auditCsv,restore};

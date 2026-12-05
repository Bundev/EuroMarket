const { randomUUID } = require('crypto');
const db = require('../config/db');
const settings = require('../services/seoSettings');
const market = require('../services/marketSettings');
const i18n = require('../services/i18n');
const { mutate } = require('../models/admin.model');
const seo = require('../services/seo');

const base='/admin/seo';
const tabs=new Set(['overview','general','pages','categories','regions','templates','sitemap','redirects','audit']);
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
}

async function validateTarget(row) {
    if(row.target_path==='/' || row.target_path==='/search') return;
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
    const marketConfig=await market.read();
    const [categories,countries,redirects,history,audits,sitemapState]=await Promise.all([
        db.query('SELECT id,parent_id,slug,name,is_active FROM categories ORDER BY name'),
        db.query('SELECT c.id,c.code,c.name,c.is_active,COUNT(ci.id) AS cities FROM countries c LEFT JOIN cities ci ON ci.country_id=c.id GROUP BY c.id ORDER BY c.name'),
        db.query('SELECT * FROM seo_redirects ORDER BY created_at DESC LIMIT 100'),
        db.query('SELECT id,kind,target_key,created_at FROM seo_change_history ORDER BY id DESC LIMIT 30'),
        db.query('SELECT id,url_count,findings,created_at FROM seo_audit_runs ORDER BY id DESC LIMIT 1'),
        db.query('SELECT * FROM seo_sitemap_state WHERE id=1')
    ]);
    const pagePath=typeof req.query.path==='string'?req.query.path.slice(0,240):'/';
    const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,100):'';
    const sitemapCount=await countSitemap(config,marketConfig);
    res.render('admin/seo',{section:'seo',tab,locale,locales:i18n.keys,config,marketConfig,
        global:config.globals.get(locale)||{},target:config.pages.get(locale+':'+pagePath)||{},
        inheritedTarget:settings.page(config,locale,pagePath),template:config.templates.get(locale)||{},
        pagePath,q,categories:categories[0].filter(row=>!q||`${row.name} ${row.slug}`.toLowerCase().includes(q.toLowerCase())),
        countries:countries[0],redirects:redirects[0],history:history[0],lastAudit:audits[0][0],
        sitemapState:sitemapState[0][0],sitemapCount,siteOrigin:res.locals.publicOrigin});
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
async function countSitemap(config,marketConfig) {
    const [[{total}]]=await db.query(`SELECT COUNT(*) AS total FROM listings l JOIN users u ON u.id=l.user_id AND u.status='active'
        JOIN countries co ON co.id=l.country_id AND co.is_active=1
        WHERE l.status='active' AND l.moderation_locked=0 AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))`);
    const [categories]=await db.query('SELECT slug FROM categories WHERE is_active=1');
    const visible=categories.filter(row=>!marketConfig.public.every(locale=>settings.page(config,locale,'/category/'+row.slug)?.index_mode==='noindex'));
    return 1+visible.length+Number(total);
}
async function refreshSitemap(req,res) {
    const config=await settings.snapshot({fresh:true}),marketConfig=await market.read();
    const count=await countSitemap(config,marketConfig);
    await mutate(res.locals.admin.id,'seo_sitemap',0,'seoManagement',randomUUID(),async connection=>{
        const [[before]]=await connection.query('SELECT * FROM seo_sitemap_state WHERE id=1 FOR UPDATE');
        await connection.execute('UPDATE seo_sitemap_state SET refreshed_at=CURRENT_TIMESTAMP(3),url_count=?,error_text=NULL WHERE id=1',[count]);
        return {before,after:{url_count:count}};
    });
    res.redirect(303,base+'?tab=sitemap');
}
async function audit(req,res) {
    const config=await settings.snapshot({fresh:true});
    const marketConfig=await market.read();
    const findings=[];
    const add=(path,code)=>{if(findings.length<500)findings.push({path,code})};
    const [categories]=await db.query('SELECT id,slug,name,description FROM categories WHERE is_active=1');
    const [translatedCategories]=await db.query('SELECT category_id,locale FROM category_translations');
    const categoryLocales=new Set(translatedCategories.map(row=>row.category_id+':'+row.locale));
    const categorySlugs=new Set(categories.map(row=>row.slug));
    const titles=new Map();
    for(const [path,defaultTitle] of [['/',res.locals.siteBranding.name],...categories.map(row=>['/category/'+row.slug,row.name])]){
        for(const locale of marketConfig.public){
            const page=settings.page(config,locale,path);
            const title=page?.meta_title||defaultTitle;
            if(!title)add(path,'seoMissingTitle');
            const category=path.startsWith('/category/')?categories.find(row=>'/category/'+row.slug===path):null;
            if(category && locale!=='ru' && !categoryLocales.has(category.id+':'+locale))add(path,'seoMissingTranslation');
            if(!page?.meta_description && (path==='/' ? !config.globals.get(locale)?.meta_description : !category?.description))
                add(path,'seoMissingDescription');
            const key=locale+':'+title;
            if(titles.has(key))add(path,'seoDuplicateTitle');
            else titles.set(key,path);
            if(page?.index_mode==='noindex')add(path,'seoExcludedFromSitemap');
        }
    }
    for(const row of config.redirects.values()) {
        if(row.target_path.startsWith('/category/')){
            if(!categorySlugs.has(row.target_path.split('?')[0].slice(10)))add(row.source_path,'seoBrokenTarget');
        }
    }
    for(const row of config.pages.values()) {
        if(row.target_path.startsWith('/category/') && !categorySlugs.has(row.target_path.slice(10)))
            add(row.target_path,'seoBrokenTarget');
    }
    await db.execute('INSERT INTO seo_audit_runs(actor_id,url_count,findings) VALUES (?,?,?)',
        [res.locals.admin.id,1+categories.length,JSON.stringify(findings)]);
    res.redirect(303,base+'?tab=audit');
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
module.exports={page,saveGlobal,savePage,saveTemplate,saveRedirect,robots,refreshSitemap,audit,restore,countSitemap};

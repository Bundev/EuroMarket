const {randomUUID} = require('node:crypto');
const db = require('../config/db');
const transaction = require('../config/transaction');
const {trail} = require('../services/breadcrumbs');
const {keys} = require('../services/i18n');
const {pages} = require('../services/siteInfoPages');
const model = require('../models/siteCommercial.model');
const ads = require('../services/siteAds');
const input = require('../services/siteCommercialInput');
const publicPage = require('./siteInformation.controller');

const tabs = {
    advertising:{overview:'overview',requests:'siteApplications',advertisers:'siteAdvertisers',campaigns:'siteCampaigns',
        placements:'siteAdPlacements',banners:'siteBanners',rates:'siteRates',statistics:'siteStatistics',settings:'siteCommercialSettings'},
    partners:{overview:'overview',requests:'siteApplications',active:'siteActivePartners',terms:'siteTerms',statistics:'siteStatistics',settings:'siteCommercialSettings'}
};
const titleKeys={advertising:'siteInfoAdvertising',partners:'siteInfoPartners','information-pages':'siteCMS'};
const crumbs = (res,section) => trail({name:res.locals.tr('administration'),path:'/admin',literal:true},
    {name:res.locals.tr(titleKeys[section]),path:'/admin/'+section,literal:true});
const images = async () => (await db.query('SELECT id,alt_text,created_at FROM site_public_images ORDER BY id DESC LIMIT 100'))[0];
const staff = async () => (await db.query("SELECT id,name FROM users WHERE role='admin' AND status='active' ORDER BY name"))[0];
const readList = async (kind,status,q,page) => {
    const args=[kind,status,status,q,q,q,q,q];
    const where=" FROM site_commercial_requests WHERE kind=? AND (?='' OR status=?) AND (?='' OR LOCATE(?,contact_name)>0 OR LOCATE(?,company)>0 OR LOCATE(?,email)>0 OR CAST(id AS CHAR)=?)";
    const [[{total}]]=await db.execute('SELECT COUNT(*) AS total'+where,args);
    const [rows]=await db.execute('SELECT id,company,contact_name,status,created_at'+where+' ORDER BY id DESC LIMIT 30 OFFSET ?',[...args,(page-1)*30]);
    return {rows,total};
};

async function section(req,res) {
    const kind=req.params.kind;
    const tab=input.choice(req.query.tab || 'overview',Object.keys(tabs[kind]));
    const status=input.choice(req.query.status,model.statuses[kind],true) || '';
    const q=input.text(req.query.q,100);
    const page=Math.min(10000,input.id(req.query.page,true) || 1);
    const totals=await model.totals();
    const data={kind,tab,status,q,page,totals,tabs:tabs[kind],available:Boolean(totals),id:null,rows:[],groups:[],places:[],images:[],
        catalog:null,entries:[],detail:null,events:[],assignees:[],campaigns:[],campaign:null,approved:[],total:0};
    if (totals) {
        if (['requests','active','advertisers','terms'].includes(tab)) {
            Object.assign(data,await readList(kind,['active','advertisers','terms'].includes(tab)?'approved':status,q,page));
        }
        if (['overview','statistics'].includes(tab)) {
            [data.groups]=await db.execute('SELECT status,COUNT(*) AS total FROM site_commercial_requests WHERE kind=? GROUP BY status',[kind]);
            if (kind==='advertising' && tab==='statistics') data.entries=await ads.report();
        }
        if (kind==='advertising' && ['placements','rates','settings','campaigns'].includes(tab)) {
            [data.places]=await db.query('SELECT * FROM site_ad_placements ORDER BY code');
        }
        if (kind==='advertising' && ['banners','campaigns'].includes(tab)) data.images=await images();
        if (kind==='advertising' && tab==='campaigns') {
            const target=input.id(req.query.campaign,true);
            [data.campaigns]=await db.query("SELECT id,title,CASE WHEN ends_at<=UTC_TIMESTAMP() AND status IN ('active','scheduled') THEN 'completed' ELSE status END AS status,placement,DATE_FORMAT(starts_at,'%Y-%m-%dT%H:%i') AS starts,DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i') AS ends FROM site_ad_campaigns ORDER BY id DESC LIMIT 100");
            if (target) {
                [[data.campaign]]=await db.execute("SELECT a.*,DATE_FORMAT(starts_at,'%Y-%m-%dT%H:%i') AS starts,DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i') AS ends FROM site_ad_campaigns a WHERE id=?",[target]);
                if (!data.campaign) input.fail(404);
            }
            [data.approved]=await db.query("SELECT id,company FROM site_commercial_requests WHERE kind='advertising' AND status='approved' ORDER BY company,id");
            data.catalog=await model.catalog(res.locals.contentLocale.language);
        }
        if (req.params.id) {
            data.id=input.id(req.params.id);
            [[data.detail]]=await db.execute('SELECT * FROM site_commercial_requests WHERE kind=? AND id=?',[kind,data.id]);
            if (!data.detail) input.fail(404);
            data.detail.details=model.json(data.detail.details);
            [data.events]=await db.execute("SELECT e.*,u.name FROM site_commercial_events e LEFT JOIN users u ON u.id=e.admin_id WHERE e.request_id=? ORDER BY e.id DESC LIMIT 100",[data.id]);
            data.assignees=await staff();
        }
    }
    res.render('admin/site-commercial',{...data, titleKey:titleKeys[kind], pageBreadcrumbs:crumbs(res,kind), issueKey:randomUUID,
        allowed:model.statuses[kind],transitions:model.transitions,placementKeys:publicPage.placementKeys,typeKeys:publicPage.typeKeys,
        campaignStatuses:ads.campaignStatuses,languages:keys,updated:req.query.saved==='1'});
}

async function advance(req,res) {
    const {kind}=req.params;
    const id=input.id(req.params.id), body=req.body;
    await model.advance(res.locals.admin,kind,id,{
        status:input.choice(body.status,model.statuses[kind]),expected:input.choice(body.expected,model.statuses[kind]),
        assigned:input.id(body.assigned,true),terms:input.text(body.terms,5000),note:input.text(body.note,5000),requestKey:input.key(body.request_key)
    });
    res.redirect(303,'/admin/'+kind+'/requests/'+id+'?tab=requests&saved=1');
}

async function savePlacement(req,res) {
    const code=input.choice(req.body.placement,ads.placements);
    const isPricing=req.body.mode==='rates';
    const catalog=await model.catalog();
    const price=isPricing?input.amount(req.body.price):null;
    const currency=isPricing?input.choice(req.body.currency,[...new Set(catalog.countries.map(row=>row.currency))],!price):null;
    await transaction(async connection=>{
        const [[old]]=await connection.execute('SELECT enabled,public_price,currency FROM site_ad_placements WHERE code=? FOR UPDATE',[code]);
        if (isPricing) await connection.execute('UPDATE site_ad_placements SET public_price=?,currency=? WHERE code=?',[price,currency,code]);
        else await connection.execute('UPDATE site_ad_placements SET enabled=? WHERE code=?',[req.body.enabled==='1',code]);
        await model.audit(connection,res.locals.admin,'site_ad_placement',0,old,{code,mode:req.body.mode,price,currency,enabled:req.body.enabled==='1'});
    });
    res.redirect(303,'/admin/advertising?tab='+(isPricing?'rates':'placements')+'&saved=1');
}

async function campaign(req,res) {
    const body=req.body;
    const id=input.id(body.id,true);
    const request=input.id(body.advertiser);
    const image=input.id(body.image);
    const placement=input.choice(body.placement,ads.placements);
    const catalog=await model.catalog();
    const country=input.choice(body.country,catalog.countries.map(row=>row.code),true);
    const city=input.id(body.city,true), category=input.id(body.category,true);
    if (city && !catalog.cities.some(row=>row.id===city && row.code===country) ||
        category && !catalog.categories.some(row=>row.id===category)) input.fail();
    const starts=input.utc(body.starts,true), ends=input.utc(body.ends,true);
    if (starts>=ends) input.fail();
    const status=input.choice(body.status,ads.campaignStatuses);
    const priority=body.priority==='0' ? 0 : input.id(body.priority);
    if (priority>999) input.fail();
    const params=[request,placement,image,input.text(body.title,160,2),input.url(body.destination,true),country,city,category,
        input.choice(body.locale,keys,true),starts,ends,priority,status];
    await transaction(async connection=>{
        const [[advertiser]]=await connection.execute("SELECT id FROM site_commercial_requests WHERE id=? AND kind='advertising' AND status='approved' FOR UPDATE",[request]);
        const [[media]]=await connection.execute('SELECT id FROM site_public_images WHERE id=?',[image]);
        if (!advertiser || !media) input.fail(409);
        const fields=['request_id','placement','image_id','title','destination','country','city_id','category_id','locale','starts_at','ends_at','priority','status'];
        let target=id;
        if (id) {
            const [[previous]]=await connection.execute('SELECT id FROM site_ad_campaigns WHERE id=? FOR UPDATE',[id]);
            if (!previous) input.fail(404);
            await connection.execute('UPDATE site_ad_campaigns SET '+fields.map(field=>field+'=?').join(',')+' WHERE id=?',[...params,id]);
        } else {
            const [row]=await connection.execute('INSERT INTO site_ad_campaigns('+fields.join(',')+') VALUES ('+fields.map(()=>'?').join(',')+')',params);
            target=row.insertId;
        }
        await model.audit(connection,res.locals.admin,'site_ad_campaign',target,null,{placement,status,request,starts,ends});
    });
    res.redirect(303,'/admin/advertising?tab=campaigns&saved=1');
}

const pageKeys=pages.map(page=>page.path.slice(1));
function cmsArgs(req,res) {
    const page=input.choice(req.body?.page || req.query.page || 'about',pageKeys);
    const locale=input.choice(req.body?.locale || req.query.locale || res.locals.contentLocale.language,keys);
    return {page,locale};
}

async function cms(req,res) {
    const {page,locale}=cmsArgs(req,res);
    const [draft,published,history,media]=await Promise.all([
        model.page(page,locale,true),model.page(page,locale),
        model.whenInstalled(async()=>(await db.execute("SELECT r.id,r.state,r.created_at,u.name FROM site_information_revisions r LEFT JOIN users u ON u.id=r.admin_id WHERE r.page=? AND r.locale=? ORDER BY r.id DESC LIMIT 50",[page,locale]))[0],null),
        model.whenInstalled(images,[])
    ]);
    res.render('admin/site-information',{kind:'information-pages',page,locale,pages,keys,history,media,
        draft,published,content:(draft && (!published || draft.id>published.id)?draft:published)?.content || {},
        pageBreadcrumbs:crumbs(res,'information-pages')});
}

async function cmsPreview(req,res) {
    const {page,locale}=cmsArgs(req,res);
    const draft=await model.page(page,locale,true);
    if (!draft) input.fail(404);
    const localeService=require('../services/i18n');
    const brand={siteName:res.locals.siteBranding.name};
    res.locals.contentLocale=localeService.locale(locale);
    res.locals.tr=(key,params)=>localeService.translate(locale,key,{...params,...brand});
    res.locals.brandSlogan=require('../services/siteBranding').slogan(res.locals.siteBranding,locale,res.locals.publicDefault);
    res.locals.siteFooterEnabled=true;
    return publicPage.publicPage(req,res,pages.find(item=>item.path==='/'+page),draft);
}

async function cmsSave(req,res) {
    const {page,locale}=cmsArgs(req,res);
    const body=req.body;
    const mode=input.choice(body.mode,['draft','published']);
    const revision=input.id(body.revision,true);
    const content={title:input.text(body.title,160),body:input.text(body.body,6000),description:input.text(body.description,180),
        seoTitle:input.text(body.seoTitle,160),action:input.text(body.action,100),image:input.id(body.image,true),
        email:input.text(body.email,254),phone:input.text(body.phone,40),address:input.text(body.address,280),showTraffic:body.showTraffic==='1',
        faqs:[],blocks:[]};
    if (content.email || content.phone) input.contact({name:'Admin',email:content.email || 'sample@example.invalid',phone:content.phone});
    for (let index=0;index<4;index++) {
        const heading=input.text(body['heading'+index],140), description=input.text(body['block'+index],1400);
        content.blocks.push({heading,body:description});
        const q=input.text(body['question'+index],200), a=input.text(body['answer'+index],1000);
        if (q || a) {
            if (!q || !a) input.fail();
            content.faqs.push({q,a});
        }
    }
    await model.publish(res.locals.admin,page,locale,mode,content,revision);
    res.redirect(303,'/admin/information-pages?'+new URLSearchParams({page,locale}));
}

const upload = require('multer')({storage:require('multer').memoryStorage(),limits:{files:1,fileSize:2*1024*1024,fields:3,fieldSize:256}}).single('image');
let uploads=0;
async function saveImage(req,res) {
    if (uploads>=4) input.fail(503,'tryLater');
    uploads++;
    try {
        await new Promise((resolve,reject)=>upload(req,res,error=>error?reject(error):resolve()));
        if (!req.file) input.fail();
        const {fileTypeFromBuffer}=await import('file-type');
        const type=await fileTypeFromBuffer(req.file.buffer);
        if (!['image/jpeg','image/png','image/webp'].includes(type?.mime) || type.mime!==req.file.mimetype) input.fail();
        const alt=input.text(req.body.alt,160,1);
        const bytes=await require('../services/listingImages').encode(req.file.buffer);
        await transaction(async connection=>{
            const [row]=await connection.execute('INSERT INTO site_public_images(bytes,alt_text) VALUES (?,?)',[bytes,alt]);
            await model.audit(connection,res.locals.admin,'site_image_upload',row.insertId);
        });
    } catch(error) {
        if (error.name==='MulterError') input.fail(400,'supportFiles');
        throw error;
    } finally {uploads--;}
    res.json({redirect:req.body.return_to==='information-pages'?'/admin/information-pages':'/admin/advertising?tab=banners'});
}

async function report(req,res) {
    const format=input.choice(req.params.format,['csv','xlsx']);
    const tr=res.locals.tr;
    const rows=await ads.report();
    return require('../services/analyticsExport').send(res,format,'advertising','Advertising',[
        [tr('listingCreatedAt'),tr('siteCampaigns'),tr('siteAdPlacements'),tr('country'),tr('category'),tr('siteImpressions'),tr('siteClicks'),'CTR'],
        ...rows.map(row=>[row.day,row.title,tr(publicPage.placementKeys[row.placement]),row.country,row.category,row.impressions,row.clicks,row.ctr])
    ]);
}

module.exports={section,advance,savePlacement,campaign,cms,cmsSave,cmsPreview,saveImage,report};

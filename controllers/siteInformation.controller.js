const {randomUUID} = require('node:crypto');
const db = require('../config/db');
const seo = require('../services/seo');
const i18n = require('../services/i18n');
const {trail} = require('../services/breadcrumbs');
const support = require('../models/support.model');
const model = require('../models/siteCommercial.model');
const input = require('../services/siteCommercialInput');

const typeKeys = {shop:'sitePartnerShop',company:'sitePartnerCompany',creator:'sitePartnerCreator',agency:'sitePartnerAgency',delivery:'sitePartnerDelivery',technology:'sitePartnerTechnology'};
const placementKeys = {home:'home',category:'categories',search:'search',listing:'publicListings'};
const blocks = {
    about:[['siteMission','siteMissionText','flag'],['siteBuyers','siteBuyersText','purchases'],['siteSellers','siteSellersText','listings'],['siteSafety','siteSafetyText','administration']],
    advertising:[['siteAdBenefit','siteAdBenefitText','flag'],['siteAdGeo','siteAdGeoText','tree']],
    partners:[['sitePartnerBenefits','sitePartnerBenefitsText','following'],['sitePartnerSteps','sitePartnerStepsText','listings']]
};
const faqs = {
    advertising:[['siteAdFAQApproval','siteAdFAQApprovalText'],['siteAdFAQCost','siteAdFAQCostText']],
    partners:[['sitePartnerFAQProcess','sitePartnerFAQProcessText'],['sitePartnerFAQReferral','sitePartnerFAQReferralText']]
};

async function publicPage(req,res,page,draft) {
    const kind=page.path.slice(1), tr=res.locals.tr;
    if (kind==='contacts' && !draft && !res.locals.user) req.session.supportGuest ||= require('node:crypto').randomBytes(32).toString('hex');
    const row=draft || await model.page(kind,res.locals.contentLocale.language);
    const content=row?.content || {};
    const title=content.title || tr(page.title);
    const description=content.body || tr(page.body);
    res.locals.pageBreadcrumbs=trail({name:title,path:page.path,literal:true});
    const available=await model.whenInstalled(async()=>{
        await db.query('SELECT id FROM site_commercial_requests LIMIT 0');
        return true;
    },false);
    let contact={}, stats=null, placements=[], submissions=[];
    if (res.locals.user && kind!=='about' && req.path.startsWith('/admin/')===false) {
        [[contact]]=await db.execute('SELECT name,email,phone FROM users WHERE id=?',[res.locals.user.id]);
        if (available && ['advertising','partners'].includes(kind)) {
            [submissions]=await db.execute('SELECT id,status FROM site_commercial_requests WHERE user_id=? AND kind=? ORDER BY id DESC LIMIT 10',[res.locals.user.id,kind]);
        }
    }
    if (kind==='about') {
        [[stats]]=await db.query("SELECT (SELECT COUNT(*) FROM users WHERE status='active') AS users, "+
            "(SELECT COUNT(*) FROM listings l JOIN countries c ON c.id=l.country_id AND c.is_active=1 "+
            "JOIN users u ON u.id=l.user_id AND u.status='active' WHERE l.status='active' AND l.moderation_locked=0 "+
            "AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))) AS listings");
    }
    if (available && kind==='advertising') {
        [placements]=await db.query('SELECT code,public_price,currency FROM site_ad_placements WHERE enabled=1 ORDER BY code');
        if (content.showTraffic) stats=await model.whenInstalled(async()=>{
            const [[result]]=await db.query("SELECT SUM(entries) AS visits FROM site_traffic_hourly WHERE dimension='total' "+
                "AND bucket>=UTC_DATE()-INTERVAL 30 DAY AND bucket<UTC_DATE()");
            const [audience]=await db.query("SELECT v.label AS code,SUM(v.entries) AS visits FROM site_traffic_hourly v "+
                "JOIN countries c ON c.code=CONVERT(v.label USING utf8mb4) COLLATE utf8mb4_bin AND c.is_active=1 WHERE dimension='country' "+
                "AND bucket>=UTC_DATE()-INTERVAL 30 DAY AND bucket<UTC_DATE() GROUP BY v.label HAVING SUM(v.entries)>=20 "+
                "ORDER BY visits DESC LIMIT 10");
            return {...result,audience};
        },null);
    }
    if (!res.locals.user && available && ['advertising','partners'].includes(kind)) {
        const ids=req.session.siteInfoGuestRequests?.[kind] || [];
        if (ids.length) [submissions]=await db.query('SELECT id,status FROM site_commercial_requests WHERE user_id IS NULL AND kind=? AND id IN (?) ORDER BY id DESC',[kind,ids]);
    }
    const receipt=req.session.siteInfoReceipt?.kind===kind?req.session.siteInfoReceipt.id:null;
    const error=req.session.siteInfoError?.kind===kind?req.session.siteInfoError.key:null;
    if (receipt) delete req.session.siteInfoReceipt;
    if (error) delete req.session.siteInfoError;
    seo.apply(res,{path:page.path,title:content.seoTitle || title+' — '+res.locals.siteBranding.name,
        description:seo.plain(content.description || description),indexable:!draft,languages:i18n.keys,
        image:content.image?'/site-info/image/'+content.image:null});
    res.set('Cache-Control','private, no-store');
    res.render('pages/site-info',{infoPage:page,kind,content,title,description,available,contact:contact || {},stats,placements,
        blocks:(blocks[kind] || []).map(([heading,body,icon],index)=>({
            heading:content.blocks?.[index]?.heading || tr(heading),body:content.blocks?.[index]?.body || tr(body),icon
        })),
        faqs:content.faqs?.length?content.faqs:(faqs[kind]||[]).map(([q,a])=>({q:tr(q),a:tr(a)})),
        catalog:['advertising','partners'].includes(kind)?await model.catalog(res.locals.contentLocale.language):null,
        receipt,error,submissions,preview:Boolean(draft),formKey:randomUUID(),typeKeys,placementKeys,
        contactCategories:support.contactCategories,requireSupportLabel:category=>require('../services/supportLabels')('category',category)});
}

function many(raw,available) {
    if (!raw) return [];
    const list=Array.isArray(raw)?raw:[raw];
    if (list.length>20) input.fail();
    return [...new Set(list.map(value=>input.id(value)))].map(id=>{
        const item=available.find(option=>option.id===id);
        if (!item) input.fail();
        return {id,name:item.name};
    });
}

function sendApplication(kind) {
    return async (req,res)=>{
        try {
            const body=req.body || {};
            if (body.honeypot || res.locals.accountRestriction) input.fail();
            const catalog=await model.catalog(res.locals.contentLocale.language);
            const country=input.choice(body.country,catalog.countries.map(row=>row.code));
            const company=input.text(body.company,150,kind==='advertising'?2:0);
            const data={country,website:input.url(body.website),message:input.text(body.message,5000,10)};
            if (kind==='advertising') {
                const [places]=await db.query('SELECT code FROM site_ad_placements WHERE enabled=1');
                data.format=input.choice(body.format,places.map(row=>row.code),true);
                data.cities=many(body.cities,catalog.cities.filter(row=>row.code===country));
                data.categories=many(body.categories,catalog.categories);
                data.start=body.start?input.utc(body.start).toISOString().slice(0,10):null;
                data.duration=input.id(body.duration,true);
                if (data.duration>365) input.fail();
                data.budget=input.amount(body.budget);
                data.currency=input.choice(body.currency,[...new Set(catalog.countries.map(row=>row.currency))],!data.budget);
            } else {
                data.type=input.choice(body.type,Object.keys(typeKeys));
                data.social=input.url(body.social);
            }
            const id=await model.submit(kind,req.session.user?.id || null,input.key(body.request_key),input.contact(body),company,data);
            req.session.siteInfoReceipt={kind,id};
            if (!req.session.user) {
                const requests=req.session.siteInfoGuestRequests ||= {};
                requests[kind]=[...new Set([id,...(requests[kind] || [])])].slice(0,10);
            }
        } catch(error) {
            if (!error.key && error.code!=='ER_NO_SUCH_TABLE') throw error;
            req.session.siteInfoError={kind,key:error.key || 'brandMigrationNeeded'};
        }
        res.redirect(303,res.locals.localPath('/'+kind));
    };
}
module.exports={publicPage,sendApplication,typeKeys,placementKeys};

const engines=require('./searchEngineIntegrations');
const http=require('./searchEngineHttp');
const visits=require('./siteVisits');
const db=require('../config/db');

const events=new Map([
    ['view_item','listing_view'],['search','catalog_search'],['add_to_wishlist','favorite_add'],['sign_up','sign_up'],
    ['listing_published','listing_published'],['contact_seller','contact_seller'],['deal_completed','deal_completed']
]);
let active=0;

function browserId(req){
    if(!visits.optedIn(req))return null;
    return /(?:^|;\s*)avizo_ga4_consent=v1\.([a-f0-9]{32})(?=;|$)/.exec(req.get('Cookie')||'')?.[1]||null;
}

async function available(origin){
    return engines.configured('ga4',origin)&&Boolean((await engines.settings().catch(()=>({}))).ga4);
}

function eligible(req){
    return Boolean(req.res&&engines.configured('ga4',req.res.locals.publicOrigin)&&browserId(req)&&
        !req.internalSeoAudit&&req.session?.user?.role!=='admin'&&!visits.isBot(req.get('User-Agent')));
}

async function send(req,event,fixture){
    if(!events.has(event)||active>=4)return false;
    const origin=req.res?.locals.publicOrigin;
    const mock=process.env.NODE_ENV==='test'&&fixture?.transport?fixture:null;
    if(!(mock||eligible(req))||!browserId(req)||(!mock&&!await available(origin))||active>=4)return false;
    const {id,secret}=mock||{id:process.env.SEO_GA4_MEASUREMENT_ID,secret:process.env.SEO_GA4_API_SECRET};
    const endpoint='https://www.google-analytics.com/mp/collect?'+new URLSearchParams({measurement_id:id,api_secret:secret});
    active++;
    try{
        await http.request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},discardResult:true,transport:mock?.transport,
            body:JSON.stringify({client_id:browserId(req),
                consent:{ad_user_data:'DENIED',ad_personalization:'DENIED'},events:[{name:events.get(event)}]})});
        return true;
    }finally{active--;}
}

function record(req,event){
    if(eligible(req))void send(req,event).catch(()=>{ /* Optional measurements never delay a customer request. */ });
}

function afterResponse(req,res,event){
    if(eligible(req))res.once('finish',()=>{if(res.statusCode===200)record(req,event);});
}

function contact(req,conversationId){
    const seen=req.session.ga4Contacts||[];
    if(seen.includes(conversationId))return;
    req.session.ga4Contacts=[...seen.slice(-49),conversationId];
    record(req,'contact_seller');
}

function watchPublication(req,listingId){
    if(!eligible(req))return;
    const pending=req.session.ga4Publications||{};
    pending[listingId]=Date.now()+14*86400000;
    req.session.ga4Publications=Object.fromEntries(Object.entries(pending).slice(-20));
}

async function observePublications(req){
    if(!req.session?.ga4Publications)return;
    if(!browserId(req)){delete req.session.ga4Publications;return;}
    const ids=Object.entries(req.session.ga4Publications).filter(([,expires])=>expires>Date.now()).map(([id])=>Number(id));
    if(!ids.length){delete req.session.ga4Publications;return;}
    if(!eligible(req)||!await available(req.res.locals.publicOrigin))return;
    const [rows]=await db.query("SELECT l.id,l.status, l.status='active' AND l.moderation_locked=0 AND c.is_active=1 "+
        "AND u.status='active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AS visible "+
        "FROM listings l JOIN countries c ON c.id=l.country_id JOIN users u ON u.id=l.user_id WHERE l.user_id=? AND l.id IN (?)",
        [req.session.user.id,ids]);
    req.session.ga4Publications=Object.fromEntries(rows.filter(row=>row.status==='pending_review')
        .map(row=>[row.id,req.session.ga4Publications[row.id]]));
    for(const row of rows)if(row.visible)record(req,'listing_published');
}

module.exports={available,browserId,eligible,record,send,afterResponse,contact,watchPublication,observePublications};

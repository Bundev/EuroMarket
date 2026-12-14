const db=require('../config/db');
const visits=require('./siteVisits');
const {createCache}=require('./publicCache');
const log=require('./logError');

const actions=['favorite','registration','contact','publication','completed'];
const schema=createCache('organic conversion schema',{limit:1,ttl:15000});
let active=0;

function installed(){
    return schema.get('actions',async()=>{
        const [[row]]=await db.query("SELECT COUNT(*) AS n FROM information_schema.TABLES "+
            "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='seo_organic_actions'");
        return Number(row.n)===1;
    });
}

function eligible(req){
    return !req.internalSeoAudit&&(process.env.NODE_ENV!=='test'||process.env.ANALYTICS_TEST_TRACKING==='1')&&
        req.session?.user?.role!=='admin'&&req.res?.locals.user?.role!=='admin'&&
        !visits.isBot(req.get('User-Agent'))&&Boolean(visits.identity(req));
}

async function record(req,action){
    if(!actions.includes(action)||!eligible(req)||!await installed())return false;
    const identity=visits.identity(req);
    const [result]=await db.execute("INSERT IGNORE INTO seo_organic_actions(visit_id,action,attribution,first_at) "+
        "SELECT v.id,?,IF(? AND v.id=p.visit_id AND v.last_seen>=UTC_TIMESTAMP(3)-INTERVAL 30 MINUTE,'direct','assisted'),UTC_TIMESTAMP(3) "+
        "FROM site_visits v LEFT JOIN site_presence p ON p.visitor_hash=v.visitor_hash "+
        "WHERE v.visitor_hash=? AND v.source='search' AND v.last_seen>=UTC_TIMESTAMP(3)-INTERVAL 24 HOUR "+
        "ORDER BY v.last_seen DESC,v.id DESC LIMIT 1",[action,action!=='publication',identity]);
    return result.affectedRows===1;
}

function observe(req,action){
    if(!eligible(req)||active>=4)return;
    active++;
    void record(req,action).catch(error=>log('SEO_ORGANIC_ATTRIBUTION',error)).finally(()=>{active--;});
}

async function report(){
    if(!await installed())return null;
    const [rows]=await db.query("SELECT action,attribution,COUNT(*) AS n FROM seo_organic_actions "+
        "WHERE first_at>=UTC_DATE()-INTERVAL 28 DAY AND first_at<UTC_DATE() GROUP BY action,attribution");
    return actions.map(action=>({action,direct:Number(rows.find(row=>row.action===action&&row.attribution==='direct')?.n||0),
        assisted:Number(rows.find(row=>row.action===action&&row.attribution==='assisted')?.n||0)}));
}

async function prune(){
    if(await installed())await db.query('DELETE FROM seo_organic_actions WHERE first_at<UTC_TIMESTAMP(3)-INTERVAL 30 DAY LIMIT 1000');
}

function watchPublication(req,id){
    if(!eligible(req))return;
    const pending={...req.session.organicPublications,[id]:Date.now()+24*3600000};
    req.session.organicPublications=Object.fromEntries(Object.entries(pending).slice(-20));
}

function observePublications(req,listings){
    const pending=req.session?.organicPublications;
    if(!pending)return;
    if(!eligible(req)){delete req.session.organicPublications;return;}
    for(const [id,expires] of Object.entries(pending))if(expires<Date.now())delete pending[id];
    for(const listing of listings){
        if(!pending[listing.id]||listing.status==='pending_review')continue;
        delete pending[listing.id];
        if(listing.status==='active'&&!listing.expired&&!listing.moderation_locked&&listing.country_active)
            observe(req,'publication');
    }
}

module.exports={eligible,observe,record,report,prune,watchPublication,observePublications};

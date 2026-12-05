const db=require('../config/db');
const { enabled }=require('../services/sellerConversion');
const { dayMs }=require('./catalogAnalytics.model');

const cache=new Map();
const sources={direct:'visitDirect',search:'visitSearchSource',social:'visitSocial',campaign:'visitCampaign',
    referral:'registrationReferral',other:'visitReferral'};
const devices={desktop:'visitDesktop',mobile:'visitMobile',tablet:'visitTablet',unknown:'visitUnknownDevice'};
const metrics=['visitors','registered','started','drafts','submitted','published','mature','seconds','second','returned7','returned30','messaged','dealt'];
const funnel=['visitors','clicked','authenticated','started','filled','photos','submitted','published'];
const stages=['category','location','content','price','attributes','photos','preview','submit'];
const outcomes=['incomplete','saved','invalid','waiting','rejected'];

function filters(q) {
    const integer=(key,max)=>typeof q[key]==='string'&&/^[1-9]\d{0,9}$/.test(q[key])&&Number(q[key])<=max?Number(q[key]):null;
    return {window:integer('seller_window',90)||30,country:typeof q.seller_country==='string'&&/^[A-Z]{2}$/.test(q.seller_country)?q.seller_country:'',
        city:integer('seller_city',4294967295),category:integer('seller_category',4294967295),
        source:typeof q.seller_source==='string'&&Object.hasOwn(sources,q.seller_source)?q.seller_source:'',
        device:typeof q.seller_device==='string'&&Object.hasOwn(devices,q.seller_device)?q.seller_device:''};
}

function parameters(scope) {
    return new URLSearchParams(Object.entries({seller_window:scope.window,seller_country:scope.country,seller_city:scope.city,
        seller_category:scope.category,seller_source:scope.source,seller_device:scope.device}).filter(([,value])=>value!=null&&value!==''));
}

const sum=name=>'SUM('+name+') AS '+name;
const allCounts=[...new Set([...metrics,...funnel])];
const firstKey=(table,field)=>'SELECT '+field+' FROM '+table+' WHERE visitor_hash=v.visitor_hash ORDER BY started_at,id LIMIT 1';
const utc=field=>"TIMESTAMPADD(MICROSECOND,CAST(UNIX_TIMESTAMP("+field+")*1000000 AS SIGNED),CAST('1970-01-01 00:00:00' AS DATETIME(6)))";
const windowed=(field,seconds=false)=>field+' BETWEEN '+(seconds?'DATE_SUB(c.first_seen,INTERVAL MICROSECOND(c.first_seen) MICROSECOND)':'c.first_seen')+' AND c.observed_until';
const reached=(field,extra='',seconds=false)=>'EXISTS(SELECT 1 FROM listings l WHERE l.user_id=c.user_id AND '+windowed(field,seconds)+extra+')';

async function query(period,scope) {
    const window=scope.window;
    const nums=[period.previous||period.start,period.end];
    const select=[];
    if(scope.country){select.push('country=?');nums.push(scope.country);}
    if(scope.device){select.push('device=?');nums.push(scope.device);}
    if(scope.source){select.push('traffic=?');nums.push(scope.source);}
    const filterRows=select.length?' WHERE '+select.join(' AND '):'';
    const destination=[];
    if(scope.city){destination.push('p.city_id=?');nums.push(scope.city);}
    if(scope.category){destination.push('p.category_id=?');nums.push(scope.category);}
    const selectedListing=destination.length?' AND '+destination.join(' AND '):'';
    const stepFields=['click','start','content','price','attributes','error'];
    const fields=allCounts.map(sum);
    for(let i=1;i<funnel.length;i++){
        const before=funnel[i-1],after=funnel[i],later=funnel.slice(i).join(' OR ');
        fields.push('SUM('+before+' AND '+after+') AS transition_'+i,
            'SUM(NOT '+before+' AND '+after+') AS bypass_'+i,
            'SUM(mature AND NOT actually_published AND '+before+' AND NOT ('+later+')) AS loss_'+i);
    }
    for(const stage of ['start',...stages])for(const outcome of outcomes){
        fields.push("SUM(drop_step='"+stage+"' AND drop_outcome='"+outcome+"') AS drop_"+stage+'_'+outcome);
    }
    const [rows]=await db.query(
        "WITH linked AS (SELECT l.visitor_hash,l.user_id,l.linked_at,MAX(GREATEST(v.last_seen,COALESCE(s.last_seen,v.last_seen))) OVER(PARTITION BY l.user_id) AS user_last_seen,ROW_NUMBER() OVER(PARTITION BY l.user_id ORDER BY v.first_seen,l.visitor_hash) AS rn"+
        " FROM seller_visitor_links l JOIN site_visitors v USING(visitor_hash) LEFT JOIN site_presence s ON s.visitor_hash=v.visitor_hash JOIN users u ON u.id=l.user_id AND u.role='user'"+
        " AND u.email NOT LIKE '%.invalid' AND u.email NOT LIKE '%.test'),"+
        " origin AS (SELECT v.visitor_hash,v.first_seen,GREATEST(v.last_seen,COALESCE(a.user_last_seen,v.last_seen),COALESCE(presence.last_seen,v.last_seen)) AS last_seen,a.user_id,a.linked_at,"+
        " DATE_ADD(v.first_seen,INTERVAL "+window+" DAY) AS deadline,"+
        " LEAST(UTC_TIMESTAMP(3),DATE_ADD(v.first_seen,INTERVAL "+window+" DAY)) AS observed_until,"+
        " ("+firstKey('site_visits','id')+") AS visit_id"+
        " FROM site_visitors v LEFT JOIN linked a USING(visitor_hash) LEFT JOIN site_presence presence ON presence.visitor_hash=v.visitor_hash WHERE v.seller_analytics_excluded=0 AND (a.rn IS NULL OR a.rn=1) AND v.first_seen>=? AND v.first_seen<?),"+
        " profiles AS (SELECT o.*,"+utc('u.created_at')+" AS registered_at,sv.country,COALESCE(sv.device,'unknown') AS device,sv.locale,"+
        " CASE WHEN ra.first_source IN ('google','bing') THEN 'search'"+
        " WHEN ra.first_source IN ('facebook','instagram','telegram','tiktok') THEN 'social'"+
        " WHEN ra.first_source IN ('referral','campaign','other') THEN ra.first_source"+
        " WHEN sv.source='referral' THEN 'other' ELSE COALESCE(sv.source,'direct') END AS traffic"+
        " FROM origin o LEFT JOIN site_visits sv ON sv.id=o.visit_id LEFT JOIN users u ON u.id=o.user_id"+
        " LEFT JOIN registration_attributions ra ON ra.user_id=o.user_id),"+
        " cohort AS (SELECT * FROM profiles"+filterRows+"),"+
        " cookies AS (SELECT visitor_hash AS cohort_hash,visitor_hash AS event_hash FROM cohort WHERE user_id IS NULL"+
        " UNION ALL SELECT c.visitor_hash,l.visitor_hash FROM cohort c JOIN seller_visitor_links l ON l.user_id=c.user_id),"+
        " steps AS (SELECT x.cohort_hash,e.step,MIN(e.first_at) AS at,MAX(LEAST(e.last_at,c.observed_until)) AS latest"+
        " FROM cookies x JOIN cohort c ON c.visitor_hash=x.cohort_hash JOIN seller_editor_steps e ON e.visitor_hash=x.event_hash"+
        " WHERE e.first_at BETWEEN c.first_seen AND c.observed_until GROUP BY x.cohort_hash,e.step),"+
        " ranked_steps AS (SELECT s.*,ROW_NUMBER() OVER(PARTITION BY cohort_hash ORDER BY latest DESC,"+
        " FIELD(step,'start','category','location','content','price','attributes','photos','preview','submit') DESC) AS rn"+
        " FROM steps s WHERE step NOT IN ('click','error')),"+
        " flags AS (SELECT cohort_hash,"+stepFields.map(key=>"MAX(step='"+key+"') AS f_"+key).join(',')+
        " FROM steps GROUP BY cohort_hash),"+
        " publication AS (SELECT l.user_id,l.published_at,l.country_id,l.city_id,l.category_id,"+
        " ROW_NUMBER() OVER(PARTITION BY l.user_id ORDER BY l.published_at,l.id) AS rn"+
        " FROM cohort c JOIN listings l ON l.user_id=c.user_id WHERE l.published_at IS NOT NULL),"+
        " evidence AS (SELECT c.*,p.city_id AS listing_city,p.country_id AS listing_country,p.category_id AS listing_category,"+
        " p.published_at, q.published_at AS second_at, s.step AS last_step,s.latest,"+
        " 1 AS visitors, COALESCE("+windowed('c.registered_at',true)+",0) AS registered,"+
        " COALESCE("+windowed('c.linked_at')+",0) AS authenticated,COALESCE(f.f_click,0) AS clicked,"+
            reached(utc('l.created_at'),'',true)+" AS drafts,"+
        " COALESCE((SELECT MIN(COALESCE(l.review_submitted_at,l.published_at)) FROM listings l WHERE l.user_id=c.user_id) BETWEEN c.first_seen AND c.observed_until,0) AS submitted,"+
        " ("+reached('l.review_decided_at'," AND l.review_outcome='rejected'")+
        " OR EXISTS(SELECT 1 FROM listings rl JOIN admin_logs al ON al.target_id=rl.id WHERE rl.user_id=c.user_id"+
        " AND al.action LIKE 'listing!_review!_reject!_v%' ESCAPE '!' AND "+windowed(utc('al.created_at'),true)+")) AS rejected,"+
        " (COALESCE(f.f_content,0) OR COALESCE(f.f_price,0) OR COALESCE(f.f_attributes,0)) AS filled,"+
        " COALESCE(f.f_start,0) AS editor_started,COALESCE(f.f_error,0) AS invalid,"+
        " EXISTS(SELECT 1 FROM listings l JOIN listing_images li ON li.listing_id=l.id WHERE l.user_id=c.user_id AND "+windowed(utc('li.created_at'),true)+") AS photos,"+
        " COALESCE(("+windowed('p.published_at')+selectedListing+"),0) AS published,"+
        " COALESCE("+windowed('p.published_at')+",0) AS actually_published,"+
        " c.deadline<=UTC_TIMESTAMP(3) AS mature"+
        " FROM cohort c LEFT JOIN publication p ON p.user_id=c.user_id AND p.rn=1"+
        " LEFT JOIN publication q ON q.user_id=c.user_id AND q.rn=2"+
        " LEFT JOIN ranked_steps s ON s.cohort_hash=c.visitor_hash AND s.rn=1 LEFT JOIN flags f ON f.cohort_hash=c.visitor_hash),"+
        " counted AS (SELECT e.*, (editor_started OR drafts) AS started,"+
        " IF(published,TIMESTAMPDIFF(SECOND,first_seen,published_at),0) AS seconds,"+
        " COALESCE(published AND second_at<=UTC_TIMESTAMP(3) AND second_at<=DATE_ADD(published_at,INTERVAL "+window+" DAY),0) AS second,"+
        retention('returned7',7)+','+retention('returned30',30)+','+
        " (published AND EXISTS(SELECT 1 FROM conversations cv JOIN messages m ON m.conversation_id=cv.id AND m.sender_id=cv.buyer_id"+
        " WHERE cv.seller_id=e.user_id AND m.created_at BETWEEN e.published_at AND DATE_ADD(e.published_at,INTERVAL "+window+" DAY))) AS messaged,"+
        " (published AND EXISTS(SELECT 1 FROM deals d WHERE d.seller_id=e.user_id AND d.status='completed'"+
        " AND "+utc('d.completed_at')+" BETWEEN e.published_at AND DATE_ADD(e.published_at,INTERVAL "+window+" DAY))) AS dealt,"+
        " CASE WHEN mature AND NOT actually_published AND GREATEST(COALESCE(latest,first_seen),last_seen)<UTC_TIMESTAMP(3)-INTERVAL 1 DAY"+
        " AND (last_step IS NOT NULL OR drafts OR submitted OR rejected) THEN IF(submitted OR rejected,'submit',COALESCE(last_step,'start')) ELSE '' END AS drop_step,"+
        " CASE WHEN rejected THEN 'rejected' WHEN submitted THEN 'waiting' WHEN invalid THEN 'invalid' WHEN drafts THEN 'saved' ELSE 'incomplete' END AS drop_outcome"+
        " FROM evidence e)"+
        " SELECT DATE_FORMAT(first_seen,'%Y-%m-%d') AS day,country,device,locale,traffic,"+
        " IF(published,listing_country,NULL) AS listing_country,IF(published,listing_city,NULL) AS listing_city,"+
        " IF(published,listing_category,NULL) AS listing_category,"+fields.join(',')+
        " FROM counted GROUP BY day,country,device,locale,traffic,IF(published,listing_country,NULL),IF(published,listing_city,NULL),IF(published,listing_category,NULL)",nums);
    return rows;
}

function retention(label,days) {
    return " (published AND EXISTS(SELECT 1 FROM seller_visitor_links al JOIN site_visits av ON av.visitor_hash=al.visitor_hash"+
        " WHERE al.user_id=e.user_id AND av.started_at>=DATE_ADD(DATE(e.published_at),INTERVAL "+days+" DAY)"+
        " AND av.started_at<DATE_ADD(DATE(e.published_at),INTERVAL "+(days+1)+" DAY))) AS "+label;
}

function totals(rows) {
    const keys=[...allCounts,...funnel.slice(1).flatMap((_,i)=>['transition_'+(i+1),'bypass_'+(i+1),'loss_'+(i+1)]),
        ...['start',...stages].flatMap(stage=>outcomes.map(outcome=>'drop_'+stage+'_'+outcome))];
    const data=Object.fromEntries(keys.map(key=>[key,0]));
    for(const row of rows)for(const key of keys)data[key]+=Number(row[key]||0);
    return {...data,rate:data.visitors?data.published/data.visitors:null,average:data.published?data.seconds/data.published:null};
}

function rank(rows,key,onlySellers=false) {
    const values=new Map();
    for(const row of rows) {
        const count=Number(row.published), name=row[key];
        if(onlySellers&&!count)continue;
        const id=name==null?'':String(name);
        const entry=values.get(id)||{id,visitors:0,sellers:0};
        entry.visitors+=Number(row.visitors);
        entry.sellers+=count;
        values.set(id,entry);
    }
    return [...values.values()].sort((a,b)=>b.sellers-a.sellers||b.visitors-a.visitors||a.id.localeCompare(b.id));
}

async function load(period,scope) {
    const [rows,[countries],[cities],[categories]]=await Promise.all([
        query(period,scope),db.query('SELECT id,code,name FROM countries ORDER BY name'),
        db.query('SELECT id,country_id,name FROM cities ORDER BY name'),
        db.query('SELECT id,name FROM categories ORDER BY name')
    ]);
    const current=rows.filter(row=>row.day>=period.start);
    const previous=period.previous?totals(rows.filter(row=>row.day<period.start)):null;
    const byDay=new Map();
    for(const row of current){
        const day=byDay.get(row.day)||{day:row.day,visitors:0,published:0};
        day.visitors+=Number(row.visitors);
        day.published+=Number(row.published);
        byDay.set(row.day,day);
    }
    const series=[];
    for(let at=Date.parse(period.start);at<Date.parse(period.end);at+=dayMs){
        const day=new Date(at).toISOString().slice(0,10);
        series.push(byDay.get(day)||{day,visitors:0,published:0});
    }
    const segments=Object.fromEntries(['traffic','country','device','locale','listing_country','listing_city','listing_category']
        .map(key=>[key,rank(current,key,key.startsWith('listing_'))]));
    return {metrics:totals(current),previous,series,segments,countries,cities,categories,scope};
}

async function report(period,scope) {
    if(!await enabled())return null;
    const key=[period.start,period.end,period.previous,parameters(scope)].join(':');
    const hit=cache.get(key);
    if(hit?.until>Date.now())return hit.promise;
    if(cache.size>=24)cache.clear();
    const promise=load(period,scope).catch(error=>{cache.delete(key);throw error;});
    cache.set(key,{until:Date.now()+30000,promise});
    return promise;
}

function invalidate() {cache.clear();}

module.exports={filters,parameters,report,invalidate,sources,devices,funnel,stages,outcomes};

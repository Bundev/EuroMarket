const db=require('../config/db');
const visits=require('../services/siteVisits');
const dayMs=86400000;
const dateKey=value=>new Date(value).toISOString().slice(0,10);
const reportCache=require('../services/publicCache').createCache('site visits reports',{limit:30,ttl:30000});
const runReport=require('../services/overviewAdmission');

function parsePeriod(query,now=Date.now()) {
    const choice=query.period||query.visit_period||'7';
    const today=Math.floor(now/dayMs)*dayMs;
    let start,end=today+dayMs;
    if(choice==='today'||choice==='1')start=today;
    else if(choice==='yesterday'){start=today-dayMs;end=today;}
    else if(['7','30','90'].includes(choice))start=end-Number(choice)*dayMs;
    else if(choice==='month')start=Date.UTC(new Date(now).getUTCFullYear(),new Date(now).getUTCMonth(),1);
    else if(choice==='custom'){
        const valid=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
            Number.isFinite(Date.parse(value))&&dateKey(Date.parse(value))===value;
        const from=query.from||query.visit_from,to=query.to||query.visit_to;
        if(!valid(from)||!valid(to))return null;
        start=Date.parse(from);end=Date.parse(to)+dayMs;
    } else return null;
    if(start>=end||end>today+dayMs||end-start>90*dayMs||start<today-89*dayMs)return null;
    const span=end-start;
    return {choice,period:choice,start:dateKey(start),end:dateKey(end),last:dateKey(end-dayMs),
        previousStart:dateKey(start-span),previousEnd:dateKey(start),
        previous:start-span>=today-89*dayMs?dateKey(start-span):null,
        minimum:dateKey(today-89*dayMs),today:dateKey(today),
        group:span<=2*dayMs?'hour':span>60*dayMs?'month':'day'};
}
const diff=(a,b)=>b>0?(a-b)/b:null;
async function totals(start,end) {
    const [[visit]]=await db.execute(`SELECT COUNT(*) AS visits,COUNT(DISTINCT v.visitor_hash) AS visitors,
        COUNT(DISTINCT CASE WHEN s.first_seen>=? THEN v.visitor_hash END) AS new_visitors,
        COUNT(DISTINCT CASE WHEN s.first_seen<? THEN v.visitor_hash END) AS returning_visitors,
        COALESCE(SUM(TIMESTAMPDIFF(SECOND,v.started_at,v.last_seen)),0) AS duration_seconds,
        COALESCE(SUM(v.page_count),0) AS visit_pages
        FROM site_visits v JOIN site_visitors s ON s.visitor_hash=v.visitor_hash
        WHERE v.started_at>=? AND v.started_at<?`,[start,start,start,end]);
    const [[pages]]=await db.execute('SELECT COUNT(*) AS page_views FROM site_page_views WHERE viewed_at>=? AND viewed_at<?',[start,end]);
    const result=Object.fromEntries(Object.entries(visit).map(([key,value])=>[key,Number(value)]));
    result.tracked_visits=result.visits;
    if(await visits.anonymousEnabled()){
        const [[{entries}]]=await db.execute("SELECT COALESCE(SUM(entries),0) AS entries FROM site_traffic_hourly WHERE dimension='total' AND bucket>=? AND bucket<?",[start,end]);
        result.visits+=Number(entries);
    }
    result.page_views=Number(pages.page_views);
    result.avg_duration=result.tracked_visits?Math.round(result.duration_seconds/result.tracked_visits):0;
    result.avg_pages=result.tracked_visits?result.visit_pages/result.tracked_visits:0;
    return result;
}
async function online() {
    const [[row]]=await db.query(`SELECT COUNT(*) AS total,COALESCE(SUM(authenticated=1),0) AS signed_in,
        COALESCE(SUM(authenticated=0),0) AS guests FROM site_presence
        WHERE last_seen>=UTC_TIMESTAMP(3)-INTERVAL 5 MINUTE`);
    return {total:Number(row.total),signed_in:Number(row.signed_in),guests:Number(row.guests)};
}
async function timeline(period) {
    const format=period.group==='hour'?"'%Y-%m-%d %H:00'":period.group==='month'?"'%Y-%m'":"'%Y-%m-%d'";
    const [visitsRows,viewsRows]=await Promise.all([
        db.execute(`SELECT DATE_FORMAT(started_at,${format}) AS bucket,COUNT(*) AS visits,
            COUNT(DISTINCT visitor_hash) AS visitors FROM site_visits WHERE started_at>=? AND started_at<? GROUP BY bucket ORDER BY bucket`,
            [period.start,period.end]),
        db.execute(`SELECT DATE_FORMAT(viewed_at,${format}) AS bucket,COUNT(*) AS page_views
            FROM site_page_views WHERE viewed_at>=? AND viewed_at<? GROUP BY bucket ORDER BY bucket`,[period.start,period.end])
    ]);
    const map=new Map();
    for(const row of visitsRows[0])map.set(row.bucket,{bucket:row.bucket,visits:Number(row.visits),visitors:Number(row.visitors),page_views:0});
    for(const row of viewsRows[0]){
        const entry=map.get(row.bucket)||{bucket:row.bucket,visits:0,visitors:0,page_views:0};
        entry.page_views=Number(row.page_views);map.set(row.bucket,entry);
    }
    if(await visits.anonymousEnabled()){
        const [entries]=await db.execute(`SELECT DATE_FORMAT(bucket,${format}) AS time_bucket,SUM(entries) AS entries
            FROM site_traffic_hourly WHERE dimension='total' AND bucket>=? AND bucket<? GROUP BY time_bucket`,[period.start,period.end]);
        for(const row of entries){
            const item=map.get(row.time_bucket)||{bucket:row.time_bucket,visits:0,visitors:0,page_views:0};
            item.visits+=Number(row.entries);map.set(row.time_bucket,item);
        }
    }
    const points=[];
    let at=Date.parse(period.start),end=Date.parse(period.end);
    while(at<end){
        const value=new Date(at),key=period.group==='hour'?value.toISOString().slice(0,13).replace('T',' ')+':00':
            period.group==='month'?value.toISOString().slice(0,7):value.toISOString().slice(0,10);
        points.push(map.get(key)||{bucket:key,visits:0,visitors:0,page_views:0});
        at=period.group==='hour'?at+3600000:period.group==='month'?
            Date.UTC(value.getUTCFullYear(),value.getUTCMonth()+1,1):at+dayMs;
    }
    return points;
}
async function dimension(period,column) {
    if(!['country','device','browser','os','source'].includes(column))throw new Error('Invalid analytics dimension');
    const [rows]=await db.execute(`SELECT label,COUNT(*) AS visitors,SUM(visitor_visits) AS visits FROM (
        SELECT COALESCE(${column},'unknown') AS label,visitor_hash,
            COUNT(*) OVER (PARTITION BY visitor_hash) AS visitor_visits,
            ROW_NUMBER() OVER (PARTITION BY visitor_hash ORDER BY started_at DESC,id DESC) AS rank_no
        FROM site_visits WHERE started_at>=? AND started_at<?
    ) ranked WHERE rank_no=1 GROUP BY label`,[period.start,period.end]);
    const combined=new Map(rows.map(row=>[row.label,{label:row.label,visits:Number(row.visits),visitors:Number(row.visitors)}]));
    if(await visits.anonymousEnabled()){
        const [entries]=await db.execute('SELECT label,SUM(entries) AS entries FROM site_traffic_hourly WHERE dimension=? AND bucket>=? AND bucket<? GROUP BY label',
            [column,period.start,period.end]);
        for(const row of entries){
            const item=combined.get(row.label)||{label:row.label,visits:0,visitors:0};
            item.visits+=Number(row.entries);combined.set(row.label,item);
        }
    }
    return [...combined.values()].sort((a,b)=>b.visits-a.visits || a.label.localeCompare(b.label)).slice(0,12);
}
async function popular(period) {
    const [pages,categories,listings,countries,languages]=await Promise.all([
        db.execute(`SELECT p.page_path AS path,p.page_kind AS kind,p.target_id AS target_id,
            COUNT(*) AS views,COUNT(DISTINCT v.visitor_hash) AS visitors
            FROM site_page_views p LEFT JOIN site_visits v ON v.id=p.visit_id
            WHERE p.viewed_at>=? AND p.viewed_at<? GROUP BY p.page_path,p.page_kind,p.target_id
            ORDER BY views DESC,p.page_path LIMIT 10`,[period.start,period.end]),
        db.execute(`SELECT c.id,c.slug,c.name,COUNT(*) AS views,COUNT(DISTINCT v.visitor_hash) AS visitors
            FROM site_page_views p LEFT JOIN site_visits v ON v.id=p.visit_id
            JOIN categories c ON c.slug=SUBSTRING(p.page_path,11)
            WHERE p.page_kind='category' AND p.viewed_at>=? AND p.viewed_at<?
            GROUP BY c.id ORDER BY views DESC,c.id LIMIT 5`,[period.start,period.end]),
        db.execute(`SELECT l.id,l.title,COUNT(*) AS views,COUNT(DISTINCT v.visitor_hash) AS visitors
            FROM site_page_views p LEFT JOIN site_visits v ON v.id=p.visit_id
            JOIN listings l ON l.id=p.target_id WHERE p.page_kind='listing' AND p.viewed_at>=? AND p.viewed_at<?
            GROUP BY l.id ORDER BY views DESC,l.id LIMIT 5`,[period.start,period.end]),
        db.execute(`SELECT catalog_country AS label,COUNT(*) AS views FROM site_page_views
            WHERE catalog_country IS NOT NULL AND viewed_at>=? AND viewed_at<?
            GROUP BY catalog_country ORDER BY views DESC LIMIT 8`,[period.start,period.end]),
        db.execute(`SELECT locale AS label,COUNT(*) AS views FROM site_page_views
            WHERE viewed_at>=? AND viewed_at<? GROUP BY locale ORDER BY views DESC LIMIT 8`,[period.start,period.end])
    ]);
    const pageRows=pages[0];
    const ids=kind=>pageRows.filter(row=>row.kind===kind&&row.target_id).map(row=>Number(row.target_id));
    const slugs=pageRows.filter(row=>row.kind==='category').map(row=>row.path.slice(10));
    const [listingNames,sellerNames,categoryNames]=await Promise.all([
        ids('listing').length?db.query('SELECT id,title AS name FROM listings WHERE id IN (?)',[ids('listing')]):[[]],
        ids('seller').length?db.query('SELECT id,name FROM users WHERE id IN (?)',[ids('seller')]):[[]],
        slugs.length?db.query('SELECT slug,name FROM categories WHERE slug IN (?)',[slugs]):[[]]
    ]);
    const names=new Map([...listingNames[0].map(row=>['listing:'+row.id,row.name]),
        ...sellerNames[0].map(row=>['seller:'+row.id,row.name]),
        ...categoryNames[0].map(row=>['category:'+row.slug,row.name])]);
    return {pages:pageRows.map(row=>({...row,name:names.get(row.kind+':'+(row.kind==='category'?row.path.slice(10):row.target_id))||null})),
        categories:categories[0],listings:listings[0],countries:countries[0],languages:languages[0]};
}
async function funnel(period,visitsCount) {
    const [rows]=await db.execute(`SELECT
        (SELECT COUNT(*) FROM users WHERE created_at>=? AND created_at<?) AS registrations,
        (SELECT COUNT(*) FROM listings WHERE created_at>=? AND created_at<?) AS created,
        (SELECT COUNT(*) FROM listings WHERE published_at>=? AND published_at<?) AS published,
        (SELECT COUNT(*) FROM conversations WHERE created_at>=? AND created_at<?) AS conversations,
        (SELECT COUNT(*) FROM deals WHERE created_at>=? AND created_at<?) AS deals,
        (SELECT COUNT(*) FROM deals WHERE completed_at>=? AND completed_at<?) AS completed`,
        Array.from({length:6},()=>[period.start,period.end]).flat());
    return {visits:visitsCount,...Object.fromEntries(Object.entries(rows[0]).map(([key,value])=>[key,Number(value)]))};
}
async function report(period,{snapshot=false}={}) {
    if(!await visits.enabled())return null;
    const key=period.start+':'+period.end+':'+period.choice;
    const load=()=>runReport(async()=>{
        const [current,previous,points,country,device,browser,os,source,top]=await Promise.all([
            totals(period.start,period.end),totals(period.previousStart,period.previousEnd),timeline(period),
            dimension(period,'country'),dimension(period,'device'),dimension(period,'browser'),dimension(period,'os'),
            dimension(period,'source'),popular(period)
        ]);
        const changes=Object.fromEntries(['visits','visitors','page_views','new_visitors','returning_visitors','avg_duration','avg_pages']
            .map(name=>[name,diff(current[name],previous[name])]));
        return {period,current,previous,changes,points,country,device,browser,os,source,top,
            funnel:await funnel(period,current.visits)};
    });
    // The overview shares a short-lived aggregate while live presence stays current.
    const data=await (snapshot ? reportCache.get(key,load) : load());
    return {...data,online:await online()};
}
module.exports={parsePeriod,report,online,totals,timeline,dimension,popular,funnel};

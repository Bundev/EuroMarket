const db=require('../config/db');
const transaction=require('../config/transaction');
const catalog=require('./catalogAnalytics.model');
const metrics=require('../services/performanceMetrics');
const {createCache}=require('../services/publicCache');

const tables=['catalog_market_daily','catalog_market_coverage','catalog_market_inventory','catalog_market_prices','catalog_market_state'];
const stateCache=createCache('market analytics schema',{limit:1,ttl:20000});
const snapshotLimit=20;
const demoPrefix=require('../services/demoListings').titlePrefix+'%';
const extras=['tracked_searches','after_search','tracked_views','after_view','published','sold','sale_samples','sale_seconds'];

function installed(){
    return stateCache.get('schema',async()=>{
        const [[row]]=await db.query('SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?)',[tables]);
        return Number(row.n)===tables.length;
    });
}

const dimensionSql="SELECT IF(s.n<2,0,l.country_id) AS country_id,IF(s.n>=4,l.city_id,0) AS city_id,"+
    "IF(MOD(s.n,2)=1,l.category_id,0) AS category_id, l.user_id,l.price,l.currency ";
const cross=" JOIN (SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5) s ";
const live=dimensionSql+catalog.supplyFrom.replace(' WHERE ',cross+' WHERE ')+
    " AND (s.n<4 OR l.city_id IS NOT NULL) AND u.role='user' AND l.title NOT LIKE ?";

async function snapshot(){
    return transaction(async conn=>{
        const [[state]]=await conn.query('SELECT inventory_at FROM catalog_market_state WHERE id=1 FOR UPDATE');
        await conn.query('DELETE FROM catalog_market_inventory');
        await conn.query("SET STATEMENT max_statement_time="+snapshotLimit+" FOR INSERT INTO catalog_market_inventory(country_id,city_id,category_id,listings,sellers) "+
            "SELECT country_id,city_id,category_id,COUNT(*),COUNT(DISTINCT user_id) FROM ("+live+") market GROUP BY country_id,city_id,category_id",[demoPrefix]);
        await conn.query('DELETE FROM catalog_market_prices');
        await conn.query("SET STATEMENT max_statement_time="+snapshotLimit+" FOR INSERT INTO catalog_market_prices(country_id,city_id,category_id,currency,price_band,listings) "+
            "SELECT country_id,city_id,category_id,currency,CASE WHEN price<100 THEN 0 WHEN price<500 THEN 1 WHEN price<1000 THEN 2 WHEN price<5000 THEN 3 ELSE 4 END AS price_band,COUNT(*) "+
            "FROM ("+live+") market WHERE price IS NOT NULL AND price>=0 GROUP BY country_id,city_id,category_id,currency,price_band",[demoPrefix]);
        await conn.execute('UPDATE catalog_market_state SET inventory_at=UTC_TIMESTAMP(3) WHERE id=1');
        return Boolean(state);
    });
}

function lifecycleQuery(start,end){
    const values=[start,end,start,end,demoPrefix,start,end,demoPrefix,Date.parse(start)/1000,Date.parse(end)/1000,demoPrefix];
    const numbered=expressions=>extras.map(key=>(expressions[key]||'0')+' AS '+key).join(',');
    const listingDimensions='l.country_id,COALESCE(l.city_id,0) AS city_id,l.category_id';
    // The saved search is credited for a following listing visit. Visit IDs do not leave this query.
    const search="SELECT COALESCE(p.catalog_country_id,0) AS country_id,COALESCE(p.catalog_city_id,0) AS city_id,COALESCE(p.catalog_category_id,0) AS category_id,"+
        numbered({tracked_searches:'COUNT(*)',after_search:"SUM(EXISTS (SELECT 1 FROM site_page_views next "+
            "WHERE next.visit_id=p.visit_id AND next.page_kind='listing' AND next.viewed_at>=p.viewed_at "+
            "AND next.viewed_at<p.viewed_at+INTERVAL 30 MINUTE AND (next.viewed_at>p.viewed_at OR next.id>p.id) "+
            "AND NOT EXISTS (SELECT 1 FROM site_page_views newer WHERE newer.visit_id=p.visit_id AND newer.catalog_search_key IS NOT NULL "+
            "AND newer.viewed_at BETWEEN p.viewed_at AND next.viewed_at AND (newer.viewed_at>p.viewed_at OR newer.id>p.id) AND (newer.viewed_at<next.viewed_at OR newer.id<next.id))))"})+
        ' FROM site_page_views p WHERE p.viewed_at>=? AND p.viewed_at<? AND p.visit_id IS NOT NULL AND p.catalog_search_key IS NOT NULL'+
        ' GROUP BY COALESCE(p.catalog_country_id,0),COALESCE(p.catalog_city_id,0),COALESCE(p.catalog_category_id,0)';
    const utc='TIMESTAMPDIFF(SECOND,\'1970-01-01\',v.occurred_at)';
    const views='SELECT '+listingDimensions+','+
        numbered({tracked_views:'COUNT(*)',after_view:"SUM(EXISTS (SELECT 1 FROM listing_analytics_events phone WHERE "+
            "phone.listing_id=v.listing_id AND phone.visitor_id=v.visitor_id AND phone.event_type='phone_reveal' "+
            "AND phone.occurred_at>=v.occurred_at AND phone.occurred_at<v.occurred_at+INTERVAL 30 MINUTE) OR EXISTS ("+
            "SELECT 1 FROM conversations c JOIN messages m ON m.id=(SELECT m1.id FROM messages m1 WHERE m1.conversation_id=c.id "+
            "AND m1.sender_id=c.buyer_id ORDER BY m1.id LIMIT 1) WHERE c.listing_id=v.listing_id AND c.buyer_id=v.visitor_id "+
            "AND m.created_at>=FROM_UNIXTIME("+utc+") AND m.created_at<FROM_UNIXTIME("+utc+"+1800)))"})+
        " FROM listing_analytics_events v JOIN users buyer ON buyer.id=v.visitor_id AND buyer.role='user' "+
        "JOIN listings l ON l.id=v.listing_id AND l.user_id<>v.visitor_id WHERE v.occurred_at>=? AND v.occurred_at<? "+
        "AND v.event_type='view' AND l.title NOT LIKE ? GROUP BY l.country_id,COALESCE(l.city_id,0),l.category_id";
    const publications='SELECT '+listingDimensions+','+numbered({published:'COUNT(*)'})+
        " FROM listings l JOIN users u ON u.id=l.user_id AND u.role='user' WHERE l.published_at>=? AND l.published_at<? AND l.title NOT LIKE ? "+
        "GROUP BY l.country_id,COALESCE(l.city_id,0),l.category_id";
    const completedUtc="TIMESTAMPADD(SECOND,CAST(FLOOR(UNIX_TIMESTAMP(d.completed_at)) AS SIGNED),'1970-01-01')";
    const validTime='l.published_at IS NOT NULL AND l.published_at<='+completedUtc;
    const sales='SELECT '+listingDimensions+','+
        numbered({sold:'COUNT(*)',sale_samples:'SUM('+validTime+')',sale_seconds:'SUM(IF('+validTime+',TIMESTAMPDIFF(SECOND,l.published_at,'+completedUtc+'),0))'})+
        " FROM deals d JOIN listings l ON l.id=d.listing_id JOIN users s ON s.id=d.seller_id AND s.role='user' "+
        "JOIN users b ON b.id=d.buyer_id AND b.role='user' WHERE d.completed_at>=FROM_UNIXTIME(?) AND d.completed_at<FROM_UNIXTIME(?) AND d.status='completed' AND l.title NOT LIKE ? "+ 
        "AND NOT EXISTS (SELECT 1 FROM deals earlier WHERE earlier.listing_id=d.listing_id AND earlier.status='completed' AND earlier.completed_at IS NOT NULL "+
        "AND (earlier.completed_at<d.completed_at OR earlier.completed_at=d.completed_at AND earlier.id<d.id)) "+
        "GROUP BY l.country_id,COALESCE(l.city_id,0),l.category_id";
    return {values,sql:'SELECT country_id,city_id,category_id,'+extras.map(key=>'SUM('+key+') AS '+key).join(',')+
        ' FROM ('+[search,views,publications,sales].join(' UNION ALL ')+') measured GROUP BY country_id,city_id,category_id'};
}

async function closeDay(day){
    const end=catalog.dayKey(Date.parse(day)+catalog.dayMs);
    return transaction(async conn=>{
        const [[done]]=await conn.execute('SELECT day FROM catalog_market_coverage WHERE day=? FOR UPDATE',[day]);
        if(done)return false;
        const query=lifecycleQuery(day,end);
        await conn.query("SET STATEMENT max_statement_time=12 FOR INSERT INTO catalog_market_daily(day,country_id,city_id,category_id,"+extras.join(',')+
            ') SELECT ?,measured.* FROM ('+query.sql+') measured',[day,...query.values]);
        await conn.execute('INSERT INTO catalog_market_coverage(day,calculated_at) VALUES (?,UTC_TIMESTAMP(3))',[day]);
        return true;
    });
}

const pressured=()=>metrics.underPressure()||metrics.poolStatus().some(pool=>pool.queued>0);
async function maintain(){
    if(pressured()||!await installed())return;
    const [[work]]=await db.query("SELECT DATE_FORMAT(s.first_day,'%Y-%m-%d') AS first, "+
        "DATE_FORMAT(MAX(c.day),'%Y-%m-%d') AS last,DATE_FORMAT(UTC_DATE(),'%Y-%m-%d') AS today, "+
        "s.inventory_at IS NULL OR s.inventory_at<UTC_TIMESTAMP(3)-INTERVAL 55 MINUTE AS stale, "+
        "IS_FREE_LOCK(CONCAT('euromarket-migration-job:',DATABASE())) AND IS_FREE_LOCK(CONCAT('euromarket-backup:',DATABASE())) AS available "+
        "FROM catalog_market_state s LEFT JOIN catalog_market_coverage c ON TRUE WHERE s.id=1 GROUP BY s.first_day,s.inventory_at");
    if(!work?.available || pressured())return;
    if(work.stale)await snapshot();
    const today=Date.parse(work.today);
    const start=Math.max(Date.parse(work.first),work.last?Date.parse(work.last)+catalog.dayMs:0,today-89*catalog.dayMs);
    for(let at=start;at<Math.min(today,start+3*catalog.dayMs)&&!pressured();at+=catalog.dayMs)
        await closeDay(catalog.dayKey(at));
}

module.exports={installed,snapshot,closeDay,maintain,extras};

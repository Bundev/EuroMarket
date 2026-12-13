const assert=require('node:assert/strict');
const {writeFile}=require('node:fs/promises');
const {setTimeout:delay}=require('node:timers/promises');
const model=require('../models/marketDemand.model');
const report=require('../services/marketDemandReport');
const catalog=require('../models/catalogAnalytics.model');
const {parsePeriod}=require('../models/siteVisitReport.model');
const {poolStatus}=require('../services/performanceMetrics');

async function benchmark({db,origin,stock}){
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    assert.equal(stock,100000);
    assert.ok(await model.installed());
    await db.query("INSERT INTO cities(country_id,name) SELECT id,CONCAT('Market benchmark ',code,' A') FROM countries WHERE is_active=1");
    await db.query("INSERT INTO cities(country_id,name) SELECT id,CONCAT('Market benchmark ',code,' B') FROM countries WHERE is_active=1");
    await db.query("UPDATE listings l JOIN (SELECT country_id,MIN(id) AS first_city,MAX(id) AS second_city "+
        "FROM cities WHERE name LIKE 'Market benchmark %' GROUP BY country_id) c ON c.country_id=l.country_id "+
        "SET l.city_id=IF(MOD(l.id,3)=0,c.first_city,c.second_city) WHERE MOD(l.id,4)<>0");
    const date=catalog.dayKey(Date.now()-catalog.dayMs);
    await db.query("INSERT INTO site_page_views(visit_id,page_path,page_kind,locale,viewed_at,catalog_country_id,catalog_city_id,catalog_category_id,catalog_search_key,catalog_phrase) "+
        "SELECT NULL,'/search','search','uk',CONCAT(?,' 12:00:00'),l.country_id,l.city_id,l.category_id,UNHEX(SHA2(CONCAT('market-bench-',l.id),256)), 'laptop' "+
        "FROM listings l WHERE l.status='active' AND MOD(l.id,10)=0",[date]);
    await catalog.closeDay(date);
    const measure=async duration=>{
        const times=[],status={};
        const start=performance.now();
        while(performance.now()-start<duration){
            const before=performance.now();
            try{
                const res=await fetch(origin+'/uk/search?search=bench-laptop',{signal:AbortSignal.timeout(12000),headers:{'user-agent':'AVIZO market benchmark bot'}});
                await res.arrayBuffer();
                status[res.status]=(status[res.status]||0)+1;
                times.push(performance.now()-before);
            }catch(error){status[error.name]=(status[error.name]||0)+1;}
            await delay(150);
        }
        times.sort((a,b)=>a-b);
        return {requests:Object.values(status).reduce((a,b)=>a+b,0),status,p95Ms:times.length?Math.round(times[Math.ceil(times.length*.95)-1]):null};
    };
    const idle=await measure(8000);
    const start=performance.now();
    const [underLoad,background]=await Promise.all([measure(12000),(async()=>{
        await model.snapshot();
        const snapshotMs=Math.round(performance.now()-start);
        const previous=performance.now();
        await model.closeDay(date);
        return {snapshotMs,closeDayMs:Math.round(performance.now()-previous),pool:poolStatus()};
    })()]);
    const [rows]=await db.query('SELECT COUNT(*) AS slices,SUM(country_id=0 AND city_id=0 AND category_id=0) AS platform FROM catalog_market_inventory');
    const [[inventory]]=await db.query('SELECT listings,sellers FROM catalog_market_inventory WHERE country_id=0 AND city_id=0 AND category_id=0');
    const [[prices]]=await db.query('SELECT COUNT(*) AS bands,COUNT(DISTINCT currency) AS currencies FROM catalog_market_prices');
    const [[pageViews]]=await db.query('SELECT COUNT(*) AS n FROM site_page_views WHERE catalog_search_key IS NOT NULL');
    const prior=performance.now();
    const period=parsePeriod({period:'yesterday'});
    const data=await report.load(period,{group:'city',sort:'priority',page:1});
    assert.ok(data.rows.length>=3);
    const coldMs=Math.round(performance.now()-prior);
    const repeat=performance.now();
    await report.load(period,{group:'city',sort:'priority',page:1});
    assert.equal(Number(rows[0].platform),1);
    assert.ok(inventory.listings>0&&inventory.listings<=stock);
    const result={stock,inventory,slices:Number(rows[0].slices),prices,syntheticSearches:Number(pageViews.n),
        idle,underLoad,background,report:{rows:data.rows.length,coldMs,warmMs:Math.round(performance.now()-repeat)},
        rssMiB:Math.round(process.memoryUsage().rss/1048576)};
    await writeFile(process.env.PERF_OUTPUT,JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify(result));
}
module.exports={benchmark};

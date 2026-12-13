const transaction=require('../config/transaction');
const base=require('../models/catalogReport.model');
const catalog=require('../models/catalogAnalytics.model');
const extra=require('../models/marketDemand.model');
const snapshots=require('./overviewSnapshots');
const {safeSearchText}=require('./catalogSearchText');
const {localizeCategories}=require('../models/translations.model');
const {parsePeriod}=require('../models/siteVisitReport.model');

const groups={category:'category_id',country:'country_id',city:'city_id'};
const sorts={priority:'priority',searches:'searches',listings:'listings',sellers:'sellers',growth:'growth',misses:'misses'};
const threshold=20;
const integer=(value,fallback=null,max=4294967295)=>{
    if(value===undefined||value==='')return fallback;
    if(typeof value!=='string'||!/^[1-9]\d{0,9}$/.test(value)||Number(value)>max)
        throw Object.assign(new Error('checkRequestParameters'),{status:400});
    return Number(value);
};
function filters(query){
    const group=query.market_group??'category',sort=query.market_sort??'priority';
    if(typeof group!=='string'||!Object.hasOwn(groups,group)||typeof sort!=='string'||!Object.hasOwn(sorts,sort))
        throw Object.assign(new Error('checkRequestParameters'),{status:400});
    return {country:integer(query.market_country),city:integer(query.market_city),category:integer(query.market_category),
        group,sort,page:integer(query.market_page,1,10000)};
}
function params(scope){
    const query={market_country:scope.country,market_city:scope.city,market_category:scope.category,
        market_group:scope.group,market_sort:scope.sort,market_page:scope.page===1?null:scope.page};
    return new URLSearchParams(Object.entries(query).filter(([,value])=>value!=null));
}
function where(scope){
    const clauses=[['country_id',scope.country],['city_id',scope.city],['category_id',scope.category]].filter(([,value])=>value);
    return {sql:clauses.map(([column])=>' AND '+column+'=?').join(''),values:clauses.map(([,value])=>value)};
}
const dayKey=catalog.dayKey;
const days=(start,end)=>{
    const out=[];
    for(let at=Date.parse(start);at<Date.parse(end);at+=catalog.dayMs)out.push(dayKey(at));
    return out;
};
const numeric=row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,Number(value||0)]));
const ratio=(numerator,denominator)=>denominator>0?numerator/denominator:null;

function index(rows,coverage){
    const searches=rows.reduce((n,row)=>n+row.searches,0);
    const supply=rows.reduce((n,row)=>n+(row.stock||0),0);
    const previousSearches=rows.reduce((n,row)=>n+row.previous,0);
    const previousStock=rows.reduce((n,row)=>n+(row.previousStock||0),0);
    return rows.map(row=>{
        const demandIndex=coverage.complete ? ratio(100*row.searches,searches) : null;
        const supplyIndex=coverage.stock ? ratio(100*row.stock,supply) : null;
        const adequate=coverage.complete && coverage.stock && row.searches>=threshold && demandIndex!==null && supplyIndex!==null;
        const gap=adequate?Math.max(0,demandIndex-supplyIndex)*(0.5+(row.missRate||0)/2):null;
        const priority=gap!==null && gap>0 && (row.missRate>=0.25 || demandIndex>=2*supplyIndex)?gap:gap===null?null:0;
        const demandBefore=coverage.compare?ratio(100*row.previous,previousSearches):null;
        const supplyBefore=coverage.previousStock?ratio(100*row.previousStock,previousStock):null;
        return {...row,adequate,demandIndex,supplyIndex,priority,
            demandShift:demandBefore===null||demandIndex===null?null:demandIndex-demandBefore,
            supplyShift:supplyBefore===null||supplyIndex===null?null:supplyIndex-supplyBefore,
            growth:coverage.compare?(row.previous?ratio(row.searches-row.previous,row.previous):null):null};
    });
}

async function collect(period,input){
    if(!await catalog.enabled()||!await extra.installed())return null;
    const meta=await base.dimensions(input);
    return transaction(connection=>readSnapshot(period,meta,connection));
}

async function readSnapshot(period,meta,connection){
    const {scope}=meta,group=groups[scope.group],filter=where(scope);
    const end=period.end>period.today?period.today:period.end;
    const dates=days(period.start,end);
    // Trim an open UTC day from both windows of the comparison.
    const previousEnd=dayKey(Date.parse(period.previousStart)+dates.length*catalog.dayMs);
    const priorDates=days(period.previousStart,previousEnd);
    const [[state]]=await connection.query('SELECT inventory_at FROM catalog_market_state WHERE id=1');
    const [[bounds]]=await connection.query("SELECT DATE_FORMAT(first_day,'%Y-%m-%d') AS first FROM catalog_analytics_state WHERE id=1");
    const [dayRows]=await connection.execute("SELECT DATE_FORMAT(day,'%Y-%m-%d') AS day,activity_at,supply_at FROM catalog_analytics_days WHERE day>=? AND day<?",
        [period.previousStart,period.end]);
    const calendar=new Map(dayRows.map(row=>[row.day,row]));
    const [daily]=await connection.query("SELECT DATE_FORMAT(day,'%Y-%m-%d') AS day,"+group+" AS id,SUM(searches) AS searches,SUM(empty_searches) AS misses,"+
        "SUM(new_listings) AS created FROM catalog_activity_daily WHERE day>=? AND day<? AND "+group+">0"+filter.sql+
        " GROUP BY day,"+group,[period.previousStart,end,...filter.values]);
    const [totalActivity]=await connection.query('SELECT SUM(searches) AS searches,SUM(empty_searches) AS misses,SUM(new_listings) AS created '+
        'FROM catalog_activity_daily WHERE day>=? AND day<?'+filter.sql,[period.start,end,...filter.values]);
    const liveStock=period.last===period.today && Boolean(state.inventory_at);
    async function historical(day,allowed){
        if(!allowed)return new Map();
        const [rows]=await connection.query('SELECT '+group+' AS id,SUM(listings) AS listings FROM catalog_supply_daily WHERE day=? AND '+group+'>0'+filter.sql+
            ' GROUP BY '+group,[day,...filter.values]);
        return new Map(rows.map(row=>[Number(row.id),Number(row.listings)]));
    }
    // The current inventory table already contains the regional or category roll-up; do not sum its rows.
    const stockFilters=['country','city','category'].filter(key=>key!==scope.group && !(key==='country' && scope.group==='city' && !scope.country));
    const [supply]=await connection.query('SELECT '+group+' AS id,listings,sellers FROM catalog_market_inventory WHERE '+group+'>0 AND '+
        stockFilters.map(key=>key+'_id=?').join(' AND ')+(scope[scope.group]?' AND '+group+'=?':''),
        [...stockFilters.map(key=>scope[key]||0),...(scope[scope.group]?[scope[scope.group]]:[])]);
    const dimensions=['country','city','category'].map(key=>scope[key]||0);
    const [[totalStock]]=await connection.execute('SELECT listings,sellers FROM catalog_market_inventory WHERE country_id=? AND city_id=? AND category_id=?',dimensions);
    const [prices]=await connection.execute('SELECT currency,price_band AS band,listings FROM catalog_market_prices WHERE country_id=? AND city_id=? AND category_id=? ORDER BY currency,price_band',dimensions);
    const priorDay=priorDates.at(-1);
    const coverage={complete:dates.length>0&&dates.every(day=>day>=bounds.first&&calendar.get(day)?.activity_at),
        compare:priorDates.length>0&&priorDates.every(day=>day>=bounds.first&&calendar.get(day)?.activity_at),
        stock:liveStock||Boolean(calendar.get(period.last)?.supply_at),
        previousStock:Boolean(calendar.get(priorDay)?.supply_at),closedUntil:dates.at(-1),days:dates.length};
    coverage.compare=coverage.complete && coverage.compare;
    const [stock,priorStock]=await Promise.all([liveStock?new Map(supply.map(row=>[Number(row.id),Number(row.listings)])):
        historical(period.last,coverage.stock),historical(priorDay,coverage.previousStock)]);
    const [extraCoverage]=await connection.execute("SELECT DATE_FORMAT(day,'%Y-%m-%d') AS day FROM catalog_market_coverage WHERE day>=? AND day<?",
        [period.start,end]);
    const [funnel]=await connection.query('SELECT '+extra.extras.map(key=>'SUM('+key+') AS '+key).join(',')+
        ' FROM catalog_market_daily WHERE day>=? AND day<?'+filter.sql,[period.start,end,...filter.values]);
    const [phraseRows]=await connection.query("SELECT phrase,SUM(CASE WHEN day>=? THEN searches ELSE 0 END) AS searches,"+
        "SUM(CASE WHEN day<? THEN searches ELSE 0 END) AS previous,SUM(CASE WHEN day>=? THEN empty_searches ELSE 0 END) AS misses,"+
        "COUNT(DISTINCT CASE WHEN day>=? THEN day END) AS days FROM catalog_terms_daily WHERE day>=? AND day<?"+
        " AND (day>=? OR day<?)"+filter.sql+" GROUP BY phrase HAVING searches>=20 AND days>=3 ORDER BY searches DESC,phrase LIMIT 100",
        [period.start,period.start,period.start,period.start,period.previousStart,end,period.start,previousEnd,...filter.values]);
    const phrases=phraseRows.flatMap(({phrase,...data})=>{
        const safe=safeSearchText(phrase);
        return safe?[{phrase:safe,...numeric(data)}]:[];
    });
    const points=new Map();
    const seen=new Map();
    const rowOf=id=>{
        if(!seen.has(id))seen.set(id,{id,searches:0,misses:0,created:0,previous:0});
        return seen.get(id);
    };
    for(const value of daily){
        const row=rowOf(Number(value.id));
        if(value.day>=period.start){
            row.searches+=Number(value.searches);row.misses+=Number(value.misses);row.created+=Number(value.created);
            points.set(value.day,(points.get(value.day)||0)+Number(value.searches));
        }else if(value.day<previousEnd)row.previous+=Number(value.searches);
    }
    const available=new Map(supply.map(row=>[Number(row.id),numeric(row)]));
    for(const id of new Set([...available.keys(),...stock.keys(),...priorStock.keys()]))rowOf(id);
    const dictionary={category:meta.byCategory,city:meta.byCity,country:meta.byCountry}[scope.group];
    const activeRows=[...seen.values()].filter(row=>dictionary.get(row.id)?.is_active).map(row=>({...row,
        listings:state.inventory_at?(available.get(row.id)?.listings||0):null,sellers:state.inventory_at?(available.get(row.id)?.sellers||0):null,
        stock:coverage.stock?(stock.get(row.id)||0):null,previousStock:coverage.previousStock?(priorStock.get(row.id)||0):null,
        missRate:ratio(row.misses,row.searches)}));
    const rows=index(activeRows,coverage);
    const data=coverage.complete||dates.some(day=>calendar.get(day)?.activity_at)?numeric(totalActivity[0]):null;
    const tracked=extraCoverage.length?numeric(funnel[0]):null;
    const monthEnd=period.today.slice(0,7)+'-01';
    const monthStart=new Date(monthEnd);
    monthStart.setUTCMonth(monthStart.getUTCMonth()-24);
    let seasonality=[];
    if(bounds.first<=dayKey(monthStart)){
        const [history]=await connection.query("SELECT DATE_FORMAT(a.day,'%Y-%m') AS month,SUM(a.searches) AS searches FROM catalog_activity_daily a WHERE a.day>=? AND a.day<?"+filter.sql+" GROUP BY month ORDER BY month",[dayKey(monthStart),monthEnd,...filter.values]);
        const [[known]]=await connection.execute('SELECT COUNT(*) AS n FROM catalog_analytics_days WHERE day>=? AND day<? AND activity_at IS NOT NULL',[dayKey(monthStart),monthEnd]);
        if(Number(known.n)===days(dayKey(monthStart),monthEnd).length&&history.length===24)seasonality=history.slice(12).map((row,i)=>({month:row.month,searches:Number(row.searches),previous:Number(history[i].searches)}));
    }
    return {meta,rows,scope,period,phrases,coverage,prices,seasonality,inventoryAt:state.inventory_at,totalStock:state.inventory_at?{listings:0,sellers:0,...numeric(totalStock||{})}:null,
        total:data,tracked,trackedDays:extraCoverage.length,
        series:dates.map(day=>({day,searches:calendar.get(day)?.activity_at?(points.get(day)||0):null}))};
}

async function load(period,input){
    const scope={...input,page:1,sort:'priority'};
    const key='market:'+period.start+':'+period.end+':'+params(scope);
    const entry=await snapshots.read(key,()=>collect(period,scope));
    return entry.value;
}

const reasons={category:'marketAttract',city:'marketCitySupply',subcategory:'marketCheckSubcategory',
    search:'marketReviewSearch',synonyms:'marketReviewSynonyms',seo:'marketCheckSeo'};
function recommendation(row,group){
    if(!row.adequate)return null;
    if(row.priority>0 && row.sellers!==null && row.sellers<3)return group==='city'?'city':'category';
    if(row.priority>0 && row.stock>=10 && group==='city')return 'seo';
    if(row.priority>0 && row.stock>=10 && row.growth>=0.2 && group==='category')return 'subcategory';
    if(row.missRate>=0.25 && row.stock>=10)return 'search';
    return row.priority>0?(group==='city'?'city':'category'):null;
}
function rowLink(data,row){
    const {scope}=data,query=new URLSearchParams();
    if(scope.country)query.set('sq_country',scope.country);
    if(scope.city)query.set('sq_city',scope.city);
    if(scope.category)query.set('sq_category',scope.category);
    query.set(({country:'sq_country',city:'sq_city',category:'sq_category'})[scope.group],row.id);
    query.set('sq_tab',row.misses>0?'empty':'all');
    for(const [name,value] of require('../controllers/catalogAnalytics.controller').periodParams(data.period))query.set(name,value);
    return '/admin?'+query+'#catalog-search-queries';
}
async function present(period,input,locals,exporting=false){
    const data=await load(period,input);
    if(!data)return null;
    const {meta,coverage}=data;
    const scope={...data.scope,sort:input.sort,page:input.page};
    const categories=new Map((await localizeCategories(meta.categories,locals.contentLocale.language)).map(row=>[Number(row.id),row.name]));
    const names={category:id=>categories.get(id),country:id=>{const r=meta.byCountry.get(id);return r&&locals.countryName(r.code,r.name);},
        city:id=>meta.byCity.get(id)?.name};
    const rows=[...data.rows].sort((a,b)=>(b[scope.sort]??-Infinity)-(a[scope.sort]??-Infinity)||b.searches-a.searches||a.id-b.id);
    const pages=Math.max(1,Math.ceil(rows.length/25));
    scope.page=Math.min(scope.page,pages);
    const visible=exporting?rows:rows.slice((scope.page-1)*25,scope.page*25);
    return {...data,scope,pages,names,categories,rows:visible.map(row=>({...row,label:names[scope.group](row.id),link:rowLink(data,row),
        advice:reasons[recommendation(row,scope.group)]})),coverage};
}

async function seller(country,locals){
    const period=parsePeriod({period:'30'});
    const data=await present(period,{country:country||null,group:'category',sort:'searches',page:1},locals);
    if(!data)return null;
    return {rows:data.rows.filter(row=>row.searches>=threshold&&data.coverage.complete).slice(0,5),
        phrases:data.coverage.complete?data.phrases.slice(0,5):[],hasCoverage:data.coverage.complete};
}

async function seoSuggestions(config,marketConfig,locals){
    if(!await extra.installed())return null;
    const period=parsePeriod({period:'30'});
    const [cities,categories,regionRows]=await Promise.all([
        present(period,{group:'city',page:1,sort:'searches'},locals),
        present(period,{group:'category',page:1,sort:'growth'},locals),
        require('./regionalSeo').inventory(config,marketConfig)
    ]);
    if(!cities||!categories)return null;
    const eligible=new Set(regionRows.filter(row=>row.city_id&&!row.category_id&&row.languages.length).map(row=>Number(row.city_id)));
    return {cities:cities.rows.filter(row=>row.adequate&&row.listings>=10).slice(0,8).map(row=>({...row,
        advice:eligible.has(row.id)?'marketCheckLinks':'marketCheckSeo'})),
        categories:categories.rows.filter(row=>row.adequate&&row.growth>=0.2).slice(0,6),
        phrases:cities.coverage.complete?cities.phrases.filter(row=>row.misses*2>=row.searches).slice(0,6):[]};
}
module.exports={filters,params,index,load,present,seller,seoSuggestions,reasons,sorts};

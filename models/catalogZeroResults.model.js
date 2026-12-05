const db = require('../config/db');
const transaction = require('../config/transaction');
const catalog = require('./catalogAnalytics.model');
const dimensions = require('./catalogReport.model').dimensions;
const { keys } = require('../services/i18n');
const { normalize, popular, popularLabel } = require('../services/smartSearch');

const pageSize = 25;
const exportLimit = 5000;
const minPublicSearches = 5;
const sorts = {
    misses: ['catalogStatsNoResults','misses DESC'],
    searches: ['catalogStatsSearches','searches DESC'],
    share: ['catalogStatsNoResultsShare','misses / searches DESC'],
    latest: ['catalogZeroLast','last_at DESC'],
    growth: ['catalogStatsChange','searches - previous_searches DESC'],
    phrase: ['catalogStatsPhrase','phrase ASC']
};
const hints = {typo:'catalogZeroTypo',strict:'catalogZeroStrict',price:'catalogZeroPrice',city:'catalogZeroCity',supply:'catalogZeroSupply'};
const invalid = () => { throw Object.assign(new Error('checkRequestParameters'),{status:400}); };
let availability;

function detailsAvailable() {
    if (availability?.expires > Date.now()) return availability.promise;
    const promise = db.query("SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='site_page_views' AND COLUMN_NAME IN ('catalog_replay','catalog_empty_hint','catalog_query_locale')")
        .then(([[row]])=>Number(row.n)===3).catch(error=>{ availability=null; throw error; });
    availability={expires:Date.now()+30000,promise};
    return promise;
}

function filters(query) {
    const integer = (key,max,fallback) => {
        const value=query['zero_'+key];
        if(value===undefined || value==='')return fallback;
        if(typeof value!=='string'||!/^[1-9]\d{0,9}$/.test(value)||Number(value)>max)invalid();
        return Number(value);
    };
    const q=query.zero_q ?? '', language=query.zero_language ?? '', sort=query.zero_sort ?? 'misses';
    if(typeof q!=='string'||q.length>100||/[\p{Cc}]/u.test(q)||typeof language!=='string'||
        (language && !keys.includes(language))||typeof sort!=='string'||!Object.hasOwn(sorts,sort))invalid();
    return {country:integer('country',4294967295,null),city:integer('city',4294967295,null),
        category:integer('category',4294967295,null),language,q:normalize(q),minimum:Math.max(minPublicSearches,integer('min',100000,5)),
        sort,page:integer('page',100000,1)};
}

function parameters(scope) {
    return new URLSearchParams(Object.entries({
        zero_country:scope.country,zero_city:scope.city,zero_category:scope.category,zero_language:scope.language,
        zero_q:scope.q,zero_min:scope.minimum===5 ? null : scope.minimum,
        zero_sort:scope.sort==='misses' ? null : scope.sort,zero_page:scope.page===1 ? null : scope.page
    }).filter(([,value])=>value!=null && value!==''));
}

function where(scope,localeColumn) {
    const clauses=['p.catalog_search_key IS NOT NULL'];
    const args=[];
    for(const [column,value] of [['p.catalog_country_id',scope.country],['p.catalog_city_id',scope.city],[localeColumn,scope.language]]) {
        if(value){clauses.push(column+'=?');args.push(value);}
    }
    if(scope.categories?.length){clauses.push('p.catalog_category_id IN (?)');args.push(scope.categories);}
    if(scope.q){
        const phrases=popular.filter(term=>keys.some(language=>normalize(popularLabel(term,language)).includes(scope.q)));
        if(phrases.length){clauses.push('p.catalog_phrase IN (?)');args.push(phrases);}
        else clauses.push('0=1');
    }
    return {sql:clauses.join(' AND '),args};
}

function daysFor(period, daily, since) {
    const series=[];
    for(let day=Date.parse(period.start);day<Date.parse(period.end);day+=catalog.dayMs){
        const key=catalog.dayKey(day), row=daily.get(key);
        series.push({day:key, searches:key<since ? null : Number(row?.searches||0),
            misses:key<since ? null : Number(row?.misses||0)});
    }
    return series;
}

function totals(rows) {
    const total=rows.reduce((result,row)=>({searches:result.searches+Number(row.searches||0),
        misses:result.misses+Number(row.misses||0)}),{searches:0,misses:0});
    return {...total,share:total.searches ? total.misses/total.searches : 0};
}

async function segments(connection, period, start, criteria) {
    const [rows]=await connection.query(
        "WITH included AS (SELECT viewed_at,catalog_category_id AS category_id,catalog_city_id AS city_id,catalog_empty AS empty "+
        "FROM site_page_views p WHERE p.viewed_at>=? AND p.viewed_at<? AND "+criteria.sql+") "+
        "SELECT 'day' AS kind,DATE_FORMAT(viewed_at,'%Y-%m-%d') AS label,COUNT(*) AS searches,SUM(empty) AS misses FROM included GROUP BY DATE_FORMAT(viewed_at,'%Y-%m-%d') "+
        "UNION ALL SELECT 'category',CAST(category_id AS CHAR),COUNT(*),SUM(empty) FROM included WHERE viewed_at>=? AND category_id IS NOT NULL GROUP BY category_id "+
        "UNION ALL SELECT 'city',CAST(city_id AS CHAR),COUNT(*),SUM(empty) FROM included WHERE viewed_at>=? AND city_id IS NOT NULL GROUP BY city_id",
        [start,period.end,...criteria.args,period.start,period.start]);
    return rows;
}

const order = expression => expression+', phrase ASC, country_id ASC, city_id ASC, category_id ASC, locale ASC';
async function phrases(connection, period, scope, criteria, start, detailed, exporting, compare, localeColumn) {
    const ranking=order(sorts[scope.sort][1]);
    const selectDetails=detailed ? ', e.catalog_replay AS replay, e.catalog_empty_hint AS hint' : ', NULL AS replay, NULL AS hint';
    const joinDetails=detailed ? ' LEFT JOIN site_page_views e ON e.id=CAST(RIGHT(r.last_empty,20) AS UNSIGNED)' : '';
    const bounds=exporting ? [1,exportLimit] : [(scope.page-1)*pageSize+1,scope.page*pageSize];
    const growth=compare ? ' OR (r.growth_rank<=8 AND r.searches>r.previous_searches)' : '';
    const extra=exporting ? '' : ' OR r.top_rank<=20 OR (r.repeat_rank<=8 AND r.misses>=2)'+growth;
    const [result]=await connection.query(
        "WITH grouped AS (SELECT p.catalog_phrase AS phrase,"+localeColumn+" AS locale,COALESCE(p.catalog_country_id,0) AS country_id,"+
        "COALESCE(p.catalog_city_id,0) AS city_id,COALESCE(p.catalog_category_id,0) AS category_id,"+
        "SUM(p.viewed_at>=?) AS searches,SUM(p.viewed_at>=? AND p.catalog_empty=1) AS misses,SUM(p.viewed_at<?) AS previous_searches,"+
        "MAX(CASE WHEN p.viewed_at>=? THEN p.viewed_at END) AS last_at,"+
        "MAX(CASE WHEN p.viewed_at>=? AND p.catalog_empty=1 THEN CONCAT(DATE_FORMAT(p.viewed_at,'%Y%m%d%H%i%s%f'),LPAD(p.id,20,'0')) END) AS last_empty "+
        "FROM site_page_views p WHERE p.viewed_at>=? AND p.viewed_at<? AND p.catalog_phrase IN (?) AND "+criteria.sql+
        " GROUP BY p.catalog_phrase,"+localeColumn+",p.catalog_country_id,p.catalog_city_id,p.catalog_category_id "+
        " HAVING searches>=? AND misses>0), stats AS (SELECT COUNT(*) AS row_count,COUNT(DISTINCT phrase) AS unique_count FROM grouped), "+
        "ranked AS (SELECT grouped.*,ROW_NUMBER() OVER (ORDER BY "+ranking+") AS page_rank,"+
        "ROW_NUMBER() OVER (ORDER BY "+order('misses DESC, searches DESC')+") AS top_rank,"+
        "ROW_NUMBER() OVER (ORDER BY "+order('searches - previous_searches DESC')+") AS growth_rank,"+
        "ROW_NUMBER() OVER (ORDER BY "+order('misses DESC, misses / searches DESC')+") AS repeat_rank FROM grouped) "+
        "SELECT s.row_count,s.unique_count,r.*,DATE_FORMAT(r.last_at,'%Y-%m-%dT%H:%i:%sZ') AS last_search"+selectDetails+
        " FROM stats s LEFT JOIN ranked r ON (r.page_rank BETWEEN ? AND ?"+extra+")"+joinDetails+" ORDER BY r.page_rank",
        [period.start,period.start,period.start,period.start,period.start,start,period.end,popular,...criteria.args,
            Math.max(minPublicSearches,scope.minimum),...bounds]);
    const rows=result.filter(row=>row.phrase).map(row=>({...row,searches:Number(row.searches),misses:Number(row.misses),
        previous:compare ? Number(row.previous_searches) : null,share:Number(row.misses)/Number(row.searches)}));
    const ranked=(name,max,qualifies=()=>true)=>rows.filter(row=>row[name]<=max && qualifies(row)).sort((a,b)=>a[name]-b[name]);
    return {
        rows:ranked('page_rank',bounds[1],row=>row.page_rank>=bounds[0]), totalRows:Number(result[0]?.row_count||0),
        unique:Number(result[0]?.unique_count||0),top:ranked('top_rank',20),
        repeat:ranked('repeat_rank',8,row=>row.misses>=2),growing:compare ? ranked('growth_rank',8,row=>row.searches>row.previous) : []
    };
}

async function report(period, input, exporting=false) {
    if(!await catalog.enabled())return null;
    const context=await dimensions(input), {scope}=context;
    const detailed=await detailsAvailable();
    const localeColumn=detailed ? 'COALESCE(p.catalog_query_locale,p.locale)' : 'p.locale';
    const criteria=where(scope,localeColumn);
    const read=async connection=>{
        const [[state]]=await connection.query("SELECT DATE_FORMAT(first_day,'%Y-%m-%d') AS first FROM catalog_analytics_state WHERE id=1");
        const since=state?.first && state.first>period.minimum ? state.first : period.minimum;
        const compare=Boolean(state?.first && period.previousStart>=since);
        const start=compare ? period.previousStart : period.start<since ? since : period.start;
        const grouped=await phrases(connection,period,scope,criteria,start,detailed,exporting,compare,localeColumn);
        const segmented=exporting ? [] : await segments(connection,period,start,criteria);
        const daily=new Map(segmented.filter(row=>row.kind==='day').map(row=>[row.label,row]));
        const candidates=(kind)=>segmented.filter(row=>row.kind===kind && row.misses>=minPublicSearches)
            .sort((a,b)=>b.misses-a.misses || b.misses/b.searches-a.misses/a.searches || Number(a.label)-Number(b.label)).slice(0,10);
        return {...context, ...grouped, detailed, compare, since, partial:since>period.start,
            pages:Math.max(1,Math.ceil(grouped.totalRows/pageSize)),
            current:totals([...daily.values()].filter(row=>row.label>=period.start)),
            previous:compare ? totals([...daily.values()].filter(row=>row.label<period.start)) : null,
            series:daysFor(period,daily,since), categoriesDemand:candidates('category'), citiesDemand:candidates('city')};
    };
    return typeof db.getConnection==='function' ? transaction(read) : read(db);
}

module.exports={ filters, parameters, report, detailsAvailable, sorts, hints, exportLimit };

const db = require('../config/db');
const catalog = require('./catalogAnalytics.model');
const { dimensions } = require('./catalogReport.model');
const { detailsAvailable } = require('./catalogZeroResults.model');
const { keys } = require('../services/i18n');
const { normalize, like } = require('../services/smartSearch');

const pageSize=25;
const exportLimit=5000;
const tabs={all:'catalogSearchAll',results:'catalogSearchWithResults',empty:'catalogStatsNoResults'};
const types={text:'catalogStatsPhrase',filters:'catalogSearchFiltersOnly'};
const sorts={
    searches:['catalogStatsSearches','searches DESC'],
    results:['catalogSearchWithResults','searches - misses DESC'],
    misses:['catalogStatsNoResults','misses DESC'],
    share:['catalogStatsNoResultsShare','misses / searches DESC'],
    latest:['catalogZeroLast','last_at DESC'],
    phrase:['catalogStatsPhrase','term ASC']
};
let columnCheck;
let checkAgain=0;

function textAvailable() {
    if (columnCheck && checkAgain>Date.now()) return columnCheck;
    checkAgain=Date.now()+30000;
    columnCheck=db.query("SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='site_page_views' AND COLUMN_NAME='catalog_search_text'")
        .then(([rows])=>rows.length===1).catch(error=>{ columnCheck=undefined; throw error; });
    return columnCheck;
}

function invalid() {
    throw Object.assign(new Error('checkRequestParameters'),{status:400});
}

function filters(query) {
    const integer=(key,max,fallback)=>{
        const value=query['sq_'+key];
        if(value===undefined||value==='')return fallback;
        if(typeof value!=='string'||!/^[1-9]\d{0,9}$/.test(value)||Number(value)>max)invalid();
        return Number(value);
    };
    const q=query.sq_q ?? '', language=query.sq_language ?? '', type=query.sq_type ?? '';
    const tab=query.sq_tab ?? 'all', sort=query.sq_sort ?? 'searches';
    if(typeof q!=='string'||q.length>100||/[\p{Cc}]/u.test(q)||
        typeof language!=='string'||(language&&!keys.includes(language))||
        typeof type!=='string'||(type&&!Object.hasOwn(types,type))||
        typeof tab!=='string'||!Object.hasOwn(tabs,tab)||typeof sort!=='string'||!Object.hasOwn(sorts,sort))invalid();
    return {q:normalize(q).replaceAll('\u2019',"'"),language,type,tab,sort,
        country:integer('country',4294967295,null),city:integer('city',4294967295,null),
        category:integer('category',4294967295,null),page:integer('page',100000,1)};
}

function parameters(scope) {
    return new URLSearchParams(Object.entries({
        sq_country:scope.country,sq_city:scope.city,sq_category:scope.category,sq_language:scope.language,
        sq_q:scope.q,sq_type:scope.type,sq_tab:scope.tab==='all'?null:scope.tab,
        sq_sort:scope.sort==='searches'?null:scope.sort,sq_page:scope.page===1?null:scope.page
    }).filter(([,value])=>value!=null&&value!==''));
}

async function report(period,input,exporting=false) {
    if(!await catalog.enabled())return null;
    const [context,hasText,hasReplay]=await Promise.all([dimensions(input),textAvailable(),detailsAvailable()]);
    const {scope}=context;
    const term=hasText ? '(COALESCE(p.catalog_search_text,LOWER(p.catalog_phrase)) COLLATE utf8mb4_bin)' : '(LOWER(p.catalog_phrase) COLLATE utf8mb4_bin)';
    const locale=hasReplay ? 'COALESCE(p.catalog_query_locale,p.locale)' : 'p.locale';
    const joins=hasReplay ? ' LEFT JOIN site_page_views latest ON latest.id=CAST(RIGHT(r.last_event,20) AS UNSIGNED)' : '';
    const predicate=['p.viewed_at>=?','p.viewed_at<?','p.catalog_search_key IS NOT NULL',term+' IS NOT NULL'];
    const args=[period.start,period.end];
    for(const [column,value] of [['p.catalog_country_id',scope.country],['p.catalog_city_id',scope.city],[locale,scope.language]]){
        if(value){predicate.push(column+'=?');args.push(value);}
    }
    if(scope.categories?.length){predicate.push('p.catalog_category_id IN (?)');args.push(scope.categories);}
    if(scope.q){predicate.push(term+" COLLATE utf8mb4_unicode_ci LIKE ? ESCAPE '!'");args.push('%'+like(scope.q)+'%');}
    if(scope.type)predicate.push(term+(scope.type==='filters'?"=''":"<>''"));
    const having={all:'',results:' HAVING searches>misses',empty:' HAVING misses>0'}[scope.tab];
    const ranking=sorts[scope.sort][1]+',term,country_id,city_id,category_id';
    const start=exporting?1:(scope.page-1)*pageSize+1, end=exporting?exportLimit:scope.page*pageSize;
    const [result]=await db.query(
        'WITH grouped AS (SELECT '+term+' AS term,COALESCE(p.catalog_country_id,0) AS country_id,'+
        'COALESCE(p.catalog_city_id,0) AS city_id,COALESCE(p.catalog_category_id,0) AS category_id,'+
        'COUNT(*) AS searches,SUM(p.catalog_empty=1) AS misses,MAX(p.viewed_at) AS last_at,'+
        "MAX(CONCAT(DATE_FORMAT(p.viewed_at,'%Y%m%d%H%i%s%f'),LPAD(p.id,20,'0'))) AS last_event"+
        ' FROM site_page_views p WHERE '+predicate.join(' AND ')+' GROUP BY term,country_id,city_id,category_id'+having+
        '), stats AS (SELECT COUNT(*) AS row_count FROM grouped), ranked AS (SELECT grouped.*,ROW_NUMBER() OVER (ORDER BY '+ranking+') AS rank_no FROM grouped)'+
        " SELECT s.row_count,r.term,r.country_id,r.city_id,r.category_id,r.searches,r.misses,DATE_FORMAT(r.last_at,'%Y-%m-%dT%H:%i:%sZ') AS last_search"+
        (hasReplay?',latest.catalog_replay AS replay':',NULL AS replay')+
        ' FROM stats s LEFT JOIN ranked r ON r.rank_no BETWEEN ? AND ?'+joins+' ORDER BY r.rank_no',
        [...args,start,end]);
    const totalRows=Number(result[0]?.row_count||0);
    const rows=result.filter(row=>row.term!==null).map(row=>{
        const searches=Number(row.searches), misses=Number(row.misses);
        return {...row,searches,misses,results:searches-misses,share:misses/searches};
    });
    return {...context,rows,totalRows,pages:Math.max(1,Math.ceil(totalRows/pageSize)),hasText};
}

module.exports={filters,parameters,report,textAvailable,tabs,types,sorts,exportLimit};


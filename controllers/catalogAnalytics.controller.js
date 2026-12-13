const model = require('../models/catalogReport.model');
const { parsePeriod } = require('../models/siteVisitReport.model');
const { localizeCategories } = require('../models/translations.model');
const { send } = require('../services/analyticsExport');
const smart = require('../services/smartSearch');
const zero = require('../models/catalogZeroResults.model');
const { languages, prefix } = require('../services/i18n');
const searches = require('../models/catalogSearchQueries.model');
const { safeSearchText } = require('../services/catalogSearchText');
const { url:searchUrl } = require('../services/searchFilters');
const { replayPath } = require('../services/catalogSearchMeasurement');

const categoryColumns = ['active','new_listings','category_views','listing_views','visitors','searches','favorites','conversations','deals','completed'];
const cityColumns = ['active','new_listings','sellers','listing_views','searches','favorites','conversations','completed'];
const columnLabels = {
    active:'catalogStatsActive',new_listings:'catalogStatsNew',category_views:'catalogStatsCategoryViews',
    listing_views:'catalogStatsListingViews',visitors:'catalogStatsVisitors',searches:'catalogStatsSearches',
    favorites:'catalogStatsFavorites',conversations:'catalogStatsConversations',deals:'catalogStatsDeals',
    completed:'catalogStatsCompleted',sellers:'catalogStatsSellers'
};

function periodParams(period) {
    const params = new URLSearchParams({period:period.choice});
    if (period.choice==='custom') { params.set('from',period.start); params.set('to',period.last); }
    return params;
}

async function present(period, scope, locals) {
    const data = await model.report(period,scope);
    if (!data) return null;
    const language = locals.contentLocale.language;
    const categories = await localizeCategories([...data.byCategory.values()],language);
    const categoriesById = new Map(categories.map(row=>[Number(row.id),row.name]));
    const name = row => row.type==='category' ? categoriesById.get(row.id) || row.item.name : row.item.name;
    const country = id => {
        const row=data.byCountry.get(Number(id));
        return row ? locals.countryName(row.code,row.name) : '—';
    };
    const cell = (row,key) => {
        if (key==='visitors' && !data.coverage.visitors) return null;
        if (!['active','sellers','supply'].includes(key) && !data.coverage.any) return null;
        return row.current[key];
    };
    const params = periodParams(period);
    for(const [key,value] of model.parameters(data.scope)) params.set(key,value);
    return {
        ...data, name, country, cell, categoriesById, categoryColumns, cityColumns, columnLabels,
        phraseLabel: value=>smart.popularLabel(value,language),
        chart: rows=>({...model.series(rows,data),labels:Object.fromEntries(rows.slice(0,3).map(row=>[row.id,name(row)]))}),
        marketUrl:'/admin/catalog-analytics/market?'+new URLSearchParams([...periodParams(period),
            ...Object.entries({market_country:data.scope.country,market_city:data.scope.city,market_category:data.scope.subcategory||data.scope.category}).filter(([,value])=>value)]),
        exportUrl: (report,format) => '/admin/catalog-analytics/'+report+'/'+format+'?'+params
    };
}


async function presentZero(period, input, locals, exporting=false) {
    const data=await zero.report(period,input,exporting);
    if(!data)return null;
    const language=locals.contentLocale.language;
    const translations=await localizeCategories([...data.byCategory.values()],language);
    const labels=new Map(translations.map(row=>[Number(row.id),row.name]));
    const country=id=>{
        const row=data.byCountry.get(Number(id));
        return row ? locals.countryName(row.code,row.name) : '—';
    };
    const params=periodParams(period);
    for(const [key,value] of zero.parameters(data.scope))params.set(key,value);
    const rows=data.rows.map(row=>({...row,replayUrl:replayPath(row.replay,row.phrase)}));
    return {...data,rows,country,sorts:zero.sorts,hints:zero.hints,languageNames:languages,
        category:id=>labels.get(Number(id))||'—', city:id=>data.byCity.get(Number(id))?.name||'—',
        phraseLabel:phrase=>smart.popularLabel(phrase,language),
        exportUrl:format=>'/admin/catalog-analytics/no-results/'+format+'?'+params};
}

async function exportZero(period,req,res,format) {
    const data=await presentZero(period,zero.filters(req.query),res.locals,true);
    if(!data)return res.status(503).send(res.locals.tr('catalogStatsMigration'));
    if(data.totalRows>zero.exportLimit)return res.status(413).send(res.locals.tr('catalogZeroExportLimit'));
    const tr=res.locals.tr;
    const percent=new Intl.NumberFormat(res.locals.contentLocale.language,{style:'percent',maximumFractionDigits:1});
    const rows=[[tr('analyticsPeriod'),period.start,period.last],[],
        ['catalogStatsPhrase','country','city','category','catalogZeroLanguage','catalogStatsSearches','catalogStatsNoResults',
         'catalogStatsNoResultsShare','catalogZeroLast','catalogStatsChange','catalogZeroHint'].map(key=>tr(key))];
    for(const item of data.rows)rows.push([data.phraseLabel(item.phrase),data.country(item.country_id),data.city(item.city_id),
        data.category(item.category_id),data.languageNames[item.locale] || '—',item.searches,item.misses,
        percent.format(item.share),item.last_search,item.previous==null ? null : item.searches-item.previous,
        data.hints[item.hint] ? tr(data.hints[item.hint]) : null]);
    return send(res,format,'euromarket-no-results-'+period.start+'-'+period.last,'Search',rows);
}

const searchColumns=['catalogStatsPhrase','country','city','category','catalogStatsSearches','catalogSearchWithResults',
    'catalogStatsNoResults','catalogStatsNoResultsShare','catalogZeroLast','catalogSearchReplay'];

async function presentSearches(period,input,locals,exporting=false) {
    const data=await searches.report(period,input,exporting);
    if(!data)return null;
    const language=locals.contentLocale.language;
    const translations=await localizeCategories([...data.byCategory.values()],language);
    const labels=new Map(translations.map(row=>[Number(row.id),row.name]));
    const country=id=>{
        const row=data.byCountry.get(Number(id));
        return row ? locals.countryName(row.code,row.name) : '\u2014';
    };
    const rows=data.rows.flatMap(row=>{
        const term=row.term==='' ? '' : safeSearchText(row.term);
        if(term===null)return [];
        const fallback=searchUrl({search:term,categoryId:row.category_id||null,countryId:row.country_id||null,cityId:row.city_id||null});
        const target=replayPath(row.replay,term,true)||fallback;
        const publicLanguage=locals.publicLanguages?.includes(language) ? language : locals.publicDefault || language;
        return [{...row,term,replayUrl:prefix(publicLanguage,target)}];
    });
    const params=new URLSearchParams([...periodParams(period),...searches.parameters({...data.scope,page:1})]);
    return {...data,rows,country,category:id=>labels.get(Number(id))||'\u2014',city:id=>data.byCity.get(Number(id))?.name||'\u2014',
        sorts:searches.sorts,tabs:searches.tabs,types:searches.types,languageNames:languages,columns:searchColumns,
        exportUrl:(_report,format)=>'/admin/catalog-analytics/searches/'+format+'?'+params};
}

async function exportSearches(period,req,res,format) {
    const data=await presentSearches(period,searches.filters(req.query),res.locals,true);
    const tr=res.locals.tr;
    if(!data)return res.status(503).send(tr('catalogStatsMigration'));
    if(data.totalRows>searches.exportLimit)return res.status(413).send(tr('catalogZeroExportLimit'));
    const percent=new Intl.NumberFormat(res.locals.contentLocale.language,{style:'percent',maximumFractionDigits:1});
    const rows=[[tr('analyticsPeriod'),period.start,period.last],[],searchColumns.map(key=>tr(key))];
    for(const item of data.rows)rows.push([item.term||tr('catalogSearchFiltersOnly'),data.country(item.country_id),data.city(item.city_id),
        data.category(item.category_id),item.searches,item.results,item.misses,percent.format(item.share),item.last_search,item.replayUrl]);
    return send(res,format,'euromarket-searches-'+period.start+'-'+period.last,'Search',rows);
}

async function exportReport(req,res) {
    const {report,format} = req.params;
    if (!['categories','cities','demand','queries','no-results','searches','market'].includes(report) || !['csv','xlsx'].includes(format)) return res.sendStatus(404);
    const period=parsePeriod(req.query);
    if (!period) return res.status(400).send(res.locals.tr('analyticsInvalidPeriod'));
    if (report==='no-results') return exportZero(period,req,res,format);
    if (report==='searches') return exportSearches(period,req,res,format);
    if (report==='market') return require('./marketDemand.controller').exportMarket(period,req,res,format);
    const data=await present(period,model.filters(req.query),res.locals);
    if (!data) return res.status(503).send(res.locals.tr('catalogStatsMigration'));
    const tr=res.locals.tr;
    const percent = new Intl.NumberFormat(res.locals.contentLocale.language,{style:'percent',maximumFractionDigits:1});
    const asPercent=value=>value==null ? null : percent.format(value);
    const rows = [[tr('analyticsPeriod'),period.start,period.last],
        [tr('catalogStatsMetric'),tr(data.metricLabels[data.scope.metric])],
        [tr('country'),data.country(data.scope.country)],
        [tr('city'),data.byCity.get(data.scope.city)?.name || '—'],
        [tr('category'),data.categoriesById.get(data.scope.subcategory||data.scope.category) || '—'],
        [tr('catalogStatsCoverage'),data.coverage.first],
        ...(data.coverage.complete ? [] : [[tr('catalogStatsPartial')]]),[]];
    const categoryName=id=>data.categoriesById.get(Number(id))||'—';
    if (report==='queries') {
        rows.push([tr('catalogStatsPhrase'),tr('category'),tr('country'),tr('city'),tr('catalogStatsSearches'),tr('catalogStatsNoResults')]);
        for (const item of data.phrases) rows.push([data.phraseLabel(item.phrase),categoryName(item.category_id),data.country(item.country_id),
            data.byCity.get(Number(item.city_id))?.name||'—',Number(item.searches),Number(item.empty_searches)]);
    } else if (report==='demand') {
        rows.push([tr('catalogStatsSegment'),tr('category')+' / '+tr('city'),tr('country'),tr('catalogStatsSearches'),tr('catalogStatsStockAtEnd'),
            tr('catalogStatsNoResults'),tr('catalogStatsNoResultsShare'),tr('catalogStatsPerListing'),tr('catalogStatsGap')]);
        for(const item of data.demand) rows.push([tr(item.type==='category'?'category':'city'),data.name(item),
            item.type==='city'?data.country(item.item.country_id):data.country(data.scope.country),
            item.current.searches,item.current.supply,item.current.empty_searches,asPercent(item.noResults),item.perListing,item.gap?tr('catalogStatsGap'):'']);
    } else {
        const byCity=report==='cities';
        const keys=byCity?cityColumns:categoryColumns;
        rows.push([tr(byCity?'city':'category'),tr(byCity?'country':'parentCategory'),
            ...keys.map(key=>tr(columnLabels[key])),tr('catalogStatsChange'),tr('catalogStatsChangePercent')]);
        for(const item of byCity?data.cities:data.categories) rows.push([data.name(item),
            byCity?data.country(item.item.country_id):categoryName(item.item.parent_id),...keys.map(key=>data.cell(item,key)),
            item.change?.value,asPercent(item.change?.ratio)]);
    }
    return send(res,format,'euromarket-catalog-'+report+'-'+period.start+'-'+period.last,'Catalogue',rows);
}

module.exports = { present, presentZero, presentSearches, periodParams, exportReport };

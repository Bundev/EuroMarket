const db = require('../config/db');
const transaction = require('../config/transaction');
const catalog = require('./catalogAnalytics.model');
const { getAllCategories, getCategoryAncestors, getCategoryNavigation } = require('./category.model');

const metricLabels = { views:'catalogStatsViews', searches:'catalogStatsSearches', new_listings:'catalogStatsNew',
    deals:'catalogStatsDeals', completed:'catalogStatsCompleted' };
const sortLabels = { ...metricLabels, active:'catalogStatsActive', category_views:'catalogStatsCategoryViews', visitors:'catalogStatsVisitors',
    sellers:'catalogStatsSellers',favorites:'catalogStatsFavorites',conversations:'catalogStatsConversations',
    empty_searches:'catalogStatsNoResults',growth:'catalogStatsChange' };
const keys = [...catalog.counts,'active','sellers','supply','visitors'];
const cache = new Map();
const zero = () => Object.fromEntries(keys.map(key => [key,0]));
const bad = () => { throw Object.assign(new Error('checkRequestParameters'), {status:400}); };

function filters(query) {
    const readId = key => {
        const value = query[key];
        if (value === undefined || value === '') return null;
        if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value) || Number(value)>4294967295) bad();
        return Number(value);
    };
    const metric = query.catalog_metric ?? 'views', sort = query.catalog_sort ?? 'metric';
    if (typeof metric !== 'string' || !Object.hasOwn(metricLabels,metric) ||
        typeof sort !== 'string' || (sort!=='metric' && !Object.hasOwn(sortLabels,sort))) bad();
    return { country:readId('catalog_country'),city:readId('catalog_city'),category:readId('catalog_category'),
        subcategory:readId('catalog_subcategory'),metric,sort };
}

function parameters(scope) {
    return new URLSearchParams(Object.entries({
        catalog_country:scope.country,catalog_city:scope.city,catalog_category:scope.category,
        catalog_subcategory:scope.subcategory,catalog_metric:scope.metric,catalog_sort:scope.sort
    }).filter(([,value]) => value != null));
}

async function dimensions(input) {
    const [categories,[countries],[cities]] = await Promise.all([
        getAllCategories({includeInactive:true}),db.query('SELECT id,code,name,is_active FROM countries ORDER BY name,id'),
        db.query('SELECT id,country_id,name,is_active FROM cities ORDER BY name,id')
    ]);
    const byCategory = new Map(categories.map(row => [Number(row.id),row]));
    const byCountry = new Map(countries.map(row => [Number(row.id),row]));
    const byCity = new Map(cities.map(row => [Number(row.id),row]));
    const scope = {...input};
    if (scope.country && !byCountry.has(scope.country) || scope.city && !byCity.has(scope.city) ||
        scope.category && !byCategory.has(scope.category) || scope.subcategory && !byCategory.has(scope.subcategory)) bad();
    if (scope.city) {
        const country = Number(byCity.get(scope.city).country_id);
        if (scope.country && scope.country!==country) bad();
        scope.country = country;
    }
    if (scope.subcategory && (!scope.category || scope.category===scope.subcategory ||
        !getCategoryAncestors(byCategory.get(scope.subcategory),byCategory).some(item => Number(item.id)===scope.category))) bad();
    const selected = scope.subcategory || scope.category;
    scope.categories = selected ? getCategoryNavigation(byCategory.get(selected),categories).categoryIds : null;
    return {categories,countries,cities,byCategory,byCountry,byCity,scope};
}

const metricValue = (counts,metric,type) => metric==='views' ? counts.listing_views+(type==='category' ? counts.category_views : 0) : counts[metric];
const difference = (current,previous) => previous==null ? null : { value:current-previous, ratio:previous ? (current-previous)/previous : null };
function periodDays(start,end) {
    const days=[];
    for(let at=Date.parse(start); at<Date.parse(end); at+=catalog.dayMs) days.push(catalog.dayKey(at));
    return days;
}

function aggregate(rows,stock,historical,sellers,visitors,period,coverage,meta) {
    const {scope,byCategory,byCity} = meta;
    const categoryIds = scope.categories && new Set(scope.categories);
    const cat = new Map(), city = new Map();
    const parents = new Map();
    const included = row => (!scope.country || Number(row.country_id)===scope.country) &&
        (!scope.city || Number(row.city_id)===scope.city) && (!categoryIds || categoryIds.has(Number(row.category_id)));
    for (const [id,category] of byCategory) {
        if (categoryIds && !categoryIds.has(id)) continue;
        parents.set(id,getCategoryAncestors(category,byCategory).map(row=>Number(row.id))
            .filter(parent=>!categoryIds || categoryIds.has(parent)));
        cat.set(id,{id,type:'category',item:category,current:zero(),previous:zero(),days:new Map()});
    }
    function recipients(row) {
        if (!included(row)) return [];
        const entries = (parents.get(Number(row.category_id)) || []).map(id=>cat.get(id));
        const id = Number(row.city_id);
        if (id && byCity.has(id)) {
            if (!city.has(id)) city.set(id,{id,type:'city',item:byCity.get(id),current:zero(),previous:zero(),days:new Map()});
            entries.push(city.get(id));
        }
        return entries;
    }
    if (scope.city) city.set(scope.city,{id:scope.city,type:'city',item:byCity.get(scope.city),current:zero(),previous:zero(),days:new Map()});
    for (const row of rows) {
        for (const item of recipients(row)) {
            const inCurrent = row.day>=period.start;
            const values = inCurrent ? item.current : item.previous;
            for (const key of catalog.counts) values[key]+=Number(row[key]);
            if (inCurrent) {
                const byDay = item.days.get(row.day) || zero();
                for (const key of catalog.counts) byDay[key]+=Number(row[key]);
                item.days.set(row.day,byDay);
            }
        }
    }
    for (const [list,key] of [[stock,'active'],[historical,'supply']]) {
        for (const row of list) for (const item of recipients(row)) item.current[key]+=Number(row.listings);
    }
    for (const row of sellers) {
        const item=city.get(Number(row.id));
        if (item) item.current.sellers=Number(row.sellers);
    }
    const active = [...cat.values(),...city.values()];
    for (const item of active) {
        const values = item.current;
        values.visitors = item.type==='category' ? visitors.get(item.id) || 0 : 0;
        if (!coverage.supply) values.supply=null;
        const metric = metricValue(values,scope.metric,item.type);
        item.metric = coverage.any ? metric : null;
        item.change = coverage.compare ? difference(metric,metricValue(item.previous,scope.metric,item.type)) : null;
        item.noResults = values.searches ? values.empty_searches/values.searches : null;
        item.perListing = values.supply ? values.searches/values.supply : null;
        item.gap = coverage.complete && values.searches>=20 && values.supply!==null &&
            (values.supply===0 || item.perListing>=3 || (values.empty_searches>=5 && item.noResults>=0.25));
    }
    const score = item => {
        if (scope.sort==='metric') return item.metric;
        if (scope.sort==='growth') return item.change?.value;
        return metricValue(item.current,scope.sort,item.type);
    };
    const order = (a,b) => (score(b) ?? -1)-(score(a) ?? -1) || a.id-b.id;
    const categories = [...cat.values()].sort(order), cities = [...city.values()].sort(order);
    // Compare siblings at the selected level, so an ancestor and its descendants do not compete in the same ranking.
    const roots = categories.filter(row => !cat.has(Number(row.item.parent_id)));
    const children = scope.category && !scope.subcategory ? categories.filter(row=>Number(row.item.parent_id)===scope.category) : [];
    const topCities = cities.filter(row => row.metric>0);
    const topByMetric = values => [...values].filter(row=>row.metric>0).sort((a,b)=>b.metric-a.metric || a.id-b.id).slice(0,10);
    const growing = cities.filter(row=>row.metric>=20 && row.change?.value>=5 && row.change?.ratio>=0.2)
        .sort((a,b)=>b.change.value-a.change.value || a.id-b.id).slice(0,10);
    const demand = [...categories,...cities].filter(row=>row.current.searches>0)
        .sort((a,b)=>Number(b.gap)-Number(a.gap) || b.current.searches-a.current.searches || a.id-b.id);
    return { categories,cities,roots,topCategories:topByMetric(children.length?children:roots),topCities:topByMetric(topCities),growing,demand };
}

async function collect(period,meta) {
    const {scope} = meta;
    async function read(connection) {
        const [[state]] = await connection.query("SELECT DATE_FORMAT(first_day,'%Y-%m-%d') AS first FROM catalog_analytics_state WHERE id=1");
        if (!state) return null;
        const [days] = await connection.execute(`SELECT DATE_FORMAT(day,'%Y-%m-%d') AS day,activity_at,supply_at
            FROM catalog_analytics_days WHERE day>=? AND day<?`,[period.previousStart,period.end]);
        const snapshots = new Map(days.map(item=>[item.day,item]));
        const rawStart = catalog.dayKey(Date.parse(period.today)-89*catalog.dayMs);
        const readable = day => day>=state.first && (snapshots.get(day)?.activity_at || day>=rawStart);
        const measured = day => readable(day) && (day===period.today || Boolean(snapshots.get(day)?.supply_at));
        const current = periodDays(period.start,period.end), earlier = periodDays(period.previousStart,period.previousEnd);
        const tracked = [...earlier,...current].filter(readable);
        const open = tracked.filter(day=>!snapshots.get(day)?.activity_at);
        const rows = tracked.length ? await catalog.activity(connection,tracked[0],period.end,open,scope) : [];
        const observed = new Set(rows.map(row=>row.day));
        const daysPresent = current.filter(day=>measured(day) || observed.has(day));
        const complete = current.every(measured);
        const coverage = {
            first:state.first, any:daysPresent.length>0, complete,
            compare:complete && earlier.every(measured),
            visitors:current.some(day=>day>=state.first && day>=rawStart),
            supply:period.last===period.today || Boolean(snapshots.get(period.last)?.supply_at), days:daysPresent
        };
        const [stock] = await connection.query(catalog.supplySql);
        let historical=[];
        if (period.last===period.today) historical=stock;
        else if (coverage.supply) [historical] = await connection.execute(
            'SELECT category_id,country_id,city_id,listings FROM catalog_supply_daily WHERE day=?',[period.last]);
        const sellerArgs = [];
        const sellerFilters = [['l.country_id=?',scope.country],['l.city_id=?',scope.city],['l.category_id IN (?)',scope.categories]]
            .filter(([,value])=>value!=null);
        for(const [,value] of sellerFilters) sellerArgs.push(value);
        const [sellers] = await connection.query(`SELECT l.city_id AS id,COUNT(DISTINCT l.user_id) AS sellers ${catalog.supplyFrom}
            AND l.city_id IS NOT NULL ${sellerFilters.map(([sql])=>' AND '+sql).join('')} GROUP BY l.city_id`,sellerArgs);
        const visitors = coverage.visitors ? await catalog.uniqueVisitors(connection,period,scope) : new Map();
        const phrases = coverage.any ? await catalog.terms(connection,daysPresent[0],period.end,open.filter(day=>day>=period.start),scope) : [];
        return { ...meta, ...aggregate(rows,stock,historical,sellers,visitors,period,coverage,meta), coverage, phrases, period, metricLabels,sortLabels };
    }
    return typeof db.getConnection==='function' ? transaction(read) : read(db);
}

async function report(period,input) {
    if (!await catalog.enabled()) return null;
    const key = [period.start,period.end,parameters(input).toString()].join(':');
    if (cache.get(key)?.until>Date.now()) return cache.get(key).data;
    const data = dimensions(input).then(meta=>collect(period,meta));
    cache.set(key,{until:Date.now()+20000,data});
    if (cache.size>18) cache.delete(cache.keys().next().value);
    try { return await data; }
    catch (error) {
        if (cache.get(key)?.data===data) cache.delete(key);
        throw error;
    }
}

function series(rows,data) {
    const selected=rows.slice(0,3);
    const valid = new Set(data.coverage.days);
    const values = periodDays(data.period.start,data.period.end).map(day=>{
        const point={day};
        for(const row of selected) point[row.id]=valid.has(day) ? metricValue(row.days.get(day)||zero(),data.scope.metric,row.type) : null;
        return point;
    });
    return {keys:selected.map(row=>String(row.id)),series:values};
}

module.exports = { report, filters, parameters, series, dimensions };

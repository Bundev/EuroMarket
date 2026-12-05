const db = require('../config/db');
const transaction = require('../config/transaction');
const { publicListing } = require('./listingAnalytics.model');

const dayMs = 86400000;
const dayKey = value => new Date(value).toISOString().slice(0, 10);
const counts = ['category_views','listing_views','searches','empty_searches','favorites','conversations','new_listings','deals','completed'];
const fields = ['day','category_id','country_id','city_id'];
const tableNames = ['catalog_analytics_state','catalog_analytics_days','catalog_activity_daily','catalog_terms_daily','catalog_supply_daily'];
let availability;

async function enabled() {
    if (availability?.until > Date.now()) return availability.promise;
    const promise = db.query(`SELECT
        (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?)) AS tables_found,
        (SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()
            AND TABLE_NAME='site_page_views' AND INDEX_NAME='uq_catalog_visit_search') AS collector_ready`, [tableNames])
        .then(([[row]]) => Number(row.tables_found) === tableNames.length && Number(row.collector_ready) === 1);
    availability = { until: Date.now() + 30000, promise };
    return promise;
}

const numbers = (expressions, fallback = '0') =>
    counts.map(key => (expressions[key] || fallback) + ' AS ' + key).join(',');
const instantDay = field => `DATE(TIMESTAMPADD(SECOND,CAST(FLOOR(UNIX_TIMESTAMP(${field})) AS SIGNED),'1970-01-01'))`;
function activitySelect(at, metric, table, where, utc = true) {
    return `SELECT ${utc ? 'DATE(' + at + ')' : instantDay(at)} AS day,l.category_id,l.country_id,COALESCE(l.city_id,0) AS city_id,
        ${numbers({[metric]:'COUNT(*)'})}
        FROM ${table}
        WHERE ${at}>=${utc ? '?' : 'FROM_UNIXTIME(?)'} AND ${at}<${utc ? '?' : 'FROM_UNIXTIME(?)'} ${where}
        GROUP BY day,l.category_id,l.country_id,COALESCE(l.city_id,0)`;
}

function activityQuery(start, end) {
    const range = [start,end];
    const seconds = range.map(value => Date.parse(value) / 1000);
    const parts = [
        `SELECT DATE(p.viewed_at) AS day,COALESCE(p.catalog_category_id,0) AS category_id,
            COALESCE(p.catalog_country_id,0) AS country_id,COALESCE(p.catalog_city_id,0) AS city_id,
            ${numbers({
                category_views:"SUM(p.page_kind='category')", listing_views:"SUM(p.page_kind='listing')",
                searches:'COUNT(p.catalog_search_key)', empty_searches:'SUM(p.catalog_empty)'
            })}
          FROM site_page_views p WHERE p.viewed_at>=? AND p.viewed_at<?
            AND (p.catalog_search_key IS NOT NULL OR (p.catalog_category_id IS NOT NULL AND p.page_kind IN ('listing','category')))
          GROUP BY DATE(p.viewed_at),COALESCE(p.catalog_category_id,0),COALESCE(p.catalog_country_id,0),COALESCE(p.catalog_city_id,0)`,
        activitySelect('a.occurred_at','favorites','listing_analytics_events a JOIN listings l ON l.id=a.listing_id',"AND a.event_type='favorite_add'"),
        activitySelect('m.created_at','conversations','messages m JOIN conversations c ON c.id=m.conversation_id JOIN listings l ON l.id=c.listing_id',
            'AND m.sender_id=c.buyer_id AND m.id=(SELECT m1.id FROM messages m1 WHERE m1.conversation_id=c.id AND m1.sender_id=c.buyer_id ORDER BY m1.id LIMIT 1)'),
        activitySelect('l.created_at','new_listings','listings l','',false),
        activitySelect('d.created_at','deals','deals d JOIN listings l ON l.id=d.listing_id','',false),
        activitySelect('d.completed_at','completed','deals d JOIN listings l ON l.id=d.listing_id','',false)
    ];
    return {
        sql: `SELECT events.day,category_id,country_id,city_id,${counts.map(key => 'SUM('+key+') AS '+key).join(',')}
            FROM (${parts.join(' UNION ALL ')}) events
            GROUP BY events.day,category_id,country_id,city_id`,
        params: [...range,...range,...range,...seconds,...seconds,...seconds]
    };
}

const termSql = `SELECT DATE(viewed_at) AS day,COALESCE(catalog_category_id,0) AS category_id,
    COALESCE(catalog_country_id,0) AS country_id,COALESCE(catalog_city_id,0) AS city_id,catalog_phrase AS phrase,
    COUNT(*) AS searches,SUM(catalog_empty) AS empty_searches
    FROM site_page_views WHERE viewed_at>=? AND viewed_at<? AND catalog_search_key IS NOT NULL AND catalog_phrase IS NOT NULL
    GROUP BY DATE(viewed_at),COALESCE(catalog_category_id,0),COALESCE(catalog_country_id,0),COALESCE(catalog_city_id,0),catalog_phrase`;

// Same visibility checks as the public catalogue, excluding disabled catalogue dimensions.
const supplyFrom = `FROM listings l JOIN users u ON u.id=l.user_id AND u.status='active'
    JOIN categories c ON c.id=l.category_id AND c.is_active=1
    LEFT JOIN cities ci ON ci.id=l.city_id AND ci.country_id=l.country_id
    WHERE ${publicListing} AND l.expired_at IS NULL AND (l.city_id IS NULL OR ci.is_active=1)`;
const supplySql = `SELECT l.category_id,l.country_id,COALESCE(l.city_id,0) AS city_id,COUNT(*) AS listings
    ${supplyFrom} GROUP BY l.category_id,l.country_id,COALESCE(l.city_id,0)`;

async function prepareDay(connection, day) {
    await connection.execute('INSERT IGNORE INTO catalog_analytics_days(day) VALUES (?)',[day]);
    const [[row]] = await connection.execute('SELECT activity_at,supply_at FROM catalog_analytics_days WHERE day=? FOR UPDATE',[day]);
    return row;
}

async function closeDay(day) {
    const end = dayKey(Date.parse(day)+dayMs);
    await transaction(async connection => {
        const row = await prepareDay(connection, day);
        if (row.activity_at) return;
        const {sql,params} = activityQuery(day,end);
        await connection.execute(`INSERT INTO catalog_activity_daily (${[...fields,...counts].join(',')}) ${sql}`,params);
        await connection.execute('INSERT INTO catalog_terms_daily (day,category_id,country_id,city_id,phrase,searches,empty_searches) '+termSql,[day,end]);
        await connection.execute('UPDATE catalog_analytics_days SET activity_at=UTC_TIMESTAMP(3) WHERE day=?',[day]);
    });
}

async function snapshot() {
    await transaction(async connection => {
        const [[{day}]] = await connection.query("SELECT DATE_FORMAT(UTC_DATE(),'%Y-%m-%d') AS day");
        await prepareDay(connection,day);
        await connection.execute('DELETE FROM catalog_supply_daily WHERE day=?',[day]);
        await connection.execute(`INSERT INTO catalog_supply_daily (day,category_id,country_id,city_id,listings)
            SELECT ?,stock.* FROM (${supplySql}) stock`,[day]);
        await connection.execute('UPDATE catalog_analytics_days SET supply_at=UTC_TIMESTAMP(3) WHERE day=?',[day]);
    });
}

async function maintain() {
    if (!await enabled()) return;
    const [[{first,last,today}]] = await db.query(`SELECT DATE_FORMAT(first_day,'%Y-%m-%d') AS first,
        DATE_FORMAT((SELECT MAX(day) FROM catalog_analytics_days WHERE activity_at IS NOT NULL),'%Y-%m-%d') AS last,
        DATE_FORMAT(UTC_DATE(),'%Y-%m-%d') AS today FROM catalog_analytics_state WHERE id=1`);
    const at = Date.parse(today);
    const since = Math.max(Date.parse(first),last ? Date.parse(last)+dayMs : 0,at-89*dayMs);
    await snapshot();
    for (let day=since; day<at && day<since+7*dayMs; day+=dayMs) await closeDay(dayKey(day));
}

const dateString = "DATE_FORMAT(day,'%Y-%m-%d') AS day";
function groupFilter(scope) {
    const groups = [
        ['country_id=?',scope.country],['city_id=?',scope.city],['category_id IN (?)',scope.categories]
    ].filter(([,value])=>value!=null);
    return { where:groups.map(([sql])=>' AND '+sql).join(''), values:groups.map(([,value])=>value) };
}

async function activity(connection,start,end,openDays,scope) {
    const {where,values}=groupFilter(scope);
    const [daily] = await connection.query(
        `SELECT ${dateString},category_id,country_id,city_id,${counts.join(',')}
         FROM catalog_activity_daily WHERE day>=? AND day<? ${where}`,[start,end,...values]);
    if (openDays.length) {
        const query = activityQuery(openDays[0],end);
        const [current] = await connection.query(
            `SELECT ${dateString},category_id,country_id,city_id,${counts.join(',')}
             FROM (${query.sql}) raw WHERE raw.day IN (?) ${where}`,[...query.params,openDays,...values]);
        daily.push(...current);
    }
    return daily;
}

async function terms(connection,start,end,openDays,scope) {
    const {where,values}=groupFilter(scope);
    const columns = 'category_id,country_id,city_id,phrase,searches,empty_searches';
    const rollups = `SELECT ${columns} FROM catalog_terms_daily WHERE day>=? AND day<? ${where}`;
    const live = openDays.length ? ` UNION ALL SELECT ${columns} FROM (${termSql}) raw WHERE day IN (?) ${where}` : '';
    const [rows] = await connection.query(`SELECT category_id,country_id,city_id,phrase,SUM(searches) AS searches,SUM(empty_searches) AS empty_searches
        FROM (${rollups}${live}) terms GROUP BY category_id,country_id,city_id,phrase HAVING SUM(searches)>=5
        ORDER BY searches DESC,phrase,category_id,country_id,city_id LIMIT 100`,
    [start,end,...values,...(openDays.length ? [openDays[0],end,openDays,...values] : [])]);
    return rows;
}

async function uniqueVisitors(connection, period, scope) {
    const conditions = ['p.viewed_at>=? AND p.viewed_at<?',"p.page_kind IN ('category','listing')",'p.catalog_category_id IS NOT NULL'];
    const args = [period.start,period.end];
    for (const [key,value] of [['catalog_country_id',scope.country],['catalog_city_id',scope.city]]) {
        if (value) { conditions.push('p.'+key+'=?'); args.push(value); }
    }
    if (scope.categories) { conditions.push('p.catalog_category_id IN (?)'); args.push(scope.categories); }
    const [rows] = await connection.query(`WITH RECURSIVE tree(leaf,ancestor) AS (
        SELECT id,id FROM categories
        UNION DISTINCT
        SELECT t.leaf,c.parent_id FROM tree t JOIN categories c ON c.id=t.ancestor WHERE c.parent_id IS NOT NULL
    )
    SELECT t.ancestor AS id,COUNT(DISTINCT v.visitor_hash) AS visitors
    FROM site_page_views p JOIN tree t ON t.leaf=p.catalog_category_id JOIN site_visits v ON v.id=p.visit_id
    WHERE ${conditions.join(' AND ')} GROUP BY t.ancestor`,args);
    return new Map(rows.map(row => [Number(row.id),Number(row.visitors)]));
}

module.exports = { enabled, maintain, closeDay, snapshot, counts, dayKey, dayMs, supplyFrom, supplySql, activity, terms, uniqueVisitors };

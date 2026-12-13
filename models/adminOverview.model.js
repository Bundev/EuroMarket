const db = require('../config/db');
const { read } = require('../services/overviewSnapshots');
const { platformTimeline } = require('./listingAnalytics.model');

const dayMs = 86400000;
const tracked = ['views','favorites','phones'];
const metrics = ['registrations','created','published',...tracked,'contacts','deals'];

async function daily(start, end) {
    const [rows] = await db.execute(`
        SELECT 'registrations' AS kind,DATE_FORMAT(created_at,'%Y-%m-%d') AS day,COUNT(*) AS total
            FROM users WHERE created_at>=? AND created_at<? GROUP BY day
        UNION ALL SELECT 'created',DATE_FORMAT(created_at,'%Y-%m-%d'),COUNT(*)
            FROM listings WHERE created_at>=? AND created_at<? GROUP BY DATE_FORMAT(created_at,'%Y-%m-%d')
        UNION ALL SELECT 'published',DATE_FORMAT(published_at,'%Y-%m-%d'),COUNT(*)
            FROM listings WHERE published_at>=? AND published_at<? GROUP BY DATE_FORMAT(published_at,'%Y-%m-%d')
        UNION ALL SELECT 'deals',DATE_FORMAT(created_at,'%Y-%m-%d'),COUNT(*)
            FROM deals WHERE created_at>=? AND created_at<? GROUP BY DATE_FORMAT(created_at,'%Y-%m-%d')
        `,[start,end,start,end,start,end,start,end]);
    return rows;
}

async function snapshot() {
    const [statuses,countries,categories] = await Promise.all([
        db.query('SELECT status,COUNT(*) AS total FROM listings GROUP BY status'),
        db.query(`SELECT c.id,c.code,c.name,t.total FROM
            (SELECT country_id,COUNT(*) AS total FROM listings GROUP BY country_id) t
            JOIN countries c ON c.id=t.country_id ORDER BY t.total DESC,c.id`),
        db.query(`SELECT c.id,c.name,t.total FROM
            (SELECT category_id,COUNT(*) AS total FROM listings GROUP BY category_id ORDER BY total DESC,category_id LIMIT 10) t
            JOIN categories c ON c.id=t.category_id ORDER BY t.total DESC,c.id`)
    ]);
    return {statuses:Object.fromEntries(statuses[0].map(row=>[row.status,Number(row.total)])),
        countries:countries[0],categories:categories[0]};
}

async function attention() {
    const [[row]]=await db.query(`SELECT
            (SELECT COUNT(*) FROM listings WHERE status='pending_review' AND (published_at IS NOT NULL OR review_decided_at IS NOT NULL)) AS repeatReviews,
            (SELECT COUNT(*) FROM support_tickets WHERE status IN ('open','waiting_support','in_progress') AND
                (block_id IS NOT NULL OR listing_review_version IS NOT NULL)) AS appeals,
            (SELECT COUNT(*) FROM support_tickets WHERE status='waiting_support') AS waitingSupport`);
    return row;
}

async function latest() {
    const [users,listings,activity] = await Promise.all([
        db.query('SELECT id,name,role,status,created_at FROM users ORDER BY created_at DESC,id DESC LIMIT 5'),
        db.query(`SELECT l.id,l.title,l.price,l.currency,l.status,l.moderation_locked,l.created_at,u.name AS seller,u.id AS seller_id,
            (SELECT image_path FROM listing_images WHERE listing_id=l.id ORDER BY sort_order,id LIMIT 1) AS image
            FROM (SELECT id,title,price,currency,status,moderation_locked,created_at,user_id FROM listings ORDER BY created_at DESC,id DESC LIMIT 5) l
            JOIN users u ON u.id=l.user_id ORDER BY l.created_at DESC,l.id DESC`),
        db.query(`SELECT * FROM (
            (SELECT 'registration' AS kind,id,id AS target,name AS label,created_at AS at FROM users ORDER BY created_at DESC,id DESC LIMIT 12)
            UNION ALL (SELECT 'listing',id,id,title,created_at FROM listings ORDER BY created_at DESC,id DESC LIMIT 12)
            UNION ALL (SELECT 'publication',id,id,title,published_at FROM listings WHERE published_at IS NOT NULL ORDER BY published_at DESC,id DESC LIMIT 12)
            UNION ALL (SELECT 'support',id,id,subject,created_at FROM support_tickets ORDER BY created_at DESC,id DESC LIMIT 12)
            UNION ALL (SELECT action,id,target_id,admin_name,created_at FROM admin_logs ORDER BY created_at DESC,id DESC LIMIT 12)
        ) feed ORDER BY at DESC,kind,id DESC LIMIT 12`)
    ]);
    return {users:users[0],listings:listings[0],activity:activity[0]};
}

async function timeline(period) {
    const start = period.previous ?? period.start;
    const [activity,history] = await Promise.all([
        platformTimeline(start,period.end,period.minimum),daily(start,period.end)
    ]);
    const byDay = new Map();
    function merge(day, values) {
        byDay.set(day,{...byDay.get(day),...values});
    }
    for (const row of history) merge(row.day,{[row.kind]:Number(row.total)});
    for (const row of activity.rows) merge(row.day,Object.fromEntries(tracked.map(key=>[key,Number(row[key])])));
    for (const row of activity.contacts) merge(row.day,{contacts:Number(row.contacts)});
    const days = [];
    for(let timestamp=Date.parse(start);timestamp<Date.parse(period.end);timestamp+=dayMs){
        const day = new Date(timestamp).toISOString().slice(0,10);
        const row = byDay.get(day);
        days.push({day,...Object.fromEntries(metrics.map(key=>[key,
            row?.[key] ?? (tracked.includes(key) && (!activity.firstDay || day<activity.firstDay) ? null : 0)]))});
    }
    const series = days.filter(row=>row.day>=period.start);
    const prior = days.filter(row=>row.day<period.start);
    const totals = {};
    const changes = {};
    for(const key of metrics){
        const known = series.filter(row=>row[key]!==null);
        const total = known.length ? known.reduce((sum,row)=>sum+row[key],0) : null;
        totals[key] = known.length<series.length && total===0 ? null : total;
        const baseline = prior.reduce((sum,row)=>sum+(row[key] ?? 0),0);
        changes[key] = baseline>0 && known.length===series.length && prior.every(row=>row[key]!==null) ?
            (total-baseline)/baseline : null;
    }
    return {series,totals,changes,trackingIncomplete:!activity.firstDay || activity.firstDay>period.start};
}

async function overview(period) {
    const key=JSON.stringify([period.start,period.end,period.previous,period.minimum]);
    const [periodStats,stock,recent,tasks]=await Promise.all([
        read('timeline:'+key,()=>timeline(period)),read('stock',snapshot),latest(),attention()
    ]);
    return {...stock.value,...periodStats.value,...recent,attention:tasks,updatedAt:Math.min(stock.at,periodStats.at)};
}

module.exports = { overview };

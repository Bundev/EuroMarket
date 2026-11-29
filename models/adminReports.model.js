const db = require('../config/db');

const sources = {
    listing: {
        table: 'reports', state: 'r.status', author: 'r.author_id', object: 'r.listing_id', accused: 'l.user_id',
        title: 'l.title', comment: 'r.comment', reviewed: 'r.reviewed_at', decision: 'r.review_reason', version: 'NULL',
        join: 'LEFT JOIN listings l ON l.id=r.listing_id', audit: ['report_accepted','report_rejected']
    },
    seller: {
        table: 'seller_reports', state: 'r.status', author: 'r.author_id', object: 'r.seller_id', accused: 'r.seller_id',
        title: 'accused.name', comment: 'r.comment', reviewed: 'r.reviewed_at', decision: 'NULL', version: 'NULL',
        join: '', audit: ['seller_report_accepted','seller_report_dismissed']
    },
    review: {
        table: 'review_reports', state: "IF(r.resolved_at IS NULL,'open','closed')", author: 'r.reporter_id',
        object: 'r.deal_id', accused: 'd.buyer_id', title: 'l.title', comment: 'NULL', reviewed: 'r.resolved_at',
        decision: 'NULL', version: 'v.moderation_version',
        join: 'JOIN reviews v ON v.deal_id=r.deal_id JOIN deals d ON d.id=r.deal_id LEFT JOIN listings l ON l.id=d.listing_id'
    }
};

function source(type) {
    const config = sources[type];
    const key = type === 'review' ? config.object : 'r.id';
    const from = 'FROM ' + config.table + ' r ' + config.join +
        ' LEFT JOIN users reporter ON reporter.id=' + config.author +
        ' LEFT JOIN users accused ON accused.id=' + config.accused;
    const fields = [
        key + ' AS id', config.object + ' AS object_id', config.title + ' AS object_name',
        config.author + ' AS author_id', config.accused + ' AS accused_id', 'reporter.name AS author_name',
        'accused.name AS accused_name', config.state + ' AS status', config.comment + ' AS comment',
        config.reviewed + ' AS reviewed_at', config.decision + ' AS decision', config.version + ' AS version',
        'r.reason', 'r.created_at'
    ];
    if (type === 'listing') fields.push("(SELECT image_path FROM listing_images WHERE listing_id=l.id ORDER BY sort_order,id LIMIT 1) AS image_path");
    return { config, key, from, fields:fields.join(', ') };
}

async function queue(type, filters, requestedPage) {
    const { config, key, from, fields } = source(type);
    const where = [], params = [];
    const add = (condition, ...values) => { where.push(condition); params.push(...values); };
    if (filters.search) {
        add('(CAST(' + key + ' AS CHAR)=? OR CAST(' + config.object + ' AS CHAR)=? OR CAST(' + config.author +
            ' AS CHAR)=? OR CAST(' + config.accused + ' AS CHAR)=? OR LOCATE(?, ' + config.title +
            ')>0 OR LOCATE(?, reporter.name)>0 OR LOCATE(?, accused.name)>0)',
            ...Array(7).fill(filters.search));
    }
    if (filters.status) add(config.state + '=?', filters.status);
    if (filters.reason) add(type === 'review' ? 'LOCATE(?,r.reason)>0' : 'r.reason=?', filters.reason);
    if (filters.from) add('r.created_at>=?', filters.from);
    if (filters.to) add('r.created_at<DATE_ADD(?,INTERVAL 1 DAY)', filters.to);
    const scope = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const [[[count]], [groups]] = await Promise.all([
        db.execute('SELECT COUNT(*) AS total ' + from + scope, params),
        db.query('SELECT ' + config.state + ' AS status, COUNT(*) AS total FROM ' + config.table + ' r GROUP BY status')
    ]);
    const totalPages = Math.max(1, Math.ceil(count.total / 20));
    const page = Math.min(requestedPage, totalPages);
    const direction = filters.sort === 'oldest' ? 'ASC' : 'DESC';
    const [items] = await db.execute('SELECT ' + fields + ' ' + from + scope +
        ' ORDER BY r.created_at ' + direction + ',' + key + ' ' + direction +
        (type === 'review' ? ',r.reporter_id ' + direction : '') + ' LIMIT 20 OFFSET ?', [...params, (page-1)*20]);
    return { items, page, totalPages, counts: Object.fromEntries(groups.map(row=>[row.status,Number(row.total)])) };
}

async function detail(type, id, author) {
    const { config, key, from, fields } = source(type);
    const review = type === 'review';
    const [[item]] = await db.execute('SELECT ' + fields + ' ' + from + ' WHERE ' + key + '=?' +
        (review ? ' AND r.reporter_id=?' : ''), review ? [id, author] : [id]);
    if (!item) return null;
    let history = [];
    if (item.reviewed_at && !review) {
        [history] = await db.execute('SELECT admin_name,reason,created_at FROM admin_logs WHERE target_id=? AND (' +
            config.audit.map(() => 'action=?').join(' OR ') + ') ORDER BY id ASC LIMIT 1', [id, ...config.audit]);
    }
    return { item, history };
}

module.exports = { queue, detail };

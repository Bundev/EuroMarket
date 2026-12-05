const db = require('../config/db');
const referrals = require('./referral.model');
const { decode } = require('../services/registrationSources');

const dateIso = field => `DATE_FORMAT(${field},'%Y-%m-%dT%H:%i:%sZ')`;
const rows = async (sql, params) => (await db.execute(sql, params))[0];
const dayMs = 86400000;
const num = value => Number(value || 0);

const joins = `LEFT JOIN registration_attributions a ON a.user_id=u.id
    LEFT JOIN referral_invitations i ON i.invitee_id=u.id
    LEFT JOIN referral_codes c ON c.id=i.code_id`;

function registrationFilter({ source, campaign, ref }, installed) {
    const clauses = [], params = [];
    if (source) {
        if (installed) {
            clauses.push(source === 'unknown' ? "(a.first_source='unknown' OR a.user_id IS NULL)" : 'a.first_source=?');
            if (source !== 'unknown') params.push(source);
        } else if (source !== 'unknown') clauses.push('1=0');
    }
    if (campaign) {
        clauses.push(installed ? 'a.campaign=?' : '1=0');
        if (installed) params.push(campaign);
    }
    if (ref) {
        clauses.push(installed ? 'c.code=?' : '1=0');
        if (installed) params.push(ref);
    }
    return { clauses, params };
}

function periodOfUsers(start, end) {
    return [Date.parse(start) / 1000, Date.parse(end) / 1000];
}

function timeline(period, values, defaults) {
    const indexed = new Map(values.map(row => [row.day, row]));
    const series = [];
    for (let at = Date.parse(period.start); at < Date.parse(period.end); at += dayMs) {
        const day = new Date(at).toISOString().slice(0, 10);
        const counts = indexed.get(day) || {};
        series.push({ day, ...Object.fromEntries(defaults.map(key => [key, num(counts[key])])) });
    }
    return series;
}

async function registrations(period, filters = {}) {
    const installed = await referrals.installed();
    const source = installed ? "COALESCE(a.first_source,'unknown')" : "'unknown'";
    const campaignSelect = installed ? "(a.campaign IS NOT NULL OR a.first_source='campaign' OR JSON_VALUE(a.last_touch,'$.source')='campaign')" : '0';
    const { clauses, params } = registrationFilter(filters, installed);
    const base = 'FROM users u ' + (installed ? joins : '') +
        ' WHERE u.created_at>=FROM_UNIXTIME(?) AND u.created_at<FROM_UNIXTIME(?)' +
        clauses.map(clause => ' AND ' + clause).join('');
    const bounds = [...periodOfUsers(period.start, period.end), ...params];
    const ensureConversion = installed && !clauses.length && await require('../services/siteVisits').enabled().catch(() => false);
    const [groups, previous, daily, campaigns, linked] = await Promise.all([
        rows(`SELECT ${source} AS source,COUNT(*) AS total,COALESCE(SUM(${campaignSelect}),0) AS campaigns,
            ${installed ? 'COUNT(i.invitee_id)' : '0'} AS invitations ${base} GROUP BY source ORDER BY total DESC,source`, bounds),
        rows('SELECT COUNT(*) AS total ' + base, [...periodOfUsers(period.previousStart, period.previousEnd), ...params]),
        rows(`SELECT DATE_FORMAT(TIMESTAMPADD(SECOND,UNIX_TIMESTAMP(u.created_at),'1970-01-01'),'%Y-%m-%d') AS day,
            COUNT(*) AS registrations ${base} GROUP BY day ORDER BY day`, bounds),
        installed ? rows('SELECT a.campaign AS campaign,COUNT(*) AS total ' + base +
            ' AND a.campaign IS NOT NULL GROUP BY a.campaign ORDER BY total DESC,a.campaign', bounds) : [],
        ensureConversion ? rows(
            `SELECT COUNT(*) AS visits,COUNT(l.visit_id) AS converted FROM site_visits v
             LEFT JOIN (
                SELECT DISTINCT a.visit_id FROM registration_attributions a JOIN users u ON u.id=a.user_id
                WHERE a.visit_id IS NOT NULL AND u.created_at>=FROM_UNIXTIME(?) AND u.created_at<FROM_UNIXTIME(?)
             ) l ON l.visit_id=v.id WHERE v.started_at>=? AND v.started_at<?
               AND v.started_at>=(SELECT attribution_started_at FROM referral_settings WHERE id=1)`,
            [...bounds, period.start, period.end]
        ) : []
    ]);
    return {
        installed, sources: groups.map(row => ({ source: row.source, total: num(row.total) })),
        total: groups.reduce((sum, row) => sum + num(row.total), 0),
        invites: groups.reduce((sum, row) => sum + num(row.invitations), 0),
        campaigns: groups.reduce((sum, row) => sum + num(row.campaigns), 0),
        previous: num(previous[0]?.total),
        series: timeline(period, daily, ['registrations']),
        campaignRows: campaigns.map(row => ({ campaign: row.campaign, total: num(row.total) })),
        conversion: linked.length && num(linked[0].converted) ? {
            converted: num(linked[0].converted), total: num(linked[0].visits)
        } : null
    };
}

async function userAttribution(userId) {
    if (!await referrals.installed()) return null;
    const [row] = await rows(
        `SELECT a.first_source,a.first_touch,a.last_touch,a.campaign,c.code,i.inviter_id,owner.name AS inviter
         FROM users u ${joins} LEFT JOIN users owner ON owner.id=i.inviter_id WHERE u.id=?`, [userId]
    );
    return row && { ...row, first: decode(row.first_touch), last: decode(row.last_touch) };
}

async function countPage(from, params, page, select, order) {
    const [count] = await rows('SELECT COUNT(*) AS total ' + from, params);
    const total = num(count.total);
    const totalPages = Math.max(1, Math.ceil(total / 20));
    page = Math.min(page, totalPages);
    const items = await rows(select + ' ' + from + ' ORDER BY ' + order + ' LIMIT 20 OFFSET ?',
        [...params, (page - 1) * 20]);
    return { items, total, page, totalPages };
}

async function personal(codeId, page) {
    const from = 'FROM referral_invitations WHERE code_id=?';
    const [summary, history, traffic] = await Promise.all([
        rows(`SELECT COUNT(*) AS registrations,COALESCE(SUM(status='confirmed'),0) AS confirmed ${from}`, [codeId]),
        countPage(from, [codeId], page,
            `SELECT status,${dateIso('created_at')} AS created_at,${dateIso('decided_at')} AS decided_at`, 'created_at DESC,invitee_id DESC'),
        rows('SELECT COALESCE(SUM(clicks),0) AS clicks FROM referral_click_totals WHERE code_id=?', [codeId])
    ]);
    return { ...history, ...summary[0], ...traffic[0] };
}

function codeFilters(filters, prefix = 'c') {
    const clauses = [], params = [];
    if (filters.q) {
        const pattern = '%' + filters.q.replace(/[!%_]/g, '!$&') + '%';
        clauses.push(`(CAST(${prefix}.code AS CHAR CHARACTER SET utf8mb4) LIKE ? ESCAPE '!' OR u.name LIKE ? ESCAPE '!' OR ${prefix}.owner_id=?)`);
        const id = /^[1-9]\d{0,9}$/.test(filters.q) ? Number(filters.q) : 0;
        params.push(pattern, pattern, id);
    }
    if (filters.code) {
        clauses.push(prefix + '.code=?');
        params.push(filters.code);
    }
    if (filters.codeStatus) {
        clauses.push(prefix + '.is_active=?');
        params.push(filters.codeStatus === 'active' ? 1 : 0);
    }
    return { where: clauses.length ? ' AND ' + clauses.join(' AND ') : '', params };
}

function inviteStatusFilter(status) {
    if (status === 'flagged') return { where: ' AND i.review_flag IS NOT NULL', params: [] };
    return status ? { where: ' AND i.status=?', params: [status] } : { where: '', params: [] };
}

async function codes(period, filters, page) {
    const { where, params } = codeFilters(filters);
    const order = { newest: 'c.id DESC', clicks: 'clicks DESC,c.id DESC',
        registrations: 'registrations DESC,c.id DESC', confirmed: 'confirmed DESC,c.id DESC', code: 'c.code,c.id' };
    const [count] = await rows('SELECT COUNT(*) AS total FROM referral_codes c LEFT JOIN users u ON u.id=c.owner_id WHERE 1=1' + where, params);
    const total = num(count.total);
    const totalPages = Math.max(1, Math.ceil(total / 20));
    page = Math.min(page, totalPages);
    const items = await rows(
        `SELECT c.id,c.owner_id,c.code,c.is_active,u.name,${dateIso('c.created_at')} AS created_at,
            COALESCE(t.clicks,0) AS clicks,COALESCE(r.registrations,0) AS registrations,COALESCE(r.confirmed,0) AS confirmed
         FROM referral_codes c LEFT JOIN users u ON u.id=c.owner_id
         LEFT JOIN (SELECT code_id,SUM(clicks) AS clicks FROM referral_click_totals WHERE day>=? AND day<? GROUP BY code_id) t ON t.code_id=c.id
         LEFT JOIN (SELECT code_id,COUNT(*) AS registrations,COALESCE(SUM(status='confirmed'),0) AS confirmed
            FROM referral_invitations WHERE created_at>=? AND created_at<? GROUP BY code_id) r ON r.code_id=c.id
         WHERE 1=1${where} ORDER BY ${order[filters.sort]} LIMIT 20 OFFSET ?`,
        [period.start, period.end, period.start, period.end, ...params, (page - 1) * 20]
    );
    return { items, total, page, totalPages };
}

async function invitations(period, filters, page) {
    const code = codeFilters(filters), status = inviteStatusFilter(filters.inviteStatus);
    return countPage(
        `FROM referral_invitations i JOIN referral_codes c ON c.id=i.code_id LEFT JOIN users u ON u.id=c.owner_id
         JOIN users invited ON invited.id=i.invitee_id WHERE i.created_at>=? AND i.created_at<?${code.where}${status.where}`,
        [period.start, period.end, ...code.params, ...status.params], page,
        `SELECT i.invitee_id,i.inviter_id,i.status,i.review_flag,c.code,u.name,
            invited.name AS invitee_name,${dateIso('i.created_at')} AS created_at,${dateIso('i.decided_at')} AS decided_at`,
        'i.created_at DESC,i.invitee_id DESC'
    );
}

async function programStats(period, filters) {
    const code = codeFilters(filters), state = inviteStatusFilter(filters.inviteStatus);
    const codesFrom = 'JOIN referral_codes c ON c.id=t.code_id LEFT JOIN users u ON u.id=c.owner_id';
    const inviteFrom = 'FROM referral_invitations i JOIN referral_codes c ON c.id=i.code_id LEFT JOIN users u ON u.id=c.owner_id';
    const inRange = 'i.created_at>=? AND i.created_at<?' + code.where + state.where;
    const inviteParams = [period.start, period.end, ...code.params, ...state.params];
    const [participants, clicks, invites, conversions, leaders] = await Promise.all([
        rows('SELECT COUNT(c.owner_id) AS total FROM referral_codes c LEFT JOIN users u ON u.id=c.owner_id WHERE 1=1' + code.where, code.params),
        rows('SELECT COALESCE(SUM(t.clicks),0) AS total FROM referral_click_totals t ' + codesFrom +
            ' WHERE t.day>=? AND t.day<?' + code.where, [period.start, period.end, ...code.params]),
        rows(`SELECT DATE_FORMAT(i.created_at,'%Y-%m-%d') AS day,i.status AS status,COUNT(*) AS total
            ${inviteFrom} WHERE ${inRange} GROUP BY day,status ORDER BY day,status`, inviteParams),
        rows('SELECT COUNT(DISTINCT i.click_id) AS total ' + inviteFrom +
            ' WHERE ' + inRange + ' AND i.click_day>=? AND i.click_day<?', [...inviteParams, period.start, period.end]),
        rows(`SELECT c.owner_id,u.name,c.code,COUNT(*) AS registrations,COALESCE(SUM(i.status='confirmed'),0) AS confirmed
            ${inviteFrom} WHERE ${inRange} GROUP BY c.owner_id,u.name,c.code
            ORDER BY confirmed DESC,registrations DESC,c.code LIMIT 8`, inviteParams)
    ]);
    const byStatus = Object.fromEntries(Object.keys(referrals.statusLabels).map(status => [status, 0]));
    const dayCounts = new Map();
    for (const row of invites) {
        const count = num(row.total);
        byStatus[row.status] += count;
        const aggregate = dayCounts.get(row.day) || { day: row.day, registrations: 0, confirmed: 0 };
        aggregate.registrations += count;
        if (row.status === 'confirmed') aggregate.confirmed += count;
        dayCounts.set(row.day, aggregate);
    }
    return {
        participants: num(participants[0].total), clicks: num(clicks[0].total), converted: num(conversions[0].total),
        registrations: Object.values(byStatus).reduce((sum, count) => sum + count, 0), confirmed: byStatus.confirmed,
        byStatus, series: timeline(period, [...dayCounts.values()], ['registrations', 'confirmed']), leaders
    };
}

async function audit(page) {
    return countPage("FROM admin_logs WHERE action LIKE 'referral!_%' ESCAPE '!'", [], page,
        'SELECT id,admin_name,action,target_id,reason,created_at,before_state,after_state', 'id DESC');
}

module.exports = { joins, registrationFilter, periodOfUsers, registrations, userAttribution, personal, codes, invitations, programStats, audit };

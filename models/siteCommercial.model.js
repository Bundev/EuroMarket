const db = require('../config/db');
const transaction = require('../config/transaction');
const { translate } = require('../services/i18n');
const { insertEvent } = require('./notification.model');
const { fail } = require('../services/siteCommercialInput');

const statuses = {
    advertising: ['new','review','negotiation','approved','rejected','completed'],
    partners: ['new','review','negotiation','approved','rejected','paused','completed']
};
const transitions = {
    new:['review','rejected'], review:['negotiation','approved','rejected'],
    negotiation:['review','approved','rejected'], approved:['paused','completed'],
    rejected:['review'], paused:['approved','completed'], completed:[]
};
const json = value => typeof value === 'string' ? JSON.parse(value) : value;

async function whenInstalled(work, fallback) {
    try { return await work(); }
    catch(error) {
        if (error.code === 'ER_NO_SUCH_TABLE') return fallback;
        throw error;
    }
}

async function audit(connection, admin, action, target, before = null, after = null) {
    await connection.execute(`INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state)
        VALUES (?,?,UUID(),?,?,'',?,?)`,[admin.id,admin.name,action,target,JSON.stringify(before),JSON.stringify(after)]);
}

async function page(page, locale, preview = false) {
    return whenInstalled(async () => {
        const [[row]] = await db.execute(`SELECT id,content FROM site_information_revisions
            WHERE page=? AND locale=? AND state=? ORDER BY id DESC LIMIT 1`,[page,locale,preview?'draft':'published']);
        return row ? {...row,content:json(row.content)} : null;
    },null);
}

async function publish(admin, page, locale, mode, content, revision) {
    return transaction(async connection => {
        if (revision) {
            const [[previous]] = await connection.execute(
                'SELECT content FROM site_information_revisions WHERE id=? AND page=? AND locale=?',
                [revision,page,locale]);
            if (!previous) fail(404);
            content = json(previous.content);
        }
        if (content.image) {
            const [[image]] = await connection.execute('SELECT id FROM site_public_images WHERE id=?',[content.image]);
            if (!image) fail();
        }
        const [row] = await connection.execute('INSERT INTO site_information_revisions(page,locale,state,content,admin_id) VALUES (?,?,?,?,?)',
            [page,locale,mode,JSON.stringify(content),admin.id]);
        await audit(connection,admin,'site_info_'+mode,row.insertId,null,{page,locale,revision});
    });
}

async function catalog(language = 'ru') {
    const [[countries],[cities],[categories]] = await Promise.all([
        db.query('SELECT code,name,currency FROM countries WHERE is_active=1 ORDER BY name'),
        db.query('SELECT ci.id,ci.name,c.code FROM cities ci JOIN countries c ON c.id=ci.country_id WHERE ci.is_active=1 AND c.is_active=1 ORDER BY ci.name'),
        db.execute('SELECT c.id,COALESCE(t.name,c.name) AS name FROM categories c LEFT JOIN category_translations t ON t.category_id=c.id AND t.locale=? WHERE c.is_active=1 ORDER BY name',[language])
    ]);
    return {countries,cities,categories};
}

async function submit(kind, actor, key, contact, company, data) {
    return transaction(async connection => {
        const [created] = await connection.execute(`INSERT INTO site_commercial_requests
            (kind,user_id,request_key,contact_name,email,company,details) VALUES (?,?,?,?,?,?,?)
            ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`,
        [kind,actor,key,contact.name,contact.email,company,JSON.stringify({...data,phone:contact.phone})]);
        const [[row]] = await connection.execute('SELECT id,kind,user_id,email FROM site_commercial_requests WHERE id=?',[created.insertId]);
        if (row.kind!==kind || Number(row.user_id)!==Number(actor) || row.email!==contact.email) fail(409);
        const eventKey = 'commercial:new:'+row.id;
        await connection.execute(`INSERT INTO notifications(user_id,event_key,type,text,link)
            SELECT id,?,'listing_status',?,? FROM users WHERE role='admin' AND status='active'
            ON DUPLICATE KEY UPDATE notifications.id=notifications.id`,
        [eventKey,translate('ru',kind==='advertising'?'siteAdRequestNew':'sitePartnerRequestNew'),'/admin/'+kind+'/requests/'+row.id]);
        return row.id;
    });
}

async function advance(admin, kind, id, values) {
    return transaction(async connection => {
        const [[row]] = await connection.execute('SELECT * FROM site_commercial_requests WHERE id=? AND kind=? FOR UPDATE',[id,kind]);
        if (!row) fail(404);
        const [[duplicate]] = await connection.execute('SELECT target_id,admin_id,action FROM admin_logs WHERE action_key=?',[values.requestKey]);
        if (duplicate) {
            if (Number(duplicate.target_id)!==id || Number(duplicate.admin_id)!==Number(admin.id) || duplicate.action!=='commercial_update') fail(409);
            return;
        }
        if (values.expected!==row.status || values.status!==row.status && !transitions[row.status].includes(values.status)) fail(409);
        if (values.assigned) {
            const [[assignee]] = await connection.execute("SELECT id FROM users WHERE id=? AND role='admin' AND status='active'",[values.assigned]);
            if (!assignee) fail();
        }
        const statusChanged = row.status!==values.status;
        if (!statusChanged && Number(row.assigned_id)===Number(values.assigned) && (row.terms||'')===values.terms && !values.note) return;
        await connection.execute('UPDATE site_commercial_requests SET status=?,assigned_id=?,terms=? WHERE id=?',
            [values.status,values.assigned,values.terms || null,id]);
        const [event] = await connection.execute(`INSERT INTO site_commercial_events(request_id,admin_id,old_status,new_status,note)
            VALUES (?,?,?,?,?)`,[id,admin.id,row.status,values.status,values.note || null]);
        await connection.execute(`INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state)
            VALUES (?,?,?,?,?,'',?,?)`,[admin.id,admin.name,values.requestKey,'commercial_update',id,
            JSON.stringify({status:row.status,assigned:row.assigned_id}),JSON.stringify({status:values.status,assigned:values.assigned})]);
        if (statusChanged && row.user_id) await insertEvent(connection,row.user_id,'commercial:status:'+event.insertId,
            translate('ru','siteRequestStatusUpdate'),'/'+kind,'listing_status');
    });
}

async function totals() {
    return whenInstalled(async () => {
        const [[row]] = await db.query(`SELECT
            (SELECT COUNT(*) FROM site_commercial_requests WHERE kind='advertising' AND status='new') AS advertising,
            (SELECT COUNT(*) FROM support_tickets WHERE status='open' AND contact_email IS NOT NULL) AS contacts,
            (SELECT COUNT(*) FROM site_commercial_requests WHERE kind='partners' AND status='new') AS partners,
            (SELECT COUNT(*) FROM site_commercial_requests WHERE kind='partners' AND status='approved') AS activePartners,
            (SELECT COUNT(*) FROM site_ad_campaigns a JOIN site_ad_placements p ON p.code=a.placement AND p.enabled=1
             JOIN site_commercial_requests r ON r.id=a.request_id AND r.status='approved'
             WHERE a.status IN ('active','scheduled') AND UTC_TIMESTAMP()>=a.starts_at AND UTC_TIMESTAMP()<a.ends_at) AS activeAds`);
        return row;
    },null);
}

module.exports = { statuses, transitions, whenInstalled, audit, page, publish, catalog, submit, advance, totals, json };

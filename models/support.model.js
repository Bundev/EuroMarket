const db = require('../config/db');
const transaction = require('../config/transaction');
const { insertEvent } = require('./notification.model');
const { translate } = require('../services/i18n');
const crypto = require('node:crypto');

const contactCategories = ['contact_general','technical','contact_advertising','contact_partnership','contact_safety','other'];
const categories = [...contactCategories.filter(value => !['technical','other'].includes(value)), 'account','appeal','listing','moderation','deal','payment','delivery','report','fraud','technical','suggestion','other'];
const statuses = ['open','in_progress','waiting_user','waiting_support','resolved','closed'];
const priorities = ['low','normal','high','urgent'];
const transitions = {
    open: ['in_progress','waiting_user','resolved','closed'],
    in_progress: ['waiting_user','resolved','closed'],
    waiting_user: ['in_progress','resolved','closed'],
    waiting_support: ['in_progress','waiting_user','resolved','closed'],
    resolved: ['closed','waiting_support'],
    closed: ['waiting_support']
};

function fail(status, key = 'checkRequestParameters') {
    throw Object.assign(new Error(key), {status, key});
}

async function access(connection, actor, id, lock = false) {
    const [[ticket]] = await connection.execute(
        `SELECT t.* FROM support_tickets t WHERE t.id=? AND ${actor.guestKey ? 't.user_id IS NULL AND t.guest_key=?' : '(?=1 OR t.user_id=?)'}${lock ? ' FOR UPDATE' : ''}`,
        actor.guestKey ? [id, actor.guestKey] : [id, Number(actor.admin), actor.id]);
    if (!ticket) fail(404, 'supportNotFound');
    return ticket;
}

async function list(actor, filters, page) {
    const where = [], values = [];
    if (!actor.admin) { where.push('t.user_id=?'); values.push(actor.id); }
    if (!actor.admin && filters.bucket==='active') where.push("t.status NOT IN ('closed','resolved')");
    for (const [key,column] of [['status','status'],['category','category'],['priority','priority'],['assigned','assigned_id']]) {
        if (filters[key]) { where.push('t.'+column+'=?'); values.push(filters[key]); }
    }
    if (filters.contact) where.push('t.contact_email IS NOT NULL');
    if (filters.unassigned) where.push('t.assigned_id IS NULL');
    if (filters.date) { where.push('t.created_at>=? AND t.created_at<DATE_ADD(?, INTERVAL 1 DAY)'); values.push(filters.date,filters.date); }
    if (filters.q) {
        const fragment = '%'+filters.q+'%';
        const code = "CONCAT('SUP-',YEAR(t.created_at),'-',LPAD(CAST(t.id AS CHAR),GREATEST(6,LENGTH(t.id)),'0'))";
        if (actor.admin) {
            where.push("(t.subject LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR CAST(u.id AS CHAR)=? OR CAST(t.id AS CHAR)=? OR "+code+"=?"+
                (filters.contact?' OR t.contact_name LIKE ? OR t.contact_email LIKE ?':'')+")");
            values.push(fragment,fragment,fragment,filters.q,filters.q,filters.q.toUpperCase());
            if(filters.contact) values.push(fragment,fragment);
        } else {
            where.push('(LOCATE(?,t.subject)>0 OR CAST(t.id AS CHAR)=? OR '+code+'=?)');
            values.push(filters.q,filters.q,filters.q.toUpperCase());
        }
    }
    const unread = `(SELECT COUNT(*) FROM support_messages m WHERE m.ticket_id=t.id AND m.internal=0 AND m.from_staff=${actor.admin ? 0 : 1}
        AND m.id>COALESCE((SELECT rs.last_message_id FROM support_read_states rs WHERE rs.ticket_id=t.id AND rs.user_id=?),0))`;
    if (filters.unread) { where.push(unread+' > 0'); values.push(actor.id); }
    const from = ' FROM support_tickets t LEFT JOIN users u ON u.id=t.user_id LEFT JOIN users staff ON staff.id=t.assigned_id'+(where.length?' WHERE '+where.join(' AND '):'');
    const [[{total}]] = await db.execute('SELECT COUNT(*) AS total'+from,values);
    const pages = Math.max(1,Math.ceil(total/20));
    page = Math.min(page,pages);
    const orders = {created:'t.created_at DESC',priority:'t.priority DESC,t.updated_at DESC',active:'t.updated_at DESC'};
    const [items] = await db.execute('SELECT t.*,u.name AS owner_name,staff.name AS staff_name,'+unread+' AS unread'+from+
        ' ORDER BY '+orders[filters.sort || 'active']+',t.id DESC LIMIT 20 OFFSET ?', [actor.id,...values,(page-1)*20]);
    return {items,page,pages};
}

async function thread(actor,id,after = 0) {
    const ticket = await access(db,actor,id);
    const [messages] = await db.execute(`SELECT m.id,m.from_staff,m.internal,m.body,m.created_at
        ${actor.admin?',u.name AS author_name':''} FROM support_messages m
        ${actor.admin?'LEFT JOIN users u ON u.id=m.actor_id':''}
        WHERE m.ticket_id=? AND m.id>? AND (m.internal=0 OR ?=1) ORDER BY m.id LIMIT 100`, [id,after,Number(actor.admin)]);
    const ids = messages.map(m=>m.id);
    if (ids.length) {
        const [attachments] = await db.query('SELECT id,message_id FROM support_attachments WHERE message_id IN (?) ORDER BY id',[ids]);
        const grouped = new Map();
        for (const file of attachments) {
            if (!grouped.has(file.message_id)) grouped.set(file.message_id,[]);
            grouped.get(file.message_id).push(file.id);
        }
        for (const message of messages) message.attachments = grouped.get(message.id) || [];
    }
    return {ticket,messages};
}

async function read(actor,id,through) {
    await access(db,actor,id);
    if (actor.guestKey) return;
    await db.execute(`INSERT INTO support_read_states(ticket_id,user_id,last_message_id)
        SELECT ?,?,MAX(id) FROM support_messages WHERE ticket_id=? AND internal=0 AND id<=? HAVING MAX(id) IS NOT NULL
        ON DUPLICATE KEY UPDATE last_message_id=GREATEST(last_message_id,VALUES(last_message_id))`,[id,actor.id,id,through]);
}

async function file(actor,id,fileId) {
    await access(db,actor,id);
    const [[image]] = await db.execute(`SELECT a.bytes FROM support_attachments a JOIN support_messages m ON m.id=a.message_id
        WHERE a.id=? AND m.ticket_id=? AND (m.internal=0 OR ?=1)`,[fileId,id,Number(actor.admin)]);
    if (!image) fail(404,'supportNotFound');
    return image.bytes;
}

async function event(connection,id,actor,action,before,after,key = null) {
    await connection.execute(`INSERT INTO support_ticket_events(ticket_id,actor_id,action,before_state,after_state,request_key)
        VALUES (?,?,?,?,?,?)`,[id,actor.id,action,before,after,key]);
    if (actor.admin) await connection.execute(`INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state)
        SELECT id,name,UUID(),?,?,'',?,? FROM users WHERE id=?`,['support_'+action,id,JSON.stringify(before),JSON.stringify(after),actor.id]);
}

async function message(connection,id,actor,input,internal = false) {
    const [[quota]] = await connection.execute(`SELECT COALESCE(SUM(OCTET_LENGTH(a.bytes)),0) AS bytes FROM support_attachments a
        JOIN support_messages m ON m.id=a.message_id WHERE m.ticket_id=?`,[id]);
    if (Number(quota.bytes) + input.files.reduce((sum,bytes)=>sum+bytes.length,0) > 25*1024*1024) fail(413,'supportFiles');
    const [result] = await connection.execute(`INSERT INTO support_messages(ticket_id,actor_id,from_staff,internal,body,request_key)
        VALUES (?,?,?,?,?,?)`,[id,actor.id,actor.admin,internal,input.body,input.key]);
    for (const bytes of input.files) await connection.execute('INSERT INTO support_attachments(message_id,bytes) VALUES (?,?)',[result.insertId,bytes]);
}

async function create(actor,input) {
    return transaction(async connection=>{
        if (actor.guestKey) {
            const [row] = await connection.execute(`INSERT INTO support_tickets
                (user_id,category,subject,request_key,guest_key,contact_name,contact_email,contact_phone)
                VALUES (NULL,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`,
            [input.category,input.subject,input.key,actor.guestKey,input.contact.name,input.contact.email,input.contact.phone]);
            if (row.affectedRows !== 1 || !row.insertId) return row.insertId;
            const [[existing]] = await connection.execute('SELECT id FROM support_messages WHERE ticket_id=? LIMIT 1',[row.insertId]);
            if (!existing) {
                await message(connection,row.insertId,actor,input);
                await event(connection,row.insertId,actor,'create',null,'open');
                await notifyStaff(connection,row.insertId,0,'creation',null);
            }
            return row.insertId;
        }
        const [[user]] = await connection.execute('SELECT * FROM users WHERE id=? FOR UPDATE',[actor.id]);
        const appeal = input.category==='appeal';
        const block = user?.status==='blocked' && user.account_block_id;
        if (!user || (appeal ? !block : user.status!=='active')) fail(403,'forbidden');
        const [[old]] = await connection.execute(`SELECT id FROM support_tickets WHERE user_id=? AND (request_key=? OR block_id=? OR (listing_id=? AND listing_review_version=?))`,
            [actor.id,input.key,appeal?block:null,input.listing,input.reviewVersion || null]);
        if (old) return old.id;
        const [[recent]] = await connection.execute(`SELECT COUNT(*) AS total FROM support_tickets WHERE user_id=? AND created_at>UTC_TIMESTAMP()-INTERVAL 1 HOUR`,[actor.id]);
        if (recent.total>=5 && !appeal) fail(429,'tooManyRequests');
        if (input.listing) {
            const [[row]] = await connection.execute('SELECT id,status,review_version FROM listings WHERE id=? AND user_id=? FOR UPDATE',[input.listing,actor.id]);
            if (!row || input.reviewVersion && (row.status!=='rejected' || Number(row.review_version)!==input.reviewVersion)) fail(400);
        }
        if (input.deal) {
            const [[row]] = await connection.execute('SELECT id FROM deals WHERE id=? AND (buyer_id=? OR seller_id=?)',[input.deal,actor.id,actor.id]);
            if (!row) fail(400);
        }
        const snapshot = appeal ? JSON.stringify({reason:user.block_reason,code:user.account_block_code,started:user.account_blocked_at,until:user.account_block_until}) : null;
        const [result] = await connection.execute(`INSERT INTO support_tickets(user_id,category,subject,priority,block_id,block_snapshot,request_key,listing_id,deal_id,listing_review_version)
            VALUES (?,?,?,?,?,?,?,?,?,?)`,[actor.id,input.category,input.subject,['appeal','fraud'].includes(input.category)?'high':'normal',appeal?block:null,snapshot,input.key,input.listing,input.deal,input.reviewVersion || null]);
        if (input.contact) await connection.execute('UPDATE support_tickets SET contact_name=?,contact_email=?,contact_phone=? WHERE id=?',
            [input.contact.name,input.contact.email,input.contact.phone,result.insertId]);
        await message(connection,result.insertId,actor,input);
        await event(connection,result.insertId,actor,'create',null,'open');
        await insertEvent(connection,actor.id,'support:create:'+result.insertId,translate('ru','supportStatusNotice'),'/support/'+result.insertId,'listing_status');
        await notifyStaff(connection,result.insertId,actor.id,'creation',null);
        return result.insertId;
    });
}

async function notifyStaff(connection,id,sender,eventKey,assignee) {
    await connection.execute(`INSERT INTO notifications(user_id,event_key,type,text,link)
        SELECT id,?,'listing_status',?,? FROM users WHERE role='admin' AND status='active' AND id<>? AND (? IS NULL OR id=?)
        ON DUPLICATE KEY UPDATE notifications.id=notifications.id`,
        ['support:staff:'+id+':'+eventKey,translate('ru','supportStatusNotice'),'/admin/support/'+id,sender,assignee,assignee]);
}

async function change(actor,id,input) {
    return transaction(async connection=>{
        if (actor.admin) {
            const [[staff]] = await connection.execute("SELECT id FROM users WHERE id=? AND role='admin' AND status='active' FOR UPDATE",[actor.id]);
            if (!staff) fail(403,'forbidden');
        }
        const ticket = await access(connection,actor,id,true);
        const [[duplicate]] = await connection.execute('SELECT id FROM support_ticket_events WHERE ticket_id=? AND actor_id <=> ? AND request_key=?',[id,actor.id,input.key]);
        if (duplicate) return;
        const action = input.action;
        let before = null, after = null;
        if (['reply','note'].includes(action)) {
            if (action==='note' && !actor.admin) fail(403,'forbidden');
            if (action==='reply' && ['resolved','closed'].includes(ticket.status)) fail(409,'supportReplyClosed');
            await message(connection,id,actor,input,action==='note');
            if (action==='reply') {
                before=ticket.status; after=actor.admin?'waiting_user':'waiting_support';
                await connection.execute('UPDATE support_tickets SET status=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?',[after,id]);
            }
        } else if (action==='listingAppeal') {
            if (!actor.admin) fail(403,'forbidden');
            if(!ticket.listing_id||!ticket.listing_review_version||['closed','resolved'].includes(ticket.status)||!['uphold','requeue'].includes(input.value))fail(409,'supportTransition');
            if(input.value==='requeue')await require('./listingModeration.model').requeueAppeal(connection,ticket.listing_id,ticket.user_id,ticket.listing_review_version,actor.id,input.body);
            await message(connection,id,actor,input);
            before=ticket.status;after='resolved';
            await connection.execute("UPDATE support_tickets SET status='resolved' WHERE id=?",[id]);
        } else if (action==='appeal') {
            if (!actor.admin) fail(403,'forbidden');
            if (!ticket.block_id || ['closed','resolved'].includes(ticket.status) || !['uphold','lift'].includes(input.value)) fail(409,'supportTransition');
            const [[current]] = await connection.execute(`SELECT id FROM users WHERE id=? AND status='blocked' AND account_block_id=?
                AND (account_block_until IS NULL OR account_block_until>UTC_TIMESTAMP(3)) FOR UPDATE`,[ticket.user_id,ticket.block_id]);
            if (!current) fail(409,'supportTransition');
            if (input.value==='lift') await require('./admin.model').setUserStatus(actor.id,ticket.user_id,'active',input.body,crypto.randomUUID(),{connection,expectedBlock:ticket.block_id});
            await message(connection,id,actor,input);
            before=ticket.status;after='resolved';
            await connection.execute("UPDATE support_tickets SET status='resolved' WHERE id=?",[id]);
            await event(connection,id,actor,'appeal_'+input.value,before,after,input.key);
        } else if (action==='status') {
            before=ticket.status; after=input.value;
            if (!transitions[before].includes(after) || (!actor.admin && !(after==='closed' || !ticket.block_id&&before==='closed'&&after==='waiting_support'))) fail(409,'supportTransition');
            await connection.execute('UPDATE support_tickets SET status=? WHERE id=?',[after,id]);
        } else {
            if (!actor.admin) fail(403,'forbidden');
            if (action==='priority') {
                before=ticket.priority;after=input.value;
                await connection.execute('UPDATE support_tickets SET priority=? WHERE id=?',[after,id]);
            } else if (action==='category') {
                if (ticket.block_id || input.value==='appeal') fail(409,'supportTransition');
                before=ticket.category;after=input.value;
                await connection.execute('UPDATE support_tickets SET category=? WHERE id=?',[after,id]);
            } else if (action==='assign') {
                before=ticket.assigned_id;after=input.value;
                if (after) {
                    const [[staff]] = await connection.execute("SELECT id FROM users WHERE id=? AND role='admin' AND status='active'",[after]);
                    if (!staff) fail(400);
                }
                await connection.execute('UPDATE support_tickets SET assigned_id=? WHERE id=?',[after,id]);
            } else fail(400);
        }
        if (action!=='appeal') await event(connection,id,actor,action,before,after,input.key);
        if (actor.admin && ticket.user_id && ['reply','status','appeal','listingAppeal'].includes(action)) await insertEvent(connection,ticket.user_id,'support:'+id+':'+input.key,
            translate('ru',action==='reply'?'supportReplyNotice':'supportStatusNotice'),'/support/'+id,'listing_status');
        if (!actor.admin && (action==='reply'||after==='waiting_support') || action==='assign'&&after) {
            await notifyStaff(connection,id,actor.id || 0,input.key,action==='assign'?after:ticket.assigned_id);
        }
    });
}
module.exports={contactCategories,categories,statuses,priorities,transitions,list,thread,read,file,create,change,fail};

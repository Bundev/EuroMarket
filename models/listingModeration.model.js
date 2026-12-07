const db = require('../config/db');

const editableStatuses = ['draft', 'active', 'pending_review', 'rejected'];
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

async function lockEditable(connection, listingId, userId) {
    const [[owner]] = await connection.execute("SELECT id FROM users WHERE id=? AND status='active' FOR UPDATE", [userId]);
    if (!owner) fail(403, 'Аккаунт недоступен.');
    const [[listing]] = await connection.execute('SELECT * FROM listings WHERE id=? AND user_id=? FOR UPDATE', [listingId, userId]);
    if (!listing || !editableStatuses.includes(listing.status)) fail(404, 'Объявление недоступно.');
    const [[reserved]] = await connection.execute(
        "SELECT id FROM deals WHERE reserved_listing_id=? AND status='accepted' FOR UPDATE", [listingId]
    );
    if (reserved) fail(409, 'Условия и фотографии нельзя менять, пока идёт принятая сделка.');
    await connection.execute('SET @euromarket_actor_user_id = ?', [userId]);
    return listing;
}

async function contentChanged(connection, listing) {
    const pending = ['active', 'pending_review'].includes(listing.status);
    if (pending) await require('../services/emailAccess').requireVerified(listing.user_id, connection);
    await connection.execute(
        `UPDATE listings SET status=?, review_version=review_version+1,
             review_submitted_at=IF(?, CURRENT_TIMESTAMP(3), review_submitted_at),
             review_reason=IF(?, NULL, review_reason), updated_at=CURRENT_TIMESTAMP
         WHERE id=?`, [pending ? 'pending_review' : listing.status, pending, pending, listing.id]
    );
    return pending;
}

const reportCount = "(SELECT COUNT(*) FROM reports r WHERE r.listing_id=l.id AND r.status='open')";
const tabs = {
    pending: "l.status='pending_review'",
    repeat: "l.status='pending_review' AND (l.published_at IS NOT NULL OR l.review_decided_at IS NOT NULL)",
    approved: "l.status='active' AND l.moderation_locked=0",
    rejected: "l.status='rejected' AND COALESCE(l.review_outcome,'rejected')='rejected'",
    correction: "l.status='rejected' AND l.review_outcome='correction'",
    hidden: 'l.moderation_locked=1',
    reports: reportCount+' > 0'
};
const reasons = {
    prohibited:'reportProhibitedItem', fraud:'reportFraud', duplicate:'modReasonDuplicate',
    category:'reportWrongCategory', description:'modReasonDescription', price:'modReasonPrice',
    photos:'modReasonPhotos', copyright:'modReasonCopyright', spam:'reportSpam',
    contacts:'modReasonContacts', policy:'accountBlockPolicy', other:'disputeOther'
};
const orders = {
    waiting:'l.review_submitted_at ASC,l.id ASC', newest:'l.created_at DESC,l.id DESC',
    oldest:'l.created_at ASC,l.id ASC', updated:'l.updated_at DESC,l.id DESC', reports:'reports_count DESC,l.id DESC'
};

async function queue({ page, country, category, tab, q, sellerStatus, reason, reported, created, updated, sort }) {
    const clauses = [tabs[tab || 'pending']];
    const values = [];
    for (const [value,column] of [[country,'l.country_id'],[category,'l.category_id'],[sellerStatus,'u.status'],[reason,'l.review_reason_code']]) {
        if(value){clauses.push(column+'=?');values.push(value);}
    }
    if(q){
        const like='%'+q+'%';
        clauses.push('(CAST(l.id AS CHAR)=? OR l.title LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR CAST(u.id AS CHAR)=?)');
        values.push(q,like,like,like,q);
    }
    if(reported)clauses.push(reportCount+(reported==='yes'?' > 0':' = 0'));
    for(const [value,column] of [[created,'l.created_at'],[updated,'l.updated_at']]){
        if(value){clauses.push(column+'>=? AND '+column+'<DATE_ADD(?,INTERVAL 1 DAY)');values.push(value,value);}
    }
    const from = ' FROM listings l JOIN users u ON u.id=l.user_id JOIN countries co ON co.id=l.country_id LEFT JOIN cities ci ON ci.id=l.city_id WHERE '+clauses.join(' AND ');
    const [[count]] = await db.execute('SELECT COUNT(*) AS total'+from,values);
    const totalPages = Math.max(1, Math.ceil(Number(count.total) / 20));
    page = Math.min(page, totalPages);
    const [items] = await db.execute(
        'SELECT l.id,l.title,l.category_id,l.description,l.price,l.currency,l.status,l.user_id,l.created_at,l.updated_at,l.review_version,l.review_submitted_at,l.moderation_locked,l.review_outcome,l.review_reason,'+
        'u.name AS seller,u.status AS seller_status,co.code AS country_code,co.name AS country,ci.name AS city,'+
        reportCount+' AS reports_count,(SELECT image_path FROM listing_images i WHERE i.listing_id=l.id ORDER BY i.sort_order,i.id LIMIT 1) AS image'+
        from+' ORDER BY '+orders[sort||'waiting']+' LIMIT ? OFFSET ?', [...values, 20, (page-1)*20]);
    return { items, page, totalPages, total:Number(count.total) };
}

async function detailPresentation(id) {
    const [[row]] = await db.execute(`SELECT l.updated_at,l.expired_at,
        (SELECT COUNT(*) FROM listings owned WHERE owned.user_id=l.user_id) AS seller_listings_count
        FROM listings l WHERE l.id=?`,[id]);
    return row;
}

async function history(id) {
    const [events] = await db.execute("SELECT action,admin_name,reason,before_state,after_state,created_at FROM admin_logs WHERE target_id=? AND (action LIKE 'listing_review_%' OR action IN ('listing_block','listing_unblock')) ORDER BY id DESC LIMIT 50",[id]);
    const [reports] = await db.execute("SELECT id,reason,comment,status,created_at FROM reports WHERE listing_id=? ORDER BY id DESC LIMIT 30",[id]);
    return { events, reports };
}

async function requeueAppeal(connection, listingId, ownerId, version, actorId, explanation) {
    const [[owner]] = await connection.execute("SELECT id FROM users WHERE id=? AND status='active' FOR UPDATE",[ownerId]);
    const [[row]] = await connection.execute(`SELECT status,moderation_locked,review_version,expired_at,COALESCE(expires_at<=UTC_TIMESTAMP(3),0) AS is_expired
        FROM listings WHERE id=? AND user_id=? FOR UPDATE`,[listingId,ownerId]);
    if(!owner||!row||row.status!=='rejected'||row.moderation_locked||row.expired_at||row.is_expired||Number(row.review_version)!==Number(version)){
        throw Object.assign(new Error('supportTransition'),{status:409,key:'supportTransition'});
    }
    await connection.execute("UPDATE listings SET status='pending_review',review_version=review_version+1,review_submitted_at=UTC_TIMESTAMP(3),review_reason=NULL,review_reason_code=NULL,review_outcome=NULL WHERE id=?",[listingId]);
    await connection.execute(`INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state)
        SELECT id,name,UUID(),'listing_review_requeue',?,?,?,? FROM users WHERE id=?`,
        [listingId,Array.from(explanation).slice(0,500).join(''),JSON.stringify({status:row.status,version}),JSON.stringify({status:'pending_review',version:Number(version)+1}),actorId]);
}

module.exports = { editableStatuses, lockEditable, contentChanged, queue, detailPresentation, history, tabs, reasons, orders, requeueAppeal, fail };

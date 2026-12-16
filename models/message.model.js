const { activeCountry } = require('../services/marketSettings');
const db = require('../config/db');
const transaction=require('../config/transaction');
const security=require('../services/chatSecurity');
const publicListing = `l.status='active' AND l.moderation_locked=0 AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND seller.status='active'`;
const listingPreview = `CASE WHEN ${publicListing} THEN 1 ELSE 0 END AS listing_public,
    CASE WHEN ${publicListing} THEN (SELECT i.image_path FROM listing_images i WHERE i.listing_id=l.id ORDER BY i.sort_order,i.id LIMIT 1) END AS listing_image`;

const unreadCountSql = `SELECT COUNT(*) AS total FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE (c.buyer_id = ? OR c.seller_id = ?) AND m.sender_id <> ? AND m.read_at IS NULL`;

async function unreadCount(userId) {
    const [[row]] = await db.execute(
        unreadCountSql,
        [userId, userId, userId]
    );
    return Number(row.total);
}

async function start(userId,listingId){
    await require('../services/emailAccess').requireVerified(userId);
    const protectedChat=await security.enabled();
    const create=async(conn,seller=null)=>{
        const [result]=await conn.execute(
            "INSERT INTO conversations(listing_id,buyer_id,seller_id,listing_title) "+
            "SELECT l.id,?,l.user_id,l.title FROM listings l JOIN users seller ON seller.id=l.user_id AND seller.status='active' "+
            "JOIN users buyer ON buyer.id=? AND buyer.status='active' "+
            "WHERE l.id=? AND l.status='active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) "+
            "AND l.moderation_locked=0 AND "+activeCountry()+" AND l.user_id<>?"+
            (seller?' AND l.user_id=?':'')+" ON DUPLICATE KEY UPDATE conversations.id=LAST_INSERT_ID(conversations.id)",
            [userId,userId,listingId,userId,...(seller?[seller]:[])]);
        return result.insertId||null;
    };
    if(!protectedChat)return create(db);
    const [[listing]]=await db.execute('SELECT user_id FROM listings WHERE id=?',[listingId]);
    if(!listing||listing.user_id===userId)return null;
    return transaction(async conn=>{
        const peer=await security.lock(conn,userId,listing.user_id);
        if(!peer||peer.low_blocks||peer.high_blocks)return null;
        const [[prior]]=await conn.execute('SELECT id FROM conversations WHERE listing_id=? AND buyer_id=?',[listingId,userId]);
        const conversationId=await create(conn,listing.user_id);
        if(conversationId&&!prior)await security.captureOpening(conn,userId,conversationId);
        return conversationId;
    });
}

async function getConversation(id, userId) {
    const [rows] = await db.execute(
        `SELECT c.id, c.listing_id, c.listing_title, l.status AS listing_status, ${listingPreview},
                CASE WHEN ${publicListing} THEN l.price END AS listing_price,
                CASE WHEN ${publicListing} THEN l.currency END AS listing_currency,
                other.id AS other_id, other.name AS other_name, other.status = 'active' AS can_send
         FROM conversations c
         LEFT JOIN listings l ON l.id = c.listing_id
         JOIN users seller ON seller.id=c.seller_id
         JOIN users other ON other.id = CASE WHEN c.buyer_id = ? THEN c.seller_id ELSE c.buyer_id END
         WHERE c.id = ? AND (c.buyer_id = ? OR c.seller_id = ?)`,
        [userId, id, userId, userId]
    );
    const row=rows[0];
    if(row&&await security.enabled()){
        const block=await security.getBlock(userId,row.other_id);
        return {...row,security:true,ownBlock:block.ownBlock,can_send:Boolean(row.can_send&&!block.blocked)};
    }
    return row||null;
}

async function listConversations(userId, page = 1, {q='',filter=''} = {}) {
    const from = `FROM conversations c
         JOIN users other ON other.id = CASE WHEN c.buyer_id = ? THEN c.seller_id ELSE c.buyer_id END`;
    const where = ['(c.buyer_id = ? OR c.seller_id = ?)'];
    const params = [userId,userId,userId];
    if(q){ where.push('(LOCATE(?,other.name)>0 OR LOCATE(?,c.listing_title)>0)'); params.push(q,q); }
    if(filter==='buying'||filter==='selling'){ where.push((filter==='buying'?'c.buyer_id':'c.seller_id')+'=?'); params.push(userId); }
    if(filter==='unread'){ where.push('EXISTS (SELECT 1 FROM messages u WHERE u.conversation_id=c.id AND u.sender_id<>? AND u.read_at IS NULL)'); params.push(userId); }
    const predicate = ' WHERE '+where.join(' AND ');
    const [[count]] = await db.execute(
        'SELECT COUNT(*) AS total '+from+predicate,params
    );
    const pages = Math.max(1, Math.ceil(Number(count.total) / 20));
    page = Math.min(page, pages);
    const [rows] = await db.execute(
        `SELECT c.id, c.listing_title, c.listing_id, ${listingPreview}, other.name AS other_name,
             last_message.body AS last_body, COALESCE(last_message.created_at,c.created_at) AS last_created_at,
             (SELECT COUNT(*) FROM messages unread WHERE unread.conversation_id = c.id
                 AND unread.sender_id <> ? AND unread.read_at IS NULL) AS unread
         ${from}
         LEFT JOIN listings l ON l.id = c.listing_id
         JOIN users seller ON seller.id=c.seller_id
         LEFT JOIN messages last_message ON last_message.id =
             (SELECT MAX(recent.id) FROM messages recent WHERE recent.conversation_id = c.id)
         ${predicate}
         ORDER BY COALESCE(last_message.created_at,c.created_at) DESC, c.id DESC LIMIT ? OFFSET ?`,
        [userId,...params,20,(page-1)*20]
    );
    return { conversations: rows, page, pages };
}

function toMessage(row, userId) {
    return {
        id: row.id, body: row.body, createdAt: row.created_at,
        readAt: row.read_at, mine: Number(row.sender_id) === Number(userId)
    };
}

// Перед вызовом контроллер проверяет участие в диалоге.
async function history(conversationId, userId, { after = null, before = null } = {}) {
    const condition = after !== null ? 'AND id > ?' : before !== null ? 'AND id < ?' : '';
    const params = [conversationId];
    if (after !== null || before !== null) params.push(after ?? before);
    const [rows] = await db.execute(
        `SELECT id, sender_id, body, created_at, read_at FROM messages
         WHERE conversation_id = ? ${condition} ORDER BY id ${after !== null ? 'ASC' : 'DESC'} LIMIT 51`,
        params
    );
    const hasMore = rows.length > 50;
    const selected = rows.slice(0, 50);
    if (after === null) selected.reverse();
    const [[receipt]] = await db.execute(
        'SELECT MAX(id) AS read_through FROM messages WHERE conversation_id = ? AND sender_id = ? AND read_at IS NOT NULL',
        [conversationId, userId]
    );
    return { messages: selected.map(row => toMessage(row, userId)), hasMore, readThrough: Number(receipt.read_through || 0) };
}

async function send(conversationId,userId,body,clientKey,firstContact,organicContact){
    const [[chat]]=await db.execute('SELECT buyer_id,seller_id FROM conversations WHERE id=? AND (buyer_id=? OR seller_id=?)',
        [conversationId,userId,userId]);
    if(!chat)return null;
    const buyer=chat.buyer_id===userId;
    if(buyer)await require('../services/emailAccess').requireVerified(userId);
    const guarded=await security.enabled();
    const recipient=buyer?chat.seller_id:chat.buyer_id;
    const metadata=guarded?await security.metadata(body):null;
    const sendOne=async conn=>{
        if(guarded){
            const state=await security.lock(conn,userId,recipient);
            if(!state||state.low_blocks||state.high_blocks)return null;
            const [[retry]]=await conn.execute(
                'SELECT id,sender_id,body,created_at,read_at FROM messages WHERE conversation_id=? AND sender_id=? AND client_key=?',
                [conversationId,userId,clientKey]);
            if(retry)return retry;
            await security.budget(conn,userId);
        }
        const [inserted]=await conn.execute(
            "INSERT INTO messages(conversation_id,sender_id,body,client_key,created_at) "+
            "SELECT c.id,?,?,?,UTC_TIMESTAMP(3) FROM conversations c "+
            "JOIN users buyer ON buyer.id=c.buyer_id AND buyer.status='active' "+
            "JOIN users seller ON seller.id=c.seller_id AND seller.status='active' "+
            "WHERE c.id=? AND (c.buyer_id=? OR c.seller_id=?) AND c.buyer_id=? AND c.seller_id=? "+
            "ON DUPLICATE KEY UPDATE messages.id=LAST_INSERT_ID(messages.id)",
            [userId,body,clientKey,conversationId,userId,userId,chat.buyer_id,chat.seller_id]);
        if(!inserted.insertId&&!inserted.affectedRows)return null;
        const [[row]]=await conn.execute(
            'SELECT id,sender_id,body,created_at,read_at FROM messages WHERE conversation_id=? AND sender_id=? AND client_key=?',
            [conversationId,userId,clientKey]);
        if(row&&metadata){
            const [[previous]]=await conn.execute('SELECT id FROM messages WHERE conversation_id=? AND id<? ORDER BY id LIMIT 1',[conversationId,row.id]);
            await security.capture(conn,row,recipient,!previous,metadata);
        }
        return row;
    };
    const row=guarded?await transaction(sendOne):await sendOne(db);
    if(!row)return null;
    if(row.body!==body)return {conflict:true};
    if(buyer&&(firstContact||organicContact)){
        try{
            const [[first]]=await db.execute('SELECT id FROM messages WHERE conversation_id=? AND sender_id=? ORDER BY id LIMIT 1',[conversationId,userId]);
            if(first&&Number(first.id)===Number(row.id)){
                firstContact?.();
                organicContact?.();
            }
        }catch{ /* Message delivery is independent of optional analytics. */ }
    }
    const message=toMessage(row,userId);
    return guarded?security.display(message,await security.config()):message;
}

async function markRead(conversationId, userId, upTo) {
    await db.execute(
        `UPDATE messages m JOIN conversations c ON c.id = m.conversation_id
         SET m.read_at = CURRENT_TIMESTAMP(3)
         WHERE m.conversation_id = ? AND (c.buyer_id = ? OR c.seller_id = ?)
           AND m.sender_id <> ? AND m.id <= ? AND m.read_at IS NULL`,
        [conversationId, userId, userId, userId, upTo]
    );
}

module.exports = { unreadCount, unreadCountSql, start, getConversation, listConversations, history, send, markRead };

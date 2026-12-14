const { activeCountry } = require('../services/marketSettings');
const db = require('../config/db');
const transaction = require('../config/transaction');
const { insertDealEvent } = require('./notification.model');
const { translate } = require('../services/i18n');
const { requireGoodsCategory } = require('./category.model');
const { sellerEmails } = require('../services/demoListings');

function fail(key, status = 409) {
    throw Object.assign(new Error(translate('ru', key)), { status, translationKey: key });
}

async function lockParties(connection, buyer, seller) {
    const [rows] = await connection.execute('SELECT id, status FROM users WHERE id IN (?, ?) ORDER BY id FOR UPDATE', [buyer, seller]);
    return rows.length === 2 && rows.every(row => row.status === 'active');
}

async function lockListing(connection, listingId) {
    const [[listing]] = await connection.execute(
        `SELECT id,user_id,category_id,title,status,moderation_locked,price,currency,bargaining_enabled,review_version,
                COALESCE(expires_at<=UTC_TIMESTAMP(3),FALSE) AS is_expired, ${activeCountry('listings')} AS country_active,
                EXISTS(SELECT 1 FROM users WHERE users.id=listings.user_id AND email IN (?,?,?,?,?,?,?,?)) AS demo_seller
         FROM listings WHERE id=? FOR UPDATE`, [...sellerEmails, listingId]
    );
    return listing;
}

async function requestPurchase(listingId, buyer, requestKey, negotiationId) {
    const [[initial]] = await db.execute('SELECT user_id FROM listings WHERE id=?', [listingId]);
    if (!initial || Number(initial.user_id) === buyer) fail('purchaseUnavailable', 404);
    const seller = Number(initial.user_id);
    return transaction(async connection => {
        const active = await lockParties(connection, buyer, seller);
        const listing = await lockListing(connection, listingId);
        if (!active || !listing || listing.demo_seller || Number(listing.user_id) !== seller) {
            fail('purchaseUnavailable', 404);
        }
        const [[replayed]] = await connection.execute(
            'SELECT id FROM deals WHERE buyer_id=? AND listing_id=? AND purchase_request_key=? FOR UPDATE',
            [buyer, listingId, requestKey]
        );
        if (replayed) fail('purchaseAlreadyRequested');
        if (!listing.country_active || listing.status !== 'active' || listing.is_expired || listing.moderation_locked) {
            fail('purchaseUnavailable', 404);
        }
        await requireGoodsCategory(connection, listing.category_id);
        const [[existing]] = await connection.execute('SELECT id FROM deals WHERE listing_id=? AND open_buyer_id=? FOR UPDATE', [listingId, buyer]);
        if (existing) fail('purchaseRequestStillOpen');
        const [[reserved]] = await connection.execute('SELECT id FROM deals WHERE reserved_listing_id=? FOR UPDATE', [listingId]);
        if (reserved) fail('listingAlreadyReserved');
        let price = listing.price;
        let agreement;
        if (negotiationId) {
            [[agreement]] = await connection.execute(
                `SELECT amount,version FROM price_negotiations
                 WHERE id=? AND listing_id=? AND buyer_id=? AND seller_id=? AND status='accepted'
                   AND listing_version=? AND currency=? AND updated_at>CURRENT_TIMESTAMP(3)-INTERVAL 7 DAY FOR UPDATE`,
                [negotiationId, listingId, buyer, seller, listing.review_version, listing.currency]);
            if (!agreement || !listing.bargaining_enabled) fail('agreementUnavailable');
            price = agreement.amount;
        }
        const [insert] = await connection.execute(
            'INSERT INTO deals(listing_id,buyer_id,seller_id,price,currency,purchase_request_key) VALUES (?,?,?,?,?,?)',
            [listingId, buyer, seller, price, listing.currency, requestKey]
        );
        await insertDealEvent(
            connection, seller, insert.insertId, 'requested',
            translate('ru', 'purchaseRequestNotification', { title: listing.title, price, currency: listing.currency })
        );
        if (agreement) {
            await connection.execute("UPDATE price_negotiations SET status='converted',deal_id=?,version=version+1 WHERE id=?",
                [insert.insertId, negotiationId]);
            await connection.execute(
                "INSERT INTO price_negotiation_events (negotiation_id,version,actor_id,action,amount) VALUES (?,?,?,'converted',?)",
                [negotiationId, agreement.version + 1, buyer, price]);
        }
        return insert.insertId;
    });
}

async function findParticipantDeal(id, actor) {
    const [[deal]] = await db.execute(
        'SELECT listing_id,buyer_id,seller_id FROM deals WHERE id=? AND (buyer_id=? OR seller_id=?)', [id, actor, actor]
    );
    return deal;
}

// Both callers hold the listing lock, which serializes requests and status changes.
async function declinePendingForListing(connection, listingId, messageKey) {
    await connection.execute(
        `INSERT INTO notifications (user_id, event_key, type, text, link)
         SELECT buyer_id, CONCAT('deal:', id, ':declined'), 'deal', ?, CONCAT('/deals/', id)
         FROM deals WHERE listing_id=? AND status='requested'
         ON DUPLICATE KEY UPDATE notifications.id = notifications.id`,
        [translate('ru', messageKey), listingId]
    );
    await connection.execute("UPDATE deals SET status='declined' WHERE listing_id=? AND status='requested'", [listingId]);
}

async function transition(id, actor, action, withOutcome=false) {
    const initial = await findParticipantDeal(id, actor);
    if (!initial) fail('dealNotFound', 404);
    const buyer = Number(initial.buyer_id), seller = Number(initial.seller_id);
    return transaction(async connection => {
        const active = await lockParties(connection, buyer, seller);
        const listing = await lockListing(connection, initial.listing_id);
        const [[deal]] = await connection.execute(
            'SELECT status,buyer_confirmed_at,seller_confirmed_at FROM deals WHERE id=? FOR UPDATE', [id]
        );
        if (!deal) fail('dealNotFound', 404);
        if (action === 'confirm' || action === 'cancel') {
            const [[dispute]] = await connection.execute(
                'SELECT id FROM deal_disputes WHERE open_deal_id=? FOR UPDATE', [id]
            );
            if (dispute) fail('dealBlockedByDispute');
        }
        const isSeller = actor === seller;
        const notify = (recipient, event, text) => insertDealEvent(connection, recipient, id, event, text);
        const otherParty = isSeller ? buyer : seller;
        if (action === 'cancel' && ['requested', 'accepted'].includes(deal.status)) {
            // Once one party records handover, only the party that confirmed may retract it by cancelling.
            if (deal.status === 'accepted' && (isSeller ? deal.buyer_confirmed_at : deal.seller_confirmed_at)) {
                fail('otherAlreadyConfirmed');
            }
            await connection.execute("UPDATE deals SET status='cancelled' WHERE id=?", [id]);
            await notify(otherParty, 'cancelled', isSeller ? 'Продавец отменил сделку' : 'Покупатель отменил сделку');
            return 'Сделка отменена.';
        }
        if (action === 'decline' && deal.status === 'requested' && isSeller) {
            await connection.execute("UPDATE deals SET status='declined' WHERE id=?", [id]);
            await notify(buyer, 'declined', 'Продавец отклонил запрос на покупку');
            return 'Запрос отклонён.';
        }
        if (!active || !listing || Number(listing.user_id) !== seller || listing.moderation_locked) {
            fail('dealPausedCheckAccounts');
        }
        if (action === 'accept' && deal.status === 'requested' && isSeller && listing.status === 'active' && !listing.is_expired) {
            const [[reserved]] = await connection.execute('SELECT id FROM deals WHERE reserved_listing_id=? FOR UPDATE', [listing.id]);
            if (reserved) fail('listingAlreadyReserved');
            await connection.execute("UPDATE deals SET status='accepted' WHERE id=?", [id]);
            await notify(buyer, 'accepted', 'Продавец принял ваш запрос на покупку');
            await declinePendingForListing(connection, listing.id, 'sellerAcceptedDifferentPurchase');
            return 'Запрос принят. Подтвердите сделку после передачи товара.';
        }
        if (action === 'confirm' && deal.status === 'accepted' && ['active', 'draft'].includes(listing.status)) {
            const column = isSeller ? 'seller_confirmed_at' : 'buyer_confirmed_at';
            if (deal[column]) fail('handoverAlreadyConfirmed');
            await connection.execute('UPDATE deals SET ' + column + '=CURRENT_TIMESTAMP(3) WHERE id=?', [id]);
            await notify(otherParty, isSeller ? 'seller_confirmed' : 'buyer_confirmed',
                isSeller ? 'Продавец подтвердил передачу товара' : 'Покупатель подтвердил получение товара');
            if (!(isSeller ? deal.buyer_confirmed_at : deal.seller_confirmed_at)) {
                return 'Ваше подтверждение принято. Ожидаем вторую сторону.';
            }
            await connection.execute("UPDATE deals SET status='completed', completed_at=CURRENT_TIMESTAMP(3) WHERE id=?", [id]);
            await connection.execute('SET @euromarket_actor_user_id = ?', [actor]);
            await connection.execute("UPDATE listings SET status='sold', updated_at=NOW() WHERE id=?", [listing.id]);
            await notify(buyer, 'completed', 'Сделка завершена');
            await notify(seller, 'completed', 'Сделка завершена');
            return withOutcome?{completed:true,message:'Сделка завершена.'}:'Сделка завершена.';
        }
        fail('dealActionUnavailable');
    });
}

async function findDetails(id, viewerId, allowRestricted = false) {
    const [[deal]] = await db.execute(
        `SELECT d.id, d.listing_id, d.buyer_id, d.seller_id, d.price, d.currency, d.status,
                d.created_at, d.buyer_confirmed_at, d.seller_confirmed_at, d.completed_at,
                accepted.occurred_at AS accepted_at, declined.occurred_at AS declined_at,
                cancelled.occurred_at AS cancelled_at, l.title, l.status AS listing_status,
                l.user_id AS listing_owner_id,l.currency AS listing_currency,l.review_version,l.moderation_locked,viewer.role AS viewer_role,
                COALESCE(l.expires_at<=UTC_TIMESTAMP(3),FALSE) AS listing_expired,
                buyer.name AS buyer_name, seller.name AS seller_name, owner.status AS listing_owner_status,
                (buyer.status='active' AND seller.status='active') AS parties_active,
                (SELECT image_path FROM listing_images WHERE listing_id=l.id ORDER BY sort_order, id LIMIT 1) AS image_path,
                conversation.id AS conversation_id,
                r.rating AS review_rating,r.comment AS review_comment,r.moderation_status AS review_status,r.moderation_reason AS review_reason,
                (CURRENT_TIMESTAMP(3)<DATE_ADD(r.created_at,INTERVAL 7 DAY)) AS review_editable
         FROM deals d
         JOIN users viewer ON viewer.id=? AND (viewer.status='active' OR (?=1 AND viewer.status='blocked'))
         JOIN listings l ON l.id=d.listing_id
         JOIN users owner ON owner.id=l.user_id
         JOIN users buyer ON buyer.id=d.buyer_id JOIN users seller ON seller.id=d.seller_id
         LEFT JOIN deal_events accepted ON accepted.deal_id=d.id AND accepted.event_type='accepted'
         LEFT JOIN deal_events declined ON declined.deal_id=d.id AND declined.event_type='declined'
         LEFT JOIN deal_events cancelled ON cancelled.deal_id=d.id AND cancelled.event_type='cancelled'
         LEFT JOIN reviews r ON r.deal_id=d.id AND viewer.id=d.buyer_id
         LEFT JOIN conversations conversation ON conversation.listing_id=l.id
             AND conversation.buyer_id=d.buyer_id AND conversation.seller_id=d.seller_id
             AND viewer.id IN (d.buyer_id, d.seller_id)
         WHERE d.id=? AND (viewer.id IN (d.buyer_id,d.seller_id) OR (viewer.role='admin' AND viewer.status='active'))`,
        [viewerId, Number(allowRestricted), id]
    );
    return deal;
}

const dealBuckets = {
    progress: "d.status IN ('requested','accepted')",
    completed: "d.status='completed'",
    cancelled: "d.status='cancelled'",
    declined: "d.status='declined'",
    disputed: 'dispute.id IS NOT NULL'
};

async function list(userId, side, requestedPage, {q='',status='',period='',sort='newest'} = {}) {
    const party = side === 'seller' ? 'seller_id' : 'buyer_id';
    const visible = `(l.user_id=d.${party} OR (l.moderation_locked=0 AND owner.status='active' AND
        ((l.status='active' AND COALESCE(l.expires_at>UTC_TIMESTAMP(3),TRUE)) OR
         (l.status='sold' AND d.status='completed' AND d.${party}=d.buyer_id))))`;
    const where = [`d.${party}=?`];
    const params = [userId];
    if(q){
        const dealId = /^#?\d+$/.test(q) ? q.replace(/^#/,'').replace(/^0+(?=\d)/,'') : '';
        where.push(`(CAST(d.id AS CHAR)=? OR (${visible} AND LOCATE(?,l.title)>0))`);
        params.push(dealId,q);
    }
    if(period){
        where.push('d.created_at>=UTC_DATE()-INTERVAL ? DAY');
        params.push(Number(period)-1);
    }
    const from = `FROM deals d JOIN listings l ON l.id=d.listing_id JOIN users owner ON owner.id=l.user_id
        LEFT JOIN deal_disputes dispute ON dispute.open_deal_id=d.id`;
    const scope = where.join(' AND ');
    const fields = Object.entries(dealBuckets).map(([key,condition])=>`COUNT(CASE WHEN ${condition} THEN 1 END) AS ${key}`);
    const [[counts]] = await db.execute(`SELECT COUNT(*) AS total,${fields.join(',')},
        (SELECT COUNT(*) FROM deals WHERE seller_id=? AND status='requested') AS pending_sales ${from} WHERE ${scope}`,[userId,...params]);
    const total = Number(status ? counts[status] : counts.total);
    const totalPages = Math.max(1, Math.ceil(total / 20));
    const page = Math.min(requestedPage,totalPages);
    const direction = sort==='oldest' ? 'ASC' : 'DESC';
    const [deals] = await db.execute(
        `SELECT d.id,d.listing_id,d.price,d.currency,d.status,d.created_at,d.completed_at,
                d.buyer_confirmed_at,d.seller_confirmed_at,
                CASE WHEN ${visible} THEN l.title END AS title,
                CASE WHEN ${visible} THEN (SELECT image_path FROM listing_images WHERE listing_id=l.id ORDER BY sort_order,id LIMIT 1) END AS image_path,
                CASE WHEN ${visible} THEN (SELECT GROUP_CONCAT(method ORDER BY method) FROM listing_delivery WHERE listing_id=l.id) END AS delivery_methods,
                l.status AS listing_status,l.moderation_locked,dispute.id AS active_dispute_id,
                buyer.name AS buyer_name,seller.name AS seller_name,conversation.id AS conversation_id,
                (buyer.status='active' AND seller.status='active' AND l.user_id=d.seller_id) AS parties_active,
                r.rating AS review_rating,r.comment AS review_comment,r.moderation_status AS review_status,
                r.moderation_reason AS review_reason,
                (CURRENT_TIMESTAMP(3) < DATE_ADD(r.created_at, INTERVAL 7 DAY)) AS review_editable
         ${from} JOIN users buyer ON buyer.id=d.buyer_id JOIN users seller ON seller.id=d.seller_id
         LEFT JOIN reviews r ON r.deal_id=d.id AND d.buyer_id=?
         LEFT JOIN conversations conversation ON conversation.listing_id=d.listing_id AND conversation.buyer_id=d.buyer_id AND conversation.seller_id=d.seller_id
         WHERE ${scope}${status ? ' AND '+dealBuckets[status] : ''} ORDER BY d.created_at ${direction},d.id ${direction} LIMIT ? OFFSET ?`,
        [userId,...params,20,(page-1)*20]);
    return {deals,page,totalPages,pendingSalesCount:Number(counts.pending_sales),
        counts:Object.fromEntries(['total',...Object.keys(dealBuckets)].map(key=>[key,Number(counts[key])]))};
}

async function hasCompletedPurchase(listingId, userId) {
    const [rows] = await db.execute(
        "SELECT id FROM deals WHERE reserved_listing_id=? AND buyer_id=? AND status='completed'",
        [listingId, userId]
    );
    return rows.length > 0;
}

module.exports = { list, dealBuckets, findDetails, findParticipantDeal, requestPurchase, transition, hasCompletedPurchase, declinePendingForListing,
    lockParties, lockListing };

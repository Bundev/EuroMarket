const { activeCountry } = require('../services/marketSettings');

const db = require('../config/db');
const transaction = require('../config/transaction');
const searchInFlight = require('../services/publicCache').coalesce(40);
const { lockEditable, contentChanged } = require('./listingModeration.model');
const { declinePendingForListing } = require('./deal.model');
const { listingMetrics } = require('./marketplaceTools.model');
const attributes = require('./listingAttributes.model');
const { matchesAttributes } = require('./attributeMatch');
const listingImages = require('./listingImage.model');
const delivery = require('./listingDelivery.model');
const { isServiceCategoryId } = require('./category.model');

const SEARCH_SORTS = Object.freeze({
    relevance: 'l.created_at DESC, l.id DESC',
    newest: "COALESCE(TIMESTAMPDIFF(MICROSECOND,'1970-01-01',l.bumped_at)/1000000,UNIX_TIMESTAMP(l.created_at)) DESC, l.id DESC",
    oldest: 'l.created_at ASC, l.id ASC',
    price_asc: 'l.currency ASC, l.price ASC, l.created_at DESC, l.id DESC',
    price_desc: 'l.currency ASC, l.price DESC, l.created_at DESC, l.id DESC'
});

async function requireActiveCountry(connection,id) {
    const [[country]] = await connection.execute('SELECT is_active FROM countries WHERE id=? LOCK IN SHARE MODE',[id]);
    if(!country?.is_active) throw Object.assign(new Error('countryNotFound'),{status:400,key:'countryNotFound'});
}

// Создать объявление
async function createListing(data, connection = db) {
    const {
        userId,
        categoryId,
        countryId,
        cityId,
        title,
        description,
        price,
        currency,
        itemCondition = null,
        bargainingEnabled = false
    } = data;
    await requireActiveCountry(connection,countryId);
    const shipping = data.delivery === undefined ? [] : delivery.parse(data.delivery);
    await delivery.validate(shipping, categoryId, countryId, connection);

    const [result] = await connection.execute(
        `INSERT INTO listings (
            user_id,
            category_id,
            country_id,
            city_id,
            title,
            description,
            price,
            currency,
            item_condition,
            bargaining_enabled,
            status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')`,
        [
            userId,
            categoryId,
            countryId,
            cityId || null,
            title,
            description,
            price,
            currency,
            itemCondition,
            bargainingEnabled
        ]
    );

    if (data.attributes?.size) await attributes.replace(result.insertId, data.attributes, connection);
    if (shipping.length) await delivery.replace(result.insertId, shipping, connection);
    return result.insertId;
}

// Получить объявления пользователя
async function getUserListings(userId, { status, q, sort, requestedPage }) {
    const filters = ['l.user_id = ?'];
    const params = [userId];
    if (status !== 'all') { filters.push('l.status = ?'); params.push(status); }
    if (q) { filters.push("l.title LIKE ? ESCAPE '!'"); params.push('%' + q.replace(/[!%_]/g, '!$&') + '%'); }
    const where = filters.join(' AND ');
    const order = Object.hasOwn(SEARCH_SORTS, sort) ? SEARCH_SORTS[sort] : SEARCH_SORTS.newest;
    const [[count]] = await db.execute('SELECT COUNT(*) AS total FROM listings l WHERE ' + where, params);
    const totalPages = Math.max(1, Math.ceil(Number(count.total) / 20));
    const page = Math.min(requestedPage, totalPages);
    const [rows] = await db.execute(
        `SELECT l.id,l.title,l.category_id,l.price,l.currency,l.status,l.moderation_locked,l.moderation_reason,
            co.code AS country_code,co.name AS country,co.is_active AS country_active,ci.name AS city,
            l.review_reason,l.review_reason_code,l.review_outcome,l.review_decided_at,l.review_version,l.created_at,${listingMetrics},
            DATE_FORMAT(l.published_at,'%d.%m.%Y') AS publication_date,
            DATE_FORMAT(l.expires_at,'%d.%m.%Y') AS expiry_date,
            GREATEST(0,CEIL(TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(3),l.expires_at)/86400)) AS days_left,
            DATE_FORMAT(l.bumped_at,'%d.%m.%Y %H:%i') AS bump_date,
            CASE WHEN l.bumped_at>UTC_TIMESTAMP(3)-INTERVAL 7 DAY
                 THEN DATE_FORMAT(l.bumped_at+INTERVAL 7 DAY,'%d.%m.%Y %H:%i') END AS next_bump_date,
            (l.expired_at IS NOT NULL OR COALESCE(l.expires_at<=UTC_TIMESTAMP(3),FALSE)) AS expired,
            (
                SELECT li.image_path
                FROM listing_images li
                WHERE li.listing_id = l.id
                ORDER BY li.sort_order ASC, li.id ASC
                LIMIT 1
            ) AS main_image
         FROM (
             SELECT l.id,l.title,l.price,l.currency,l.status,l.moderation_locked,l.moderation_reason,
                    l.review_reason,l.review_reason_code,l.review_outcome,l.review_decided_at,l.review_version,l.created_at,l.category_id,l.views,l.published_at,l.expires_at,l.expired_at,l.bumped_at,l.country_id,l.city_id
             FROM listings l WHERE ${where}
             ORDER BY ${order} LIMIT ? OFFSET ?
         ) l
         LEFT JOIN countries co ON co.id=l.country_id
         LEFT JOIN cities ci ON ci.id=l.city_id
         ORDER BY ${order}`,
        [...params, 20, (page - 1) * 20]
    );

    return { listings: rows, page, totalPages };
}

// Получить активные объявления
async function getActiveListings(countryId = null) {
    const [rows] = await db.execute(
        `SELECT
            l.id,
            l.title,
            l.price,
            l.currency,
            l.created_at,
            l.category_id,
            (
                SELECT li.image_path
                FROM listing_images li
                WHERE li.listing_id = l.id
                ORDER BY li.sort_order ASC, li.id ASC
                LIMIT 1
            ) AS main_image
         FROM listings l
         JOIN users u ON u.id = l.user_id AND u.status = 'active'
         JOIN countries market_country ON market_country.id=l.country_id AND market_country.is_active=1
         WHERE l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked = 0
         ${countryId === null ? '' : 'AND l.country_id = ?'}
         ORDER BY ${SEARCH_SORTS.newest}
         LIMIT 50`,
        countryId === null ? [] : [countryId]
    );

    return rows;
}



async function getListingById(id) {
    const [rows] = await db.execute(
        `SELECT
            l.id,
            l.user_id,
            l.category_id,
            l.country_id,
            l.city_id,
            l.title,
            l.description,
            l.item_condition,
            l.bargaining_enabled,
            l.price,
            l.currency,
            l.status,
            COALESCE(l.expires_at<=UTC_TIMESTAMP(3),FALSE) AS is_expired,
            l.moderation_locked,
            l.moderation_reason,
            l.review_reason,l.review_reason_code,l.review_outcome,l.review_decided_at,
            l.review_version,
            l.views,
            l.created_at,
            EXISTS(SELECT 1 FROM deals d WHERE d.reserved_listing_id=l.id AND d.status='accepted') AS reserved,
            c.name AS category_name,
            co.code AS country_code,co.name AS country_name,co.is_active AS country_active,
            ci.name AS city_name,
            u.name AS seller_name,
            (u.phone_public=1 AND u.phone IS NOT NULL AND u.phone<>'') AS seller_phone_public,
            u.phone_verified_at IS NOT NULL AS seller_phone_verified,
            (SELECT COUNT(*) FROM deals d WHERE d.seller_id=u.id AND d.status='completed') AS seller_completed_deals,
            u.status AS seller_status,
            u.created_at AS seller_created_at,
            (SELECT COUNT(*) FROM listings active_listing
             WHERE active_listing.user_id = l.user_id AND active_listing.status = 'active'
               AND (active_listing.expires_at IS NULL OR active_listing.expires_at>UTC_TIMESTAMP(3))
               AND active_listing.moderation_locked = 0 AND u.status = 'active' AND ${activeCountry('active_listing')}) AS seller_active_count
         FROM listings l
         LEFT JOIN cities ci ON ci.id=l.city_id
         JOIN categories c ON c.id = l.category_id
         JOIN countries co ON co.id = l.country_id
         JOIN users u ON u.id = l.user_id
         WHERE l.id = ?
         LIMIT 1`,
        [id]
    );

    return rows[0] || null;
}


// Обновление объявления пользователя

async function updateListing(listingId, userId, data) {
    return transaction(async connection => {
        const listing = await lockEditable(connection, listingId, userId);
        if (data.editorVersion !== undefined && Number(listing.review_version) !== data.editorVersion) {
            throw Object.assign(new Error('Объявление изменилось в другой вкладке. Откройте актуальную версию.'), { status: 409 });
        }
        const { title, description, categoryId, countryId, cityId, price, currency } = data;
        if(Number(listing.country_id)!==countryId) await requireActiveCountry(connection,countryId);
        let nextDelivery;
        if (data.delivery !== undefined || Number(listing.country_id) !== countryId || Number(listing.category_id) !== categoryId) {
            const previous = (await delivery.load(listingId, connection)).map(({ carrierEntries, ...option }) => option);
            if (data.delivery === undefined && previous.length &&
                (Number(listing.country_id) !== countryId || await isServiceCategoryId(connection, categoryId))) {
                delivery.fail('Проверьте условия доставки для новой страны или категории в редакторе.');
            }
            if (data.delivery !== undefined) {
                const shipping = delivery.parse(data.delivery);
                await delivery.validate(shipping, categoryId, countryId, connection);
                if (JSON.stringify(previous) !== JSON.stringify(shipping) &&
                    (shipping.length || Number(listing.category_id) !== categoryId || !await isServiceCategoryId(connection, categoryId))) {
                    nextDelivery = shipping;
                }
            }
        }
        const photosChanged = await updateEditorPhotos(connection, listingId, data);
        const itemCondition = data.itemCondition === undefined ? listing.item_condition : data.itemCondition;
        const bargainingEnabled = data.bargainingEnabled ?? Boolean(listing.bargaining_enabled);
        const nextAttributes = data.attributes ?? (Number(listing.category_id) !== categoryId ? new Map() : undefined);
        const previousAttributes = nextAttributes && ((await attributes.load([listingId], connection)).get(listingId) || new Map());
        if (nextAttributes && Number(listing.category_id) === categoryId && !nextAttributes.has('condition') &&
            previousAttributes.has('condition')) {
            nextAttributes.set('condition', previousAttributes.get('condition'));
        }
        const attributesChanged = nextAttributes && (previousAttributes.size !== nextAttributes.size ||
            [...nextAttributes].some(([key, value]) => previousAttributes.get(key) !== value));
        if (listing.title === title && listing.description === description &&
            Number(listing.category_id) === categoryId && Number(listing.country_id) === countryId &&
            (listing.city_id === null ? null : Number(listing.city_id)) === cityId &&
            Number(listing.price) === price && listing.currency === currency && listing.item_condition === itemCondition &&
            Boolean(listing.bargaining_enabled) === bargainingEnabled && !attributesChanged && !photosChanged && !nextDelivery) {
            return { pending: false };
        }
        const pending = await contentChanged(connection, listing);
        await connection.execute(
            'UPDATE listings SET title=?, description=?, category_id=?, country_id=?, city_id=?, price=?, currency=?, item_condition=?, bargaining_enabled=? WHERE id=?',
            [title, description, categoryId, countryId, cityId, price, currency, itemCondition, bargainingEnabled, listingId]
        );
        if (listing.title !== title || listing.description !== description) {
            await connection.execute("UPDATE listing_translations SET status='outdated' WHERE listing_id=? AND status IN ('ready','pending')",[listingId]);
        }
        if (attributesChanged) await attributes.replace(listingId, nextAttributes, connection);
        if (nextDelivery) await delivery.replace(listingId, nextDelivery, connection);
        if (data.photoPaths?.length) await data.publishPhotos();
        return { pending };
    });
}

async function updateEditorPhotos(connection, listingId, { photoPaths = [], photoOrder, editorVersion, stagePhotoDeletion }) {
    if (photoOrder === undefined && !photoPaths.length) return false;
    const existing = await listingImages.getImagesByListingId(listingId, connection);
    const expected = [...existing.map(photo => 'id:' + photo.id), ...photoPaths.map((_, index) => 'new:' + index)];
    const submitted = photoOrder?.map(token => token.replace(/^remove:/, 'id:'));
    if (!submitted || submitted.length !== expected.length || new Set(submitted).size !== expected.length ||
        !submitted.every(item => expected.includes(item))) {
        throw Object.assign(new Error('Состав фотографий изменился. Обновите редактор.'), { status: 409 });
    }
    const removed = existing.filter(photo => photoOrder.includes('remove:' + photo.id));
    if (removed.length && editorVersion === undefined) throw Object.assign(new Error('Обновите редактор перед удалением фотографий.'), { status: 409 });
    const retained = existing.filter(photo => !photoOrder.includes('remove:' + photo.id));
    if (retained.length + photoPaths.length > 10) throw Object.assign(new Error('Можно хранить до 10 фотографий.'), { status: 400 });
    if (!photoPaths.length && expected.every((token, index) => token === photoOrder[index])) return false;
    for (const photo of removed) {
        await stagePhotoDeletion(photo.image_path);
        await listingImages.deleteImage(photo.id, listingId, connection);
    }
    const startOrder = retained.length ? Number(retained.at(-1).sort_order) + 1 : 0;
    await listingImages.addImages(listingId, photoPaths, startOrder, connection);
    const orderedTokens = [...retained.map(photo => 'id:' + photo.id), ...photoPaths.map((_, index) => 'new:' + index)];
    const uploaded = photoPaths.length ? await listingImages.getImagesByListingId(listingId, connection) : retained;
    const ids = new Map(orderedTokens.map((token, index) => [token, uploaded[index].id]));
    const desiredIds = photoOrder.filter(token => !token.startsWith('remove:')).map(token => ids.get(token));
    if (desiredIds.length) await listingImages.reorder(listingId, desiredIds, connection);
    return true;
}

async function publishListing(listingId, userId, existingConnection = null) {
    const publish = async connection => {
        const listing = await lockEditable(connection, listingId, userId);
        if (!['draft', 'rejected'].includes(listing.status) || listing.moderation_locked) return false;
        await require('../services/emailAccess').requireVerified(userId, connection);
        await connection.execute(
            "UPDATE listings SET status='pending_review', review_version=review_version+1, review_submitted_at=UTC_TIMESTAMP(3), review_reason=NULL WHERE id=?",
            [listingId]
        );
        return true;
    };
    return existingConnection ? publish(existingConnection) : transaction(publish);
}

async function editListingPrice(connection,listing,price) {
    await contentChanged(connection,listing);
    await connection.execute('UPDATE listings SET price=? WHERE id=?',[price,listing.id]);
}

async function unpublishListing(listingId, userId) {
    const [result] = await executeAsActor(userId,
        `UPDATE listings
         SET status = 'draft',
             updated_at = NOW()
         WHERE id = ?
           AND user_id = ?
           AND status = 'active'`,
        [listingId, userId]
    );

    return result.affectedRows > 0;
}


async function markListingSold(listingId, userId) {
    return transaction(async connection => {
        const [[listing]] = await connection.execute(
            "SELECT id FROM listings WHERE id=? AND user_id=? AND status='active' AND moderation_locked=0 FOR UPDATE", [listingId, userId]
        );
        if (!listing) return false;
        const [[reserved]] = await connection.execute('SELECT id FROM deals WHERE reserved_listing_id=? FOR UPDATE', [listingId]);
        if (reserved) throw Object.assign(new Error('Завершите или отмените открытую сделку в разделе «Мои покупки».'), { status: 409 });
        await connection.execute('SET @euromarket_actor_user_id = ?', [userId]);
        await connection.execute("UPDATE listings SET status='sold', updated_at=NOW() WHERE id=?", [listingId]);
        await declinePendingForListing(connection, listingId, 'purchaseClosedListingSold');
        return true;
    });
}

async function searchListings(
    { search, countryId, cityId, categoryId = null, categoryIds, currency, minPrice = null, maxPrice = null,
        sort, favoriteUserId, sellerId, followerId, recentViewerId, attributeFilters = [], smartPlan },
    requestedPage = 1
) {
    const conditions = ["l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))", 'l.moderation_locked = 0', 'co.is_active=1'];
    const params = [];
    const recent = recentViewerId !== undefined;
    const orderBy = recent ? 'v.id DESC' : Object.hasOwn(SEARCH_SORTS, sort) ? SEARCH_SORTS[sort] : SEARCH_SORTS.newest;
    if (recent) params.push(recentViewerId);

    if (sellerId !== undefined) {
        conditions.push('l.user_id = ?');
        params.push(sellerId);
    }

    if (followerId !== undefined) {
        conditions.push('EXISTS (SELECT 1 FROM seller_follows f WHERE f.seller_id = l.user_id AND f.follower_id = ?)');
        params.push(followerId);
    }

    if (favoriteUserId !== undefined) {
        conditions.push('EXISTS (SELECT 1 FROM favorites f WHERE f.listing_id = l.id AND f.user_id = ?)');
        params.push(favoriteUserId);
    }

    if (search && !smartPlan) {
        conditions.push(
            '(l.title LIKE ? OR l.description LIKE ?)'
        );
        params.push(`%${search}%`, `%${search}%`);
    }

    if (countryId) {
        conditions.push('l.country_id = ?');
        params.push(countryId);
    }

    if (cityId) {
        conditions.push('l.city_id = ?');
        params.push(cityId);
    }

    if (categoryIds?.length) {
        conditions.push(`l.category_id IN (${categoryIds.map(() => '?').join(', ')})`);
        params.push(...categoryIds);
    } else if (categoryId !== null) {
        conditions.push('l.category_id = ?');
        params.push(categoryId);
    }

    if (currency) {
        conditions.push('l.currency = ?');
        params.push(currency);
    }

    if (minPrice !== null) {
        conditions.push('l.price >= ?');
        params.push(minPrice);
    }

    if (maxPrice !== null) {
        conditions.push('l.price <= ?');
        params.push(maxPrice);
    }

    if (attributeFilters.length) {
        conditions.push(matchesAttributes('?'));
        params.push(JSON.stringify(attributeFilters));
    }

    const listingScope = `FROM listings l
         ${recent ? 'JOIN recently_viewed v ON v.listing_id=l.id AND v.user_id=?' : ''}
         JOIN users seller ON seller.id=l.user_id AND seller.status='active'
         JOIN countries co ON co.id = l.country_id`;
    const listingJoins = listingScope + ' LEFT JOIN cities ci ON ci.id = l.city_id';
    const existingWhere = conditions.join(' AND ');
    const prefix = smartPlan ? `WITH recent_candidates AS (
        SELECT l.id ${listingScope} WHERE ${existingWhere} ORDER BY l.id DESC LIMIT 2000
    ), search_candidates AS (${smartPlan.candidates}) ` : '';
    const translatedLocale=smartPlan?.translatedLocale;
    const translateJoin=translatedLocale ? " LEFT JOIN listing_translations tx ON tx.listing_id=l.id AND tx.locale=? AND tx.status='ready' AND tx.title<>'' AND tx.description<>'' "+
        "AND BINARY tx.source_hash=BINARY SHA2(CONCAT(OCTET_LENGTH(l.title),':',l.title,l.description),256)" : '';
    const fromClause = smartPlan
        ? `${listingJoins}${translateJoin} JOIN search_candidates sc ON sc.id=l.id WHERE ${existingWhere} AND (${smartPlan.textWhere})`
        : `${listingJoins} WHERE ${existingWhere}`;
    const prefixParams = smartPlan ? [...params, ...smartPlan.candidateParams] : [];
    const filterParams = smartPlan ? (translatedLocale?
        [...params.slice(0,Number(recent)),translatedLocale,...params.slice(Number(recent)),...smartPlan.textParams]:[...params,...smartPlan.textParams]) : params;
    const matchParams = [...prefixParams,...filterParams];
    const execute=(sql,values)=>favoriteUserId || followerId || recentViewerId
        ? db.execute(sql,values)
        : searchInFlight(JSON.stringify([sql,values]),()=>db.execute(sql,values));
    const pageSize = 20;
    const validPage = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const fields = `l.id,
            l.title,
            l.price,
            l.currency,
            l.created_at,
            seller.id AS seller_id,
            seller.name AS seller_name,
            l.category_id,
            co.code AS country_code,co.name AS country_name,
            ci.name AS city_name,
            (
                SELECT li.image_path
                FROM listing_images li
                WHERE li.listing_id = l.id
                ORDER BY li.sort_order ASC, li.id ASC
                LIMIT 1
            ) AS main_image`;
    async function pageRows(page) {
        const offset=(page-1)*pageSize;
        if(!smartPlan) return (await execute(
            `SELECT ${fields} ${fromClause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
            [...matchParams,pageSize,offset]
        ))[0];
        const ranking=sort==='relevance' ? smartPlan.ranking+' DESC, ' : '';
        const rankParams=sort==='relevance' ? smartPlan.scoreParams : [];
        const [rows]=await execute(`${prefix}, ranked AS (
            SELECT l.id,${translatedLocale?'tx.title AS translated_title,':''}COUNT(*) OVER () AS result_total,ROW_NUMBER() OVER (ORDER BY ${ranking}${orderBy}) AS result_order
            ${fromClause}
        ), page_ids AS (
            SELECT id,result_total,result_order${translatedLocale?',translated_title':''} FROM ranked
            WHERE result_order > LEAST(?, ((result_total - 1) DIV ${pageSize}) * ${pageSize})
            ORDER BY result_order LIMIT ?
        ) SELECT ${fields},p.result_total${translatedLocale?',p.translated_title':''} FROM page_ids p
          JOIN listings l ON l.id=p.id JOIN users seller ON seller.id=l.user_id
          JOIN countries co ON co.id=l.country_id LEFT JOIN cities ci ON ci.id=l.city_id
          ORDER BY p.result_order`,[...prefixParams,...rankParams,...filterParams,offset,pageSize]);
        return rows;
    }
    if(smartPlan) {
        const rows=await pageRows(Math.min(validPage,Math.floor(Number.MAX_SAFE_INTEGER/pageSize)));
        const total=Number(rows[0]?.result_total || 0);
        const totalPages=Math.ceil(total/pageSize);
        return { listings:rows.map(({result_total,...row})=>row),total,page:Math.min(validPage,totalPages || 1),totalPages };
    }
    // Filter-only navigation retains an exact count.
    const [[count]]=await execute(`${prefix}SELECT COUNT(*) AS total ${fromClause}`,matchParams);
    const total=Number(count.total);
    const totalPages=Math.ceil(total/pageSize);
    const page=Math.min(validPage,Math.max(1,totalPages));
    const rows=total?await pageRows(page):[];
    return { listings:rows.map(row=>({...row})),total,page,totalPages };
}



module.exports = {
    updateEditorPhotos,
    editListingPrice,
    getPublicPhone,
    createListing,
    getUserListings,
    getActiveListings,
    getListingById,
    updateListing,
    publishListing,
    unpublishListing,
    markListingSold,
    searchListings,
    SEARCH_SORTS
};

async function getPublicPhone(listingId) {
    const [rows] = await db.execute(
        `SELECT u.phone
         FROM listings l JOIN users u ON u.id = l.user_id
         WHERE l.id = ? AND l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3)) AND l.moderation_locked=0
           AND u.status = 'active' AND u.phone_public = 1 AND ${activeCountry()}
           AND u.phone IS NOT NULL AND u.phone <> ''
         LIMIT 1`,
        [listingId]
    );
    return rows[0]?.phone || null;
}

async function executeAsActor(userId, sql, params) {
    const connection = db.getConnection ? await db.getConnection() : db;
    let reusable = false;
    try {
        await connection.execute('SET @euromarket_actor_user_id = ?', [userId]);
        return await connection.execute(sql, params);
    } finally {
        try {
            await connection.execute('SET @euromarket_actor_user_id = NULL');
            reusable = true;
        } finally {
            if (connection !== db) {
                if (reusable) connection.release();
                else connection.destroy();
            }
        }
    }
}

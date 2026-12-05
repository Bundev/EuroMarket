const db = require('../config/db');
const listings = require('../models/listing.model');
const listingImages = require('../models/listingImage.model');
const images = require('../services/listingImages');
const listingController = require('./listing.controller');
const { editableStatuses } = require('../models/listingModeration.model');
const { getAllCategories } = require('../models/category.model');
const { presentAttributeGroups } = require('../services/attributePresentation');
const translations = require('../models/translations.model');
const delivery = require('../models/listingDelivery.model');
const withUserFileLock = require('../services/userFileLock');
const logError = require('../services/logError');

const maximum = 10;
const validId = value => /^\d{1,10}$/.test(String(value)) && Number(value) > 0 && Number(value) <= 4294967295;
function idsFrom(value) {
    const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    if (!values.length || values.length > maximum || values.some(value => !validId(value))) return null;
    const ids = values.map(Number);
    return new Set(ids).size === ids.length ? ids : null;
}
const problem = (message, status = 400) => Object.assign(new Error(message), { status });
async function selected(userId, ids) {
    const [rows] = await db.query(`SELECT l.id,l.title,l.review_version,l.status,l.moderation_locked,
        EXISTS(SELECT 1 FROM deals d WHERE d.reserved_listing_id=l.id AND d.status='accepted') AS reserved
        FROM listings l WHERE l.user_id=? AND l.id IN (?) ORDER BY l.id`, [userId, ids]);
    if (rows.length !== ids.length) throw problem('bulkEditUnavailable', 404);
    if (rows.some(row => !editableStatuses.includes(row.status) || row.moderation_locked || row.reserved))
        throw problem('bulkEditUnavailable', 409);
    return rows;
}
async function page(req, res) {
    const ids = idsFrom(req.query.ids);
    if (!ids) return res.redirect('/my-listings?bulk=select#listing-bulk');
    const rows = await selected(req.session.user.id, ids);
    const categories = await translations.localizeCategories(await listingController.editorCategories(), res.locals.contentLocale?.language);
    const [countries] = await db.query('SELECT id,code,name,currency FROM countries WHERE is_active=1 ORDER BY name');
    res.set('Cache-Control', 'private, no-store');
    res.render('pages/listing-bulk-edit', {
        listing: null, photos: [], categories, countries, bulkMode: true, bulkRows: rows, attributeValues: new Map(),
        attributeGroups: presentAttributeGroups(require('../services/listingAttributes').groups(categories), res.locals),
        deliveryEditor: { methods: delivery.methods, prices: delivery.prices, catalog: await delivery.catalog(), values: [] }
    });
}
async function selectedPost(req, res) {
    const ids = idsFrom(req.body?.ids);
    if (!ids) return res.status(400).send(res.locals.tr('bulkEditSelect'));
    await selected(req.session.user.id, ids);
    res.redirect(303, '/my-listings/bulk-edit?ids=' + ids.join(','));
}
async function update(req, res) {
    const send = (status, key) => res.status(status).json({ error: res.locals.tr(key) });
    let saved = 0;
    try {
        const ids = idsFrom(req.body?.bulk_ids);
        let versions;
        try { versions = JSON.parse(req.body?.bulk_versions || '{}'); }
        catch { return send(400, 'bulkEditSelect'); }
        if (!ids || !versions || typeof versions !== 'object' || Array.isArray(versions) ||
            ids.some(id => !Number.isSafeInteger(versions[id]) || versions[id] < 0)) return send(400, 'bulkEditSelect');
        const rows = await selected(req.session.user.id, ids);
        if (rows.some(row => Number(row.review_version) !== versions[row.id])) return send(409, 'bulkEditChanged');
        const body = req.body || {};
        if (body.bulk_confirm !== '1') return send(400, 'bulkEditConfirm');
        const categoryId = Number(body.category_id), countryId = Number(body.country_id);
        const cityId = body.city_id ? Number(body.city_id) : null;
        const price = Number(body.price);
        if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 200 ||
            typeof body.description !== 'string' || !body.description.trim() ||
            !Number.isSafeInteger(categoryId) || categoryId < 1 || !Number.isSafeInteger(countryId) || countryId < 1 ||
            !Number.isFinite(price) || price < 0 || price > 9999999999.99 ||
            !['0','1'].includes(body.bargaining_enabled) ||
            (cityId !== null && (!Number.isSafeInteger(cityId) || cityId < 1))) return send(400, 'checkEnteredListingData');
        const [[target]] = await db.query(`SELECT (SELECT COUNT(*) FROM categories WHERE id=? AND is_active=1) AS category_ok,
            (SELECT currency FROM countries WHERE id=? AND is_active=1) AS currency,
            (SELECT COUNT(*) FROM cities WHERE id=? AND country_id=? AND is_active=1) AS city_ok`,
            [categoryId, countryId, cityId, countryId]);
        if (!target.category_ok || !target.currency || (cityId && !target.city_ok)) return send(400, 'listingCategoryCountryInvalid');
        const attributes = await listingController.parseAttributes(categoryId, body);
        const replacePhotos = body.bulk_replace_photos === '1';
        if (body.bulk_replace_photos !== undefined && !['0','1'].includes(body.bulk_replace_photos)) return send(400, 'checkEnteredListingData');
        if (req.files?.length && !replacePhotos) return send(400, 'bulkEditReplaceRequired');
        if (typeof body.delivery !== 'string') return send(400, 'checkEnteredListingData');
        const results = [];
        await withUserFileLock(async () => {
            const paths = req.files?.length ? await images.prepare(req) : [];
            const requestedOrder = body.photo_order ? String(body.photo_order).split(',') : paths.map((_,index)=>'new:'+index);
            if (paths.length && (requestedOrder.length !== paths.length ||
                new Set(requestedOrder).size !== paths.length ||
                requestedOrder.some(token => !/^new:[0-9]$/.test(token) || Number(token.slice(4)) >= paths.length)))
                throw problem('checkEnteredListingData');
            let published = false;
            for (const row of rows) {
                const removed = [];
                try {
                    const current = await listingImages.getImagesByListingId(row.id);
                    const photoOrder = replacePhotos ? [...requestedOrder, ...current.map(photo => 'remove:'+photo.id)] : undefined;
                    const outcome = await listings.updateListing(row.id, req.session.user.id, {
                        title: body.title.trim(), description: body.description.trim(), categoryId, countryId, cityId,
                        price, currency: target.currency, bargainingEnabled: body.bargaining_enabled === '1',
                        delivery: body.delivery, attributes: new Map(attributes), editorVersion: versions[row.id],
                        photoPaths: paths, photoOrder,
                        publishPhotos: async () => { if (!published) { await images.publish(req); published = true; } },
                        stagePhotoDeletion: async imagePath => { const manifest = await images.queueDeletion(imagePath); removed.push(manifest); }
                    });
                    saved++;
                    results.push({ id: row.id, ok: true, pending: outcome.pending });
                } catch (error) {
                    if (![400,403,404,409].includes(error.status)) logError('BULK_EDIT_LISTING_FAILED', error);
                    const message = [400,403,404,409].includes(error.status)
                        ? require('../services/listingAttributes').errorText(error, res.locals)
                        : res.locals.tr('bulkEditFailed');
                    results.push({ id: row.id, ok: false, error: message });
                } finally {
                    for (const manifest of removed) {
                        try { await images.finishDeletion(manifest); } catch (error) { logError('BULK_EDIT_IMAGE_CLEANUP', error); }
                    }
                }
            }
        });
        return res.json({ results, saved, total: rows.length });
    } catch (error) {
        if (error.key === 'userFileBackupBusy') return send(503, 'userFileBackupBusy');
        if ([400,403,404,409].includes(error.status)) return res.status(error.status).json({ error: res.locals.uiText?.(error.message) || error.message });
        logError('BULK_EDIT_FAILED', error);
        return send(500, 'bulkEditFailed');
    } finally {
        if (req.imageUpload) await images.dispose(req, saved > 0);
    }
}
module.exports = { page, selectedPost, update };

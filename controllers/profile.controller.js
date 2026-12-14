const { translate } = require('../services/i18n');
const logError = require('../services/logError');
const db = require('../config/db');
const listingModel = require('../models/listing.model');
const userModel = require('../models/user.model');
const { flash } = require('../middleware/toasts');
const cardCategories = require('../services/cardCategories');
// Личный кабинет пользователя
async function index(req, res) {
    res.set('Cache-Control', 'no-store');
    try {
        const [rows] = await db.execute(
            `SELECT u.id,u.name,u.email,u.role,u.status,u.phone,u.phone_public,u.phone_verified_at,u.created_at,u.save_listing_history,
                    c.code AS country_code,c.name AS country_name,
                    (SELECT COUNT(*) FROM listings l WHERE l.user_id=u.id) AS listings_count,
                    (SELECT COUNT(*) FROM deals d WHERE d.buyer_id=u.id OR d.seller_id=u.id) AS deals_count,
                    (SELECT COUNT(*) FROM deals d JOIN reviews r ON r.deal_id=d.id
                     WHERE d.seller_id=u.id AND r.moderation_status='approved') AS reviews_count
             FROM users u LEFT JOIN countries c ON c.id=u.country_id
             WHERE u.id = ? AND u.status = 'active'
             LIMIT 1`,
            [req.session.user.id]
        );

        // Пользователь удалён или заблокирован
        if (!rows.length) {
            return req.session.destroy((error) => {
                if (error) {
                    logError('Ошибка сессии:', error);
                    return res.status(500).send((res.locals?.tr?.('serverErrorShort') ?? translate('ru', 'serverErrorShort')));
                }

                res.clearCookie('euromarket.sid');
                res.redirect('/login');
            });
        }

        const emailVerification = await require('../services/emailVerification').status(req.session.user.id);
        res.render('pages/profile', { user: rows[0], emailVerification });

    } catch (error) {
        logError('Ошибка профиля:', error);
        res.status(500).send((res.locals?.tr?.('serverErrorShort') ?? translate('ru', 'serverErrorShort')));
    }
}

function normalizePhone(value) {
    if (typeof value === 'string' && value.trim() === '') return null;
    if (typeof value !== 'string' || value.length > 50 ||
        !/^(?:\+|00)[\d\s().-]+$/.test(value.trim())) return undefined;
    let compact = value.trim().replace(/[\s().-]/g, '');
    if (compact.startsWith('00')) compact = '+' + compact.slice(2);
    return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : undefined;
}

const wantsJson = req => req.get('Accept')?.includes('application/json');
function profileError(req,res,status,key,field) {
    const message = res.locals.tr?.(key) ?? translate('ru',key);
    return wantsJson(req) ? res.status(status).json({error:message,field}) : res.status(status).send(message);
}

async function savePhone(req, res) {
    const phone = normalizePhone(req.body.phone);
    if (phone === undefined) {
        return profileError(req,res,400,'profilePhoneFormat','phone');
    }
    try {
        const [users] = await db.execute(
            "SELECT id,phone FROM users WHERE id = ? AND status = 'active'", [req.session.user.id]
        );
        if (!users.length) return profileError(req,res,403,'profileUnavailable');
        if (!await userModel.updatePhone(req.session.user.id, phone, phone !== null && req.body.phone_public === '1')) {
            return profileError(req,res,403,'profileUnavailable');
        }
        if(users[0].phone!==phone)require('../services/antiFraud').observe('contact',{account:req.session.user.id});
        if(wantsJson(req)){
            const [[contact]] = await db.execute("SELECT phone,phone_public,phone_verified_at FROM users WHERE id=? AND status='active'",[req.session.user.id]);
            if (!contact) return profileError(req,res,403,'profileUnavailable');
            const verification = await new Promise((resolve,reject) => {
                res.render('partials/profile-phone-verification',{contact},(error,html)=>error?reject(error):resolve(html));
            });
            return res.json({phone:contact.phone,phonePublic:Boolean(contact.phone_public),verification,message:res.locals.tr('profileContactSaved')});
        }
        flash(req, 'success', 'Настройки профиля сохранены. Телефон и его публичность обновлены.');
        res.redirect(303, '/profile');
    } catch (error) {
        logError('Ошибка настроек контакта:', error);
        profileError(req,res,500,'serverError');
    }
}

async function saveName(req, res, next) {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 100) return profileError(req,res,400,'profileNameLength','name');
    try {
        if (!await userModel.updateName(req.session.user.id, name)) return profileError(req,res,403,'profileUnavailable');
        if(wantsJson(req)) return res.json({name,message:res.locals.tr('profileNameSaved')});
        flash(req, 'success', 'Имя сохранено.');
        return res.redirect(303, '/profile');
    } catch (error) { next(error); }
}

const tabs = { all: 'all', active: 'activeListingsTab', draft: 'listingDraftsTab', pending_review: 'listingInReview',
    rejected: 'listingRejectedTab', sold: 'listingSoldTab', archived: 'listingArchiveTab' };
const sorts = { newest: 'newest', oldest: 'oldest', price_asc: 'ascendingPrice', price_desc: 'descendingPrice' };

async function myListings(req, res, next) {
    res.set('Cache-Control', 'no-store');
    const status = typeof req.query.status === 'string' && Object.hasOwn(tabs, req.query.status) ? req.query.status : 'all';
    const sort = typeof req.query.sort === 'string' && Object.hasOwn(sorts, req.query.sort) ? req.query.sort : 'newest';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const requested = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
    const requestedPage = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
    try {
        const result = await listingModel.getUserListings(req.session.user.id, { status, q, sort, requestedPage });
        const pageUrl = overrides => '/my-listings?' + new URLSearchParams({ status, q, sort, ...overrides });
        const cardCategory = result.listings.length ? await cardCategories(undefined,res.locals.contentLocale?.language) : null;
        const tr = res.locals?.tr ?? (key => translate('ru', key));
        const labels = options => Object.fromEntries(Object.entries(options).map(([value, key]) => [value, tr(key)]));
        const prices=await require('../services/listingPriceUpdate').settings();
        const photoBatches=await require('../services/listingPhotoBatch').settings();
        if(req.session.ga4Publications&&req.session.user)await require('../services/seoGa4').observePublications(req).catch(()=>{});
        require('../services/seoOrganicConversions').observePublications(req,result.listings);
        res.render('pages/my-listings', { ...result, tabs: labels(tabs), sorts: labels(sorts), status, sort, q, pageUrl, cardCategory,
            bulkSelect: req.query.bulk === 'select',
            priceUpdateEnabled:Boolean(prices?.enabled),
            photoBatchEnabled:Boolean(photoBatches?.enabled),
            moderationReasons: require('../models/listingModeration.model').reasons,
            lifecycleKey: require('node:crypto').randomUUID });
    } catch (error) { next(error); }
}

module.exports = { index, savePhone, normalizePhone, saveName, myListings };

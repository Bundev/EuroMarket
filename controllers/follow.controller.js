const model = require('../models/follow.model');
const { flash } = require('../middleware/toasts');
const logError = require('../services/logError');
const { searchListings } = require('../models/listing.model');
const cardCategories = require('../services/cardCategories');
const { listingPath } = require('../services/seo');
const { translate } = require('../services/i18n');

const feedPath = '/following/feed';
const feedSorts = Object.freeze({
    newest: 'Сначала новые',
    price_asc: 'Сначала дешевле',
    price_desc: 'Сначала дороже'
});

function requestedPage(input) {
    const number = typeof input === 'string' && /^[1-9]\d*$/.test(input) ? Number(input) : 1;
    return Number.isSafeInteger(number) ? number : 1;
}

async function change(req, res) {
    const actor = Number(req.session.user?.id);
    if (!actor) return res.status(401).json({ error: (res.locals.tr?.('followSignIn') ?? 'Войдите в аккаунт, чтобы управлять подписками.') });
    const sellerId = Number(req.params.id);
    if (!/^[1-9]\d{0,9}$/.test(req.params.id) || sellerId > 4294967295) {
        return res.status(400).json({ error: (res.locals.tr?.('invalidSellerProfile') ?? 'Некорректный профиль продавца.') });
    }
    try {
        await model.change(sellerId, actor, req.method === 'PUT');
        res.json(await model.summary(sellerId, actor));
    } catch (error) {
        if ([400, 401, 404].includes(error.status)) return res.status(error.status).json({ error: res.locals.uiText?.(error.message) ?? error.message });
        if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
            return res.status(409).json({ error: (res.locals.tr?.('retryAction') ?? 'Повторите действие.') });
        }
        logError('Ошибка изменения подписки:', error);
        res.status(500).json({ error: res.locals?.tr?.('followFailed') ?? translate('ru', 'followFailed') });
    }
}

async function page(req, res) {
    res.set('Cache-Control', 'private, no-store');
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const sort = ['name', 'oldest'].includes(req.query.sort) ? req.query.sort : 'newest';
    const result = await model.list(req.session.user.id, requestedPage(req.query.page), { q, sort });
    if (!result) return res.redirect('/login');
    const linkTo = page => {
        const query = new URLSearchParams();
        if (q) query.set('q', q);
        if (sort !== 'newest') query.set('sort', sort);
        if (page > 1) query.set('page', page);
        return '/following' + (query.size ? '?' + query : '');
    };
    res.render('pages/following', { ...result, q, sort, linkTo });
}

async function feed(req, res) {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    const followerId = req.session.user.id;
    const country = res.locals.selectedCountryInfo;
    const sortInput = req.query.sort;
    const sort = typeof sortInput === 'string' && Object.hasOwn(feedSorts, sortInput) ? sortInput : 'newest';
    const result = await searchListings({ followerId, countryId: country?.id, sort }, requestedPage(req.query.page));
    const hasFollows = result.total > 0 || await model.hasActiveFollows(followerId);
    const linkTo = page => {
        const query = new URLSearchParams();
        if (sort !== 'newest') query.set('sort', sort);
        if (page > 1) query.set('page', page);
        return query.size ? feedPath + '?' + query : feedPath;
    };
    res.render('pages/following-feed', {
        cardCategory: result.listings.length ? await cardCategories(undefined,res.locals.contentLocale?.language) : null,
        ...result, hasFollows, sort, sorts: feedSorts, feedPath, linkTo, listingPath,
        headerCountryAction: feedPath, headerCountrySort: sort === 'newest' ? '' : sort
    });
}

async function settings(req, res) {
    const value = req.body?.notify_followed_sellers ?? (req.body?.settings_switch === '1' ? 'off' : null);
    if (!['on', 'off'].includes(value)) return res.status(400).send((res.locals.tr?.('selectNotificationSetting') ?? 'Выберите настройку уведомлений.'));
    await model.setNotifications(req.session.user.id, value === 'on');
    if (req.get('Accept') === 'application/json') return res.json({ enabled: value === 'on' });
    flash(req, 'success', value === 'on' ? 'Уведомления о новых объявлениях включены' : 'Уведомления о новых объявлениях отключены');
    res.redirect(303, '/following');
}

module.exports = { change, page, feed, settings };

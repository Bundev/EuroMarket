const model = require('../models/notification.model');
const messages = require('../models/message.model');
const listings = require('../models/listing.model');
const deals = require('../models/deal.model');
const disputes = require('../models/dispute.model');

function parseId(value) {
    return typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

async function page(req, res) {
    const result = await model.list(req.session.user.id, parseId(req.query.page) || 1);
    res.render('pages/notifications', localizedItems(result, res.locals));
}

async function latest(req, res) {
    const result = await model.list(req.session.user.id, 1, 5);
    res.json({ items: localizedItems(result, res.locals).items, unread: await model.count(req.session.user.id) });
}

function localizedItems(result, { uiText, tr }) {
    if (!uiText || !tr) return result;
    return { ...result, items: result.items.map(item => ({ ...item, text: notificationText(item, uiText, tr) })) };
}

function notificationText({ type, text }, uiText, tr) {
    const expiryPrefix = 'Срок публикации скоро истечёт: ';
    if (type === 'listing_status' && text.startsWith(expiryPrefix)) {
        return tr('listingExpiringSoon', { title: text.slice(expiryPrefix.length) });
    }
    if (type === 'deal') {
        const request = /^Новый запрос на покупку «(.*)» · ([0-9]+(?:\.[0-9]+)?) ([A-Z]{3})$/su.exec(text);
        if (request) return tr('purchaseRequestNotification', { title: request[1], price: request[2], currency: request[3] });
    }
    if (type === 'deal' || type === 'listing_status') {
        const suffix = /( №[0-9]+| · [0-9]+(?:\.[0-9]+)? [A-Z]{3})$/u.exec(text);
        if (suffix) return uiText(text.slice(0, suffix.index)) + suffix[0];
    }
    return uiText(text);
}

async function read(req, res) {
    const id = parseId(req.params.id);
    if (!id || !await model.read(req.session.user.id, id)) return res.status(404).json({ error: (res.locals.tr?.('notificationNotFound') ?? "Уведомление не найдено.") });
    res.json({ unread: await model.count(req.session.user.id) });
}

async function readAll(req, res) {
    const value = req.body?.up_to;
    const id = typeof value === 'number' || typeof value === 'string' ? parseId(String(value)) : null;
    if (!id) return res.status(400).json({ error: (res.locals.tr?.('reloadNotifications') ?? 'Обновите список уведомлений.') });
    await model.readAll(req.session.user.id, id);
    res.json({ unread: await model.count(req.session.user.id) });
}

async function open(req, res) {
    const id = parseId(req.params.id);
    const link = id && await model.target(req.session.user.id, id);
    let permitted = false;
    if (link === '/my-listings') permitted = true;
    const chat = link && /^\/messages\/([1-9]\d*)$/.exec(link);
    const listing = link && /^\/listings\/([1-9]\d*)$/.exec(link);
    const reviews = link && /^\/users\/([1-9]\d*)\/reviews$/.exec(link);
    const deal = link && /^\/(?:deals|my-purchases)\/([1-9]\d{0,9})$/.exec(link);
    const dispute = link && /^\/disputes\/([1-9]\d{0,9})$/.exec(link);
    const offer = link && /^\/offers\/([1-9]\d{0,9})$/.exec(link);
    if (offer && Number(offer[1]) <= 4294967295) {
        permitted = Boolean(await require('../models/negotiation.model').details(Number(offer[1]), req.session.user.id));
    }
    if (dispute && Number(dispute[1]) <= 4294967295) {
        permitted = Boolean(await disputes.findVisible(Number(dispute[1]), req.session.user.id, false));
    }
    if (deal && Number(deal[1]) <= 4294967295) {
        permitted = Boolean(await deals.findParticipantDeal(Number(deal[1]), req.session.user.id));
    }
    if (reviews) permitted = Number(reviews[1]) === Number(req.session.user.id);
    if (chat) permitted = Boolean(await messages.getConversation(Number(chat[1]), req.session.user.id));
    if (listing) {
        const row = await listings.getListingById(Number(listing[1]));
        permitted = row && ((row.status === 'active' && !row.is_expired && !row.moderation_locked && row.seller_status === 'active') ||
            Number(row.user_id) === Number(req.session.user.id));
    }
    if (!permitted) return res.status(404).send((res.locals.tr?.('notificationTargetUnavailable') ?? 'Уведомление или связанная страница больше недоступны.'));
    res.redirect(deal ? '/deals/' + deal[1] : link);
}

module.exports = { page, latest, read, readAll, open };

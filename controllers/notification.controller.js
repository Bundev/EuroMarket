const model = require('../models/notification.model');
const messages = require('../models/message.model');
const listings = require('../models/listing.model');
const deals = require('../models/deal.model');
const disputes = require('../models/dispute.model');
const { translate } = require('../services/i18n');
const { kindLabels, presentation, groups } = require('../services/notificationPresentation');

const correctionPrefix = translate('ru','modCorrectionNotification',{reason:''});

function parseId(value) {
    return typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

async function page(req, res) {
    const state = ['read','unread'].includes(req.query.state) ? req.query.state : '';
    const kind = typeof req.query.kind === 'string' && Object.hasOwn(kindLabels,req.query.kind) ? req.query.kind : '';
    const userId = req.session.user?.id ?? req.session.restrictedUserId;
    const [result,unread] = await Promise.all([model.list(userId,parseId(req.query.page)||1,20,{state,kind}),model.count(userId)]);
    const restricted = Boolean(res.locals.accountRestriction);
    res.render('pages/notifications',{...result,unread,state,kind,kindLabels,restricted,
        groups: notificationGroups(result.items,res.locals,restricted)});
}

async function latest(req, res) {
    const panel = req.query.panel === '1';
    const state = req.query.state === 'unread' ? 'unread' : '';
    const [result,unread] = await Promise.all([model.list(req.session.user.id,1,panel?12:5,{state}),model.count(req.session.user.id)]);
    const data = {items:localizedItems(result,res.locals).items,unread,accountId:String(req.session.user.id)};
    if (!panel) return res.json(data);
    res.render('partials/notification-list',{groups:notificationGroups(result.items,res.locals,false),restricted:false,state},(error,html)=>{
        if(error) return res.status(500).json({error:res.locals.tr('notificationRefreshFailed')});
        res.json({...data,html});
    });
}

function localizedItems(result, { uiText, tr }) {
    return { ...result, items: result.items.map(({id,type,created_at,read_at,...item})=>({id,type,created_at,read_at,
        text:uiText&&tr?notificationText({...item,type},uiText,tr):item.text})) };
}

function notificationGroups(items,{uiText,tr,contentLocale},restricted) {
    return groups(items.map(item=>presentation(item,notificationText(item,uiText,tr),tr,restricted)),contentLocale.language);
}

function notificationText({ type, text, link, account_role: role, event_key: eventKey }, uiText, tr) {
    if (eventKey?.startsWith('email-reminder:')) return tr(link === '/profile/email' ? 'emailReminderNotice' : 'emailVerified');
    if (eventKey?.startsWith('referral:registered:')) return tr('referralNoticeRegistered');
    if (eventKey?.startsWith('referral:confirmed:')) return tr('referralNoticeConfirmed');
    if (role) return tr('adminRoleNotice', { role: tr(role === 'admin' ? 'adminRoleAdministrator' : 'adminRoleUser') });
    if (type === 'listing_status' && text.startsWith(correctionPrefix)) return tr('modCorrectionNotification',{reason:text.slice(correctionPrefix.length)});
    const expiryPrefix = translate('ru', 'listingExpiringSoon', { title: '' });
    if (type === 'listing_status' && text.startsWith(expiryPrefix)) {
        return tr('listingExpiringSoon', { title: text.slice(expiryPrefix.length) });
    }
    if (type === 'listing_status') {
        const savedSearch = /^Новое объявление по сохранённому поиску: «(.*)» · ([0-9]+(?:\.[0-9]+)?) ([A-Z]{3})$/su.exec(text);
        if (savedSearch) return tr('savedSearchListingNotification', { title: savedSearch[1], price: savedSearch[2], currency: savedSearch[3] });
        const followedSeller = /^Новое объявление продавца: «(.*)»$/su.exec(text);
        if (followedSeller) return tr('followedSellerListingNotification', { title: followedSeller[1] });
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
    res.json({ unread: await model.count(req.session.user.id),accountId:String(req.session.user.id) });
}

async function readAll(req, res) {
    const value = req.body?.up_to;
    const id = typeof value === 'number' || typeof value === 'string' ? parseId(String(value)) : null;
    if (!id) return res.status(400).json({ error: (res.locals.tr?.('reloadNotifications') ?? 'Обновите список уведомлений.') });
    await model.readAll(req.session.user.id, id);
    res.json({ unread: await model.count(req.session.user.id),accountId:String(req.session.user.id) });
}

async function open(req, res) {
    const id = parseId(req.params.id);
    const link = id && await model.target(req.session.user.id, id);
    let permitted = false;
    if (link === '/my-listings' || link === '/profile' || link === '/profile/email' || link === '/profile/security' || link === '/referrals') permitted = true;
    if (link === '/support/new' || link && /^\/support\/[1-9]\d{0,9}$/.test(link)) permitted = true;
    if (req.session.user.role === 'admin' && link === '/admin/security/anti-fraud?tab=queue') permitted = true;
    if (req.session.user.role === 'admin' && link && /^\/admin\/support\/[1-9]\d{0,9}$/.test(link)) permitted = true;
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

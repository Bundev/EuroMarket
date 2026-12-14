const db = require('../config/db');
const model = require('../models/message.model');

function id(value, allowZero = false) {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= (allowZero ? 0 : 1) && number <= 4294967295 ? number : null;
}

async function requireUser(req, res, next) {
    if (!req.session.user) {
        return req.path.startsWith('/api/') ? res.status(401).json({ error: (res.locals.tr?.('signInRequired') ?? 'Войдите в аккаунт.') }) : res.redirect('/login');
    }
    if (res.locals.pulseUserId === req.session.user.id) return next();
    const [users] = await db.execute("SELECT id FROM users WHERE id = ? AND status = 'active'", [req.session.user.id]);
    if (!users.length) return res.status(403).send((res.locals.tr?.('accountUnavailable') ?? 'Аккаунт недоступен.'));
    next();
}

async function start(req, res) {
    const listingId = id(req.body?.listing_id);
    if (!listingId) return res.status(400).send((res.locals.tr?.('invalidListing') ?? 'Некорректное объявление.'));
    const conversationId = await model.start(req.session.user.id, listingId);
    if (!conversationId) return res.status(404).send((res.locals.tr?.('listingReportUnavailable') ?? "Объявление недоступно или принадлежит вам."));
    res.redirect(303, '/messages/' + conversationId);
}

async function sidebar(req, selected = null) {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0,100) : '';
    const filter = ['unread','buying','selling'].includes(req.query.filter) ? req.query.filter : '';
    const data = await model.listConversations(req.session.user.id,id(req.query.page)||1,{q,filter});
    const url = (chatId, nextPage = data.page, nextFilter = filter) => {
        const query = new URLSearchParams();
        if(q) query.set('q',q);
        if(nextFilter) query.set('filter',nextFilter);
        if(nextPage>1) query.set('page',nextPage);
        return '/messages'+(chatId?'/'+chatId:'')+(query.size?'?'+query:'');
    };
    return {...data,q,filter,selected,url};
}

async function inbox(req, res) {
    res.render('pages/messages',{...await sidebar(req),chat:null,history:null});
}

async function conversation(req, res) {
    const conversationId = id(req.params.id);
    const chat = conversationId && await model.getConversation(conversationId, req.session.user.id);
    if (!chat) return res.status(404).send((res.locals.tr?.('conversationNotFound') ?? 'Диалог не найден.'));
    const [list,history] = await Promise.all([sidebar(req,conversationId),model.history(conversationId,req.session.user.id)]);
    res.render('pages/messages',{...list,chat,history});
}

async function sidebarData(req,res,selected) {
    const data = await sidebar(req,selected);
    const html = await new Promise((resolve,reject)=>res.render('partials/chat-sidebar-list',data,(error,result)=>error?reject(error):resolve(result)));
    return {html,...unreadData(req,res)};
}

function unreadData(req,res) {
    return {unread:res.locals.unreadMessages,notifications:res.locals.unreadNotifications,
        latestNotification:res.locals.latestUnreadNotification,accountId:String(req.session.user.id),
        ...(req.query.email_reminder === '1' ? {emailReminderVisible:res.locals.showEmailReminder} : {})};
}

async function inboxApi(req,res) {
    res.json(await sidebarData(req,res,null));
}

async function authorizeConversation(req, res, next) {
    const conversationId = id(req.params.id);
    const chat = conversationId && await model.getConversation(conversationId, req.session.user.id);
    if (!chat) return res.status(404).json({ error: (res.locals.tr?.('conversationNotFound') ?? 'Диалог не найден.') });
    res.locals.chat = chat;
    next();
}

async function history(req, res) {
    const after = req.query.after === undefined ? null : id(req.query.after, true);
    const before = req.query.before === undefined ? null : id(req.query.before);
    if ((req.query.after !== undefined && after === null) ||
        (req.query.before !== undefined && before === null) ||
        (after !== null && before !== null)) {
        return res.status(400).json({ error: (res.locals.tr?.('invalidMessagePage') ?? 'Некорректная страница сообщений.') });
    }
    const result = await model.history(res.locals.chat.id, req.session.user.id, { after, before });
    if(req.query.inbox==='1') Object.assign(result,await sidebarData(req,res,res.locals.chat.id),{canSend:Boolean(res.locals.chat.can_send)});
    res.json(result);
}

async function send(req, res) {
    const body = req.body?.body;
    const key = req.body?.client_key;
    if (typeof body !== 'string' || !body.trim() || body.length > 2000 ||
        typeof key !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(key)) {
        return res.status(400).json({ error: (res.locals.tr?.('messageLength') ?? 'Введите сообщение длиной от 1 до 2000 символов.') });
    }
    if (!res.locals.chat.can_send) return res.status(409).json({ error: (res.locals.tr?.('chatUserUnavailable') ?? "Собеседник больше недоступен.") });
    const ga4=require('../services/seoGa4');
    const firstContact=ga4.eligible(req)?()=>ga4.contact(req,res.locals.chat.id):undefined;
    const organic=require('../services/seoOrganicConversions');
    const organicContact=organic.eligible(req)?()=>organic.observe(req,'contact'):undefined;
    const message = await model.send(res.locals.chat.id, req.session.user.id, body.trim(), key.toLowerCase(),firstContact,organicContact);
    if (!message) return res.status(409).json({ error: (res.locals.tr?.('chatUnavailable') ?? "Диалог больше недоступен.") });
    if (message.conflict) return res.status(409).json({ error: (res.locals.tr?.('retrySending') ?? "Обновите страницу и повторите отправку.") });
    require('../services/antiFraud').observe('message',{account:req.session.user.id,object:res.locals.chat.id,key:message.id,content:body.trim()});
    res.json({ message });
}

async function read(req, res) {
    const upTo = typeof req.body?.up_to === 'number' ? id(String(req.body.up_to), true) : id(req.body?.up_to, true);
    if (upTo === null) return res.status(400).json({ error: (res.locals.tr?.('invalidMessage') ?? 'Некорректное сообщение.') });
    await model.markRead(res.locals.chat.id, req.session.user.id, upTo);
    res.json({ unread: await model.unreadCount(req.session.user.id) });
}

async function unread(req, res) {
    res.json(unreadData(req,res));
}

module.exports = { requireUser, start, inbox, inboxApi, conversation, authorizeConversation, history, send, read, unread };

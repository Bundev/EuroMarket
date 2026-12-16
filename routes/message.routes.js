const { translate } = require('../services/i18n');
const logError = require('../services/logError');
const router = require('express').Router();
const controller = require('../controllers/message.controller');
const csrf = require('../middleware/contactCsrf');
const { createPhoneLimiter: createLimiter } = require('../middleware/phoneRateLimit');
const handle = fn => async (req, res, next) => {
    try {
        await fn(req, res, next);
    } catch (error) {
        if (error.code === 'EMAIL_VERIFICATION_REQUIRED') {
            const message = res.locals.tr('emailVerificationRequired');
            return req.path.startsWith('/api/') ? res.status(403).json({ error:message, code:error.code }) : res.status(403).send(message);
        }
        if(error.status&&error.key){
            if(error.status===429)res.set('Retry-After','60');
            const value=res.locals.tr(error.key);
            return req.path.startsWith('/api/')?res.status(error.status).json({error:value}):res.status(error.status).send(value);
        }
        logError('Ошибка переписки:', error);
        res.status(500).json({ error: (res.locals?.tr?.('serverError') ?? translate('ru', 'serverError')) });
    }
};
const authenticated = handle(controller.requireUser);
const participant = handle(controller.authorizeConversation);
const keyFor = req => String(req.session.user.id);
const startLimit = createLimiter({ limit: 10, windowMs: 60000, keyFor });
const sendLimit = createLimiter({ limit: 30, windowMs: 60000, keyFor });
router.use(['/messages', '/api/messages'], (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/messages', authenticated, handle(controller.inbox));
router.post('/messages/start', csrf, authenticated, startLimit, handle(controller.start));
router.get('/messages/safety',authenticated,(req,res)=>res.render('pages/chat-security',{mode:'help'}));
router.get('/messages/blocked',authenticated,handle(controller.blocks));
router.post('/messages/blocked/:other',csrf,authenticated,handle(controller.block));
router.post('/messages/:id/block',csrf,authenticated,participant,handle(controller.block));
router.get('/messages/:id/report/:message',authenticated,participant,handle(controller.report));
router.post('/messages/:id/report/:message',csrf,authenticated,participant,handle(controller.report));
router.get('/messages/:id', authenticated, handle(controller.conversation));
router.get('/api/messages/unread', authenticated, handle(controller.unread));
router.get('/api/messages/inbox', authenticated, handle(controller.inboxApi));
router.get('/api/messages/:id', authenticated, participant, handle(controller.history));
router.post('/api/messages/:id', csrf, authenticated, participant, sendLimit, handle(controller.send));
router.post('/api/messages/:id/read', csrf, authenticated, participant, handle(controller.read));
module.exports = router;

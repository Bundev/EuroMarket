const { randomUUID } = require('node:crypto');
const logError = require('../services/logError');
const { translate } = require('../services/i18n');

function reply(req, res, status, message) {
    res.set('Cache-Control', 'no-store');
    if (/^\/api(?:\/|$)/i.test(req.path) || req.is('application/json') || req.accepts(['html', 'json']) === 'json') {
        return res.status(status).json({ error: message });
    }
    return res.status(status).type('text').send(message);
}

function notFound(req, res) {
    return reply(req, res, 404, res.locals.tr?.('notFound') || 'Страница не найдена.');
}

function busy(req,res) {
    res.set('Retry-After','1');
    return reply(req,res,503,res.locals.tr?.('reloadAndRetry') ?? translate('ru','reloadAndRetry'));
}

function handleError(error, req, res, next) {
    if(error?.code==='ER_AVIZO_POOL_BUSY' && !res.headersSent)return busy(req,res);
    const reference = randomUUID();
    logError('Ошибка запроса ' + reference, error);
    if (res.headersSent) {
        // Express's default error handler may log the original stack.
        req.socket.destroy();
        return;
    }
    res.set('X-Error-Id', reference);
    const status = [400, 413, 415].includes(error.status) ? error.status : 500;
    const key = status === 500 ? 'serverError' : 'requestFailed';
    return reply(req, res, status, res.locals?.tr?.(key) ?? translate('ru', key));
}

module.exports = {notFound,handleError,busy};

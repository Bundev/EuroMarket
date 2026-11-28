const { createHmac, timingSafeEqual } = require('node:crypto');

function allowed(req) {
    return req.session.user?.role !== 'admin' &&
        !/bot\b|crawler|spider|slurp|preview|prefetch|prerender|headless/i.test([
            req.get('User-Agent'), req.get('Purpose'), req.get('Sec-Purpose')
        ].join(' '));
}

function signature(req, id, expiry) {
    return createHmac('sha256', process.env.SESSION_SECRET)
        .update(`listing-view:${req.sessionID}:${id}:${expiry}`).digest('hex');
}

function issue(req, id) {
    if (req.method !== 'GET' || !allowed(req)) return null;
    const expiry = Date.now() + 5 * 60000;
    return expiry + '.' + signature(req,id,expiry);
}

function verify(req, id, value) {
    const match = typeof value === 'string' && /^(\d{13})\.([a-f0-9]{64})$/.exec(value);
    return Boolean(allowed(req) && match && Number(match[1]) >= Date.now() &&
        timingSafeEqual(Buffer.from(match[2]), Buffer.from(signature(req,id,match[1]))));
}

module.exports = { issue, verify };

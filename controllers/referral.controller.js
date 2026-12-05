const qrCode = require('qrcode-generator');
const referrals = require('../models/referral.model');
const reports = require('../models/referralReport.model');
const db = require('../config/db');

async function page(req, res) {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, follow' });
    const ownerId = req.session.user.id;
    const config = await referrals.settings();
    const available = Boolean(config?.enabled && await referrals.eligible(ownerId));
    const code = config ? await referrals.profileCode(ownerId) : null;
    const requestedPage = /^\d{1,7}$/.test(req.query.page) ? Math.max(1, Number(req.query.page)) : 1;
    const history = code ? await reports.personal(code.id, requestedPage) : null;
    const language = res.locals.contentLocale.language;
    const [[custom]] = config ? await db.execute(
        'SELECT description,rules FROM referral_program_texts WHERE locale=?', [language]
    ) : [[]];
    let qr = null, link = null;
    if (available && code?.is_active) {
        const target = new URL('/', res.locals.publicOrigin);
        target.searchParams.set('ref', code.code);
        link = target.href;
        const image = qrCode(0, 'M');
        image.addData(link);
        image.make();
        qr = image.createDataURL(5);
    }
    res.render('pages/referrals', {
        available, programEnabled: Boolean(config?.enabled), code, history, qr, link,
        description: custom?.description || res.locals.tr('referralDefaultDescription'),
        rules: custom?.rules || res.locals.tr('referralDefaultRules'),
        statusLabels: referrals.statusLabels
    });
}

async function issue(req, res, next) {
    try {
        if (!await referrals.installed()) return res.status(409).send(res.locals.tr('referralProgramPaused'));
        await referrals.issueCode(req.session.user.id);
        return res.redirect(303, '/referrals');
    } catch (error) {
        if ([403, 409].includes(error.status)) return res.status(error.status).send(res.locals.tr(error.message));
        next(error);
    }
}

module.exports = { page, issue };

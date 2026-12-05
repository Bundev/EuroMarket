const { randomUUID } = require('node:crypto');
const carriers = require('../models/deliveryCarrier.model');
const logos = require('../services/carrierLogos');
const { flash } = require('../middleware/toasts');

const path = '/admin/delivery';
const codePattern = /^[a-z0-9][a-z0-9-]{0,31}$/;

async function index(req, res) {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    const country = typeof req.query.country === 'string' && /^[A-Z]{2}$/.test(req.query.country) ? req.query.country : '';
    const status = ['active','inactive'].includes(req.query.status) ? req.query.status : '';
    const requestedPage = /^\d{1,8}$/.test(req.query.page ?? '') ? Math.max(1, Number(req.query.page)) : 1;
    const [result, countries] = await Promise.all([carriers.list({ search, country, status, requestedPage }), carriers.countries()]);
    res.render('admin/delivery', { ...result, countries, search, country, status, logoUrl: logos.url,
        linkTo: page => path + '?' + new URLSearchParams({ search, country, status, page }) });
}

async function editor(req, res) {
    const id = req.params.id;
    if (id && !codePattern.test(id)) return res.sendStatus(404);
    const [item, countries] = await Promise.all([id ? carriers.get(id) : null, carriers.countries()]);
    res.render('admin/delivery-edit', { item, countries, logoUrl: logos.url, requestKey: randomUUID() });
}

async function save(req, res) {
    const id = req.params.id;
    if (id && !codePattern.test(id)) return res.sendStatus(404);
    if (req.is('multipart/form-data')) {
        try { await new Promise((resolve, reject) => logos.upload(req, res, error => error ? reject(error) : resolve())); }
        catch { return res.status(400).send(res.locals.tr?.('carrierLogoInvalid') ?? 'Прикрепите один логотип PNG или WebP размером до 1 МБ.'); }
    }
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
    const key = body.request_key;
    const version = body.version;
    let origins;
    try { origins = typeof body.origins === 'string' && body.origins.length <= 1800 ? JSON.parse(body.origins) : null; }
    catch { origins = null; }
    if (!name || Array.from(name).length > 100 || /\p{Cc}/u.test(name) || !codePattern.test(code) ||
        !['0','1'].includes(body.active) || typeof key !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key) ||
        (id && (typeof version !== 'string' || !/^\d{1,10}$/.test(version) || Number(version) > 4294967295)) ||
        (body.remove_logo !== undefined && body.remove_logo !== '1') || (body.remove_logo && req.file) ||
        !Array.isArray(origins) || origins.length > 45 ||
        origins.some(item => typeof item?.code !== 'string' || !/^[A-Z]{2}$/.test(item.code) || typeof item.international !== 'boolean') ||
        new Set(origins.map(item => item.code)).size !== origins.length) {
        return res.status(400).send((res.locals.tr?.('carrierFieldsInvalid') ?? 'Проверьте название, код, статус и страны перевозчика.'));
    }
    let saved;
    try {
        saved = await carriers.save(Number(res.locals.admin.id), id, { name, code, key:key.toLowerCase(), version:Number(version),
            active:body.active === '1', removeLogo:body.remove_logo === '1', origins }, req.file);
    } catch (error) {
        if (error.key!=='userFileBackupBusy') throw error;
        res.set('Retry-After','3');
        return res.status(503).send(res.locals.tr('userFileBackupBusy'));
    }
    flash(req, 'success', id ? 'Перевозчик обновлён.' : 'Перевозчик добавлен.');
    if (req.get('Accept') === 'application/json') return res.json({ redirect: path + '/' + saved });
    res.redirect(303, path + '/' + saved);
}

module.exports = { index, editor, save };

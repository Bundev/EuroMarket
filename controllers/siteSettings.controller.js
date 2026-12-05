const multer = require('multer');
const branding = require('../services/siteBranding');
const { keys, languages, translate, defaultSiteName } = require('../services/i18n');

const base = '/admin/system/site-settings';
const upload = multer({ storage: multer.memoryStorage(), limits: {
    files: 4, fileSize: branding.maxFileSize, fields: 22, fieldSize: 2048, parts: 27
} }).fields(Object.keys(branding.assets).map(name => ({ name, maxCount: 1 })));

async function page(req, res) {
    const settings = res.locals.siteBranding;
    const tr = res.locals.tr;
    res.locals.pageBreadcrumbs = [
        { name: tr('home'), path: '/', literal: true },
        { name: tr('administration'), path: '/admin', literal: true },
        { name: tr('migrationSystem'), path: '/admin/system', literal: true },
        { name: tr('brandSettingsTitle'), path: base, literal: true }
    ];
    const requestedPage = typeof req.query.page === 'string' && /^\d{1,9}$/.test(req.query.page) ? req.query.page : 1;
    res.status(settings.available ? 200 : 503).render('admin/site-settings', {
        base, settings, defaultSiteName, assets: branding.assets, networks: branding.networks,
        history: settings.available ? await branding.history(requestedPage) : null,
        languages: keys.map(code => [code, languages[code], translate(code, 'brandDefaultSlogan')]),
        updated: req.query.saved === '1'
    });
}

async function save(req, res) {
    try {
        if (!res.locals.siteBranding.available) throw branding.fail('brandMigrationNeeded', 409);
        if (!req.is('multipart/form-data')) throw branding.fail('brandInvalidImage');
        try {
            await new Promise((resolve, reject) => upload(req, res, error => error ? reject(error) : resolve()));
        } catch {
            throw branding.fail('brandInvalidImage');
        }
        await branding.change(res.locals.admin.id, 'save', req.body.revision, { fields: req.body, files: req.files || {} });
        res.json({ location: base + '?saved=1' });
    } catch (error) {
        if (![400, 403, 404, 409].includes(error.status)) throw error;
        const fieldErrors = error.fieldErrors && Object.fromEntries(Object.entries(error.fieldErrors)
            .map(([field, key]) => [field, res.locals.tr(key)]));
        res.status(error.status).json({ error: res.locals.tr(error.message), fieldErrors });
    }
}

async function restore(req, res) {
    if (!res.locals.siteBranding.available) throw branding.fail('brandMigrationNeeded', 409);
    const operation = req.params.id ? 'restore' : 'reset';
    await branding.change(res.locals.admin.id, operation, req.body.revision, { restoreId: req.params.id });
    res.redirect(303, base + '?saved=1');
}

module.exports = { page, save, restore };

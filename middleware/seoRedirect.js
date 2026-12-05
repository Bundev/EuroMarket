const settings = require('../services/seoSettings');
const logError = require('../services/logError');

module.exports = async (req,res,next) => {
    if (!['GET','HEAD'].includes(req.method) || settings.privatePath(req.path)) return next();
    try {
        const config = res.locals.seoConfig || await settings.snapshot();
        const row = settings.redirect(config,req.path);
        if (!row) return next();
        const locale = req.explicitLocale;
        const destination = locale && !/^\/[a-z]{2}\//.test(row.target_path)
            ? require('../services/i18n').prefix(locale,row.target_path) : row.target_path;
        return res.redirect(row.code,destination);
    } catch(error) { logError('SEO_REDIRECT',error); next(); }
};

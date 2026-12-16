const db = require('../config/db');
const branding = require('../services/siteBranding');
const breadcrumbs = require('../services/breadcrumbs');
const crypto = require('crypto');
const favoriteModel = require('../models/favorite.model');
const { unreadCountSql } = require('../models/message.model');
const { latestUnreadSql, unreadFromSql } = require('../models/notification.model');
const locale = require('./locale');
const accountRestriction = require('../models/accountRestriction.model');
const supportLabel = require('../services/supportLabels');
const marketSettings = require('../services/marketSettings');
const { pages: siteInfoPages, isSiteInfoPage } = require('../services/siteInfoPages');
const { attributeTextFor } = require('../services/attributePresentation');

async function unreadCounters(userId) {
    if (!userId) return { messages:0, notifications:0, latest:'0' };
    const [[row]] = await db.execute(`SELECT (${unreadCountSql}) AS messages,
        COUNT(*) AS notifications, ${latestUnreadSql} AS latest ${unreadFromSql}`,
    [userId,userId,userId,userId]);
    return { messages:Number(row.messages), notifications:Number(row.notifications), latest:row.latest };
}

async function pageContext(req, res, next) {
    try {
        const isSearchSuggestion = req.path === '/api/search/suggestions';
        let viewingHistoryEnabled = false;
        let preferred;
        if (req.session.user && !isSearchSuggestion) {
            const [users] = await db.execute('SELECT id, name, role, status, save_listing_history, preferred_locale FROM users WHERE id = ?', [req.session.user.id]);
            if (!users.length || users[0].status !== 'active') {
                if (users[0]?.status === 'blocked') req.session.restrictedUserId = users[0].id;
                delete req.session.user;
            }
            else {
                req.session.user = { id: users[0].id, name: users[0].name, role: users[0].role };
                viewingHistoryEnabled = Boolean(users[0].save_listing_history);
                preferred = users[0].preferred_locale;
            }
        }
        req.marketSettings ??= await marketSettings.publicLanguages();
        if (req.method === 'GET' && req.path === '/api/messages/unread') {
            locale.bind(req,res,preferred);
            const userId = req.session.user?.id;
            if (!userId) return next();
            const [counters,showEmailReminder] = await Promise.all([
                unreadCounters(userId),
                req.query.email_reminder === '1' ? require('../services/emailReminders').banner(userId) : false
            ]);
            Object.assign(res.locals,{ pulseUserId:userId, unreadMessages:counters.messages, unreadNotifications:counters.notifications,
                latestUnreadNotification:counters.latest, showEmailReminder });
            return next();
        }
        [res.locals.seoConfig, res.locals.siteBranding] = await Promise.all([require('../services/seoSettings').snapshot(), branding.publicRead()]);
        locale.bind(req,res,preferred);
        res.locals.brandSlogan = branding.slogan(res.locals.siteBranding, res.locals.contentLocale.language, res.locals.publicDefault);
        const siteVisits = require('../services/siteVisits');
        res.locals.siteInfoPages = siteInfoPages;
        res.locals.siteStatus = status => res.locals.tr(['siteStatus',status[0].toUpperCase(),status.slice(1)].join(''));
        res.locals.siteFooterEnabled = isSiteInfoPage(req.path) || req.path==='/' || req.path==='/privacy' || req.path==='/search' ||
            /^\/(?:category\/[^/]+|listings\/\d+|listing\/\d+\/[^/]+|users\/\d+(?:\/reviews)?)\/?$/.test(req.path);
        const brandingLinks = res.locals.siteBranding;
        res.locals.footerSocial = Object.entries(branding.networks).flatMap(([key, label]) => {
            const href = branding.footerUrl(brandingLinks.social[key], key);
            return href ? [{ key, label, href }] : [];
        });
        res.locals.footerTermsUrl = branding.footerUrl(brandingLinks.termsUrl);
        res.locals.siteAnalyticsEnabled = !req.path.startsWith('/admin') &&
            (res.locals.siteFooterEnabled || siteVisits.optedIn(req)) && await siteVisits.enabled();
        res.locals.ga4Available = Boolean(res.locals.siteAnalyticsEnabled && await require('../services/seoGa4').available(res.locals.publicOrigin));
        if (!isSearchSuggestion && req.session.restrictedUserId && !req.session.user) {
            const details = await accountRestriction.findBlocked(req.session.restrictedUserId);
            if (!details) delete req.session.restrictedUserId;
            else {
                res.locals.accountRestriction = details;
                res.locals.accountRestrictionReasons = accountRestriction.reasons;
                res.locals.restrictionSupportPath = details.appeal_id ? '/support/' + details.appeal_id : '/support/new';
                res.locals.restrictionAppealStatus = details.appeal_status ? supportLabel('status',details.appeal_status) : null;
                res.set('Cache-Control', 'private, no-store');
            }
        }
        if (!isSearchSuggestion) {
            const language = res.locals.contentLocale.language;
            const attributeTerms = await require('../models/translationTerms.model').attributes(language);
            res.locals.attributeText = attributeTextFor(language,attributeTerms);
        }
        const countries = await marketSettings.countriesFor(req.query.country);
        const isValidCountry = code => code === 'all' ||
            countries.some(country => country.code === code);
        const defaultCountry = countries.some(country => country.code === 'DE') ? 'DE' : 'all';
        let selectedCountry = isValidCountry(req.session.selectedCountry)
            ? req.session.selectedCountry
            : defaultCountry;

        if (isSearchSuggestion) {
            res.locals.countries = countries;
            res.locals.selectedCountryInfo = countries.find(country => country.code === selectedCountry) || null;
            return next();
        }
        if (typeof req.query.country === 'string' && isValidCountry(req.query.country)) {
            selectedCountry = req.query.country;
        }
        req.session.selectedCountry = selectedCountry;
        if (!req.session.favoritesCsrfToken) {
            req.session.favoritesCsrfToken = crypto.randomBytes(32).toString('hex');
        }
        const favorites = req.session.user
            ? await favoriteModel.getUserFavorites(req.session.user.id)
            : [];
        const counters = await unreadCounters(req.session.user?.id);
        const publicHeader = !/^\/(?:admin|api|profile\/email)(?:\/|$)/.test(req.path) && req.accepts(['html','json']) === 'html';
        const pollReminder = req.query.email_reminder === '1' && /^\/api\/messages(?:\/|$)/.test(req.path);
        const showEmailReminder = Boolean(req.session.user && req.method === 'GET' && (publicHeader || pollReminder) &&
            await require('../services/emailReminders').banner(req.session.user.id));
        if (showEmailReminder && publicHeader) res.set('Cache-Control', 'private, no-store');

        Object.assign(res.locals, {
            pageBreadcrumbs: breadcrumbs.forRequest(req),
            user: req.session.user || null,
            viewingHistoryEnabled,
            showEmailReminder,
            unreadMessages: counters.messages,
            unreadNotifications: counters.notifications,
            latestUnreadNotification: counters.latest,
            countries,
            selectedCountry,
            headerSearchQuery: typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '',
            favoritesCsrfToken: req.session.favoritesCsrfToken,
            favoriteIds: new Set(favorites.map(item => Number(item.listing_id))),
            unavailableFavorites: favorites.filter(item => item.status !== 'active').length,
            selectedCountryInfo: countries.find(country => country.code === selectedCountry) || null
        });
        if (res.locals.accountRestriction && (['/account-restriction', '/profile', '/listings/create', '/my-listings'].includes(req.path) ||
            /^\/listings\/\d+\/edit$/.test(req.path) ||
            (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !['/login', '/login/second-factor', '/logout', '/locale', '/password-recovery', '/password-reset'].includes(req.path) &&
                !(req.method === 'POST' && /^\/support(?:\/[1-9]\d*(?:\/read)?)?$/.test(req.path))))) {
            if (req.path.startsWith('/api/') || req.get('Accept')?.includes('application/json')) {
                return res.status(403).json({ error: res.locals.tr('accountBlockCreatedNotice'), restrictionUrl: '/account-restriction' });
            }
            return res.status(403).render('pages/account-restriction');
        }
        next();
    } catch (error) {
        next(error);
    }
}

module.exports = pageContext;

const logError = require('../services/logError');

const { getAllCategories, listingCounts } = require('../models/category.model');
const listingModel = require('../models/listing.model');
const recentlyViewed = require('../models/recentlyViewed.model');
const seo = require('../services/seo');
const recommendations = require('../models/recommendation.model');
const cardCategories = require('../services/cardCategories');
const { priceReductions } = require('../models/marketplaceTools.model');
const { localizeCategories } = require('../models/translations.model');
const { keys, translate } = require('../services/i18n');

function preferences(req, res) {
    return { userId: req.session.user?.id, countryId: res.locals.selectedCountryInfo?.id,
        historyEnabled: res.locals.viewingHistoryEnabled };
}

async function feed(req, res) {
    const sort = req.query.sort === 'newest' ? 'newest' : 'relevance';
    const result = await recommendations({ ...preferences(req, res), sort, requestedPage: Number(req.query.page) });
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    res.render('pages/recommendations', { ...result, sort, listingPath: seo.listingPath,
        priceReductions: await priceReductions(result.listings),
        cardCategory: result.listings.length ? await cardCategories(undefined,res.locals.contentLocale?.language) : null,
        headerCountryAction: '/recommendations', headerCountrySort: sort,
        linkTo: page => '/recommendations?' + new URLSearchParams({ sort, page }) });
}

async function index(req, res) {
    try {
        const { selectedCountryInfo } = res.locals;
        const categoryTree = await localizeCategories(await getAllCategories({ includeInactive: true }), res.locals.contentLocale?.language);
        const categories = categoryTree.filter(item => item.is_active);
        const listings = await listingModel.getActiveListings(selectedCountryInfo?.id ?? null);
        const recentListings = res.locals.viewingHistoryEnabled ? await recentlyViewed.preview(req.session.user.id) : [];
        const recommended = await recommendations({ ...preferences(req, res), previewSize: 8 });
        res.set('Cache-Control', 'private, no-store');
        seo.apply(res, {
            path: '/', title: res.locals.siteBranding.name + ' — ' + (res.locals.tr?.('catalog') ?? translate('ru', 'catalog')),
            description: res.locals.tr?.('marketplace') ?? translate('ru', 'marketplace'),
            languages: keys,
            indexable: req.query.country === undefined
        });
        const homeSlider=await require('../services/homeSlider').home(req,res);
        const exclude=homeSlider?.slides.map(row=>row.campaign_id).filter(Boolean) || [];
        res.render('pages/home', {
            homeSlider,
            regionalLinks:await require('../services/regionalSeo').related(res.locals.seoConfig,
                await require('../services/marketSettings').publicLanguages(),res.locals.contentLocale.language),
            siteAd: await require('../services/siteAds').slot(req,res,'home',{country:selectedCountryInfo?.code,exclude}),
            categories,
            categoryCounts: await listingCounts(categoryTree, { countryId: selectedCountryInfo?.id ?? null }),
            cardCategory: await cardCategories(categoryTree),
            listings,
            priceReductions: await priceReductions([...listings, ...recentListings, ...recommended.listings]),
            recentListings,
            recommended: recommended.listings,
            listingPath: listing => res.locals.localPath(seo.listingPath(listing)),
            categoryLink: slug => res.locals.localPath(seo.categoryPath(slug)) + (selectedCountryInfo ? '?country_id=' + selectedCountryInfo.id : '')
        });
    } catch (error) {
        if (error.code==='ER_AVIZO_POOL_BUSY') return require('../middleware/httpErrors').busy(req,res);
        logError('Ошибка главной страницы:', error);
        res.status(500).send((res.locals?.tr?.('serverErrorShort') ?? translate('ru', 'serverErrorShort')));
    }
}

module.exports = { index, feed };

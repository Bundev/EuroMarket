const { findPublicById } = require('../models/user.model');
const { ratingFor } = require('../models/review.model');
const { searchListings } = require('../models/listing.model');
const cardCategories = require('../services/cardCategories');
const seo = require('../services/seo');
const follows = require('../models/follow.model');

const sorts = Object.freeze({
    newest: 'Сначала новые',
    price_asc: 'Сначала дешевле',
    price_desc: 'Сначала дороже'
});

function positiveInteger(value) {
    return typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

async function show(req, res) {
    // Viewer-specific favorites and CSRF state are rendered with the public catalog.
    res.set('Cache-Control', 'private, no-store');
    const sellerId = positiveInteger(req.params.id);
    const seller = sellerId && sellerId <= 4294967295 && await findPublicById(sellerId);
    if (!seller) return res.status(404).send((res.locals.tr?.('sellerNotFound') ?? 'Продавец не найден.'));

    const { sort: sortInput, page: pageInput } = req.query;
    const sort = typeof sortInput === 'string' && Object.hasOwn(sorts, sortInput) ? sortInput : 'newest';
    const [rating, catalog, follow] = await Promise.all([
        ratingFor(sellerId),
        searchListings({ sellerId, sort }, positiveInteger(pageInput) || 1),
        follows.summary(sellerId, req.session.user?.id)
    ]);
    const profilePath = seo.sellerProfilePath(sellerId);
    res.locals.pageBreadcrumbs = require('../services/breadcrumbs').trail({ name: seller.name, path: profilePath });
    const pageLabel = catalog.page > 1 ? res.locals.tr('localizedPageSuffix', { page: catalog.page }) : '';
    const label = seo.plain(seller.name, 72);
    const sellerLabel = label ? res.locals.tr('sellerSeoNamed', { name: label, id: sellerId }) : res.locals.tr('sellerSeoNumber', { id: sellerId });
    const indexable = (sortInput === undefined || sortInput === 'newest') &&
        (pageInput === undefined || String(catalog.page) === pageInput) &&
        Object.keys(req.query).every(key => /^(?:page|sort|utm_[a-z_]+|gclid|fbclid)$/.test(key));
    seo.apply(res, {
        path: seo.pagedPath(profilePath, catalog.page),
        title: sellerLabel + pageLabel + ' — ' + res.locals.siteBranding.name,
        description: res.locals.tr('sellerSeoDescription', {
            id: sellerId, name: label ? ' «' + label + '»' : '', listings: catalog.total, reviews: rating.total, page: pageLabel
        }),
        indexable
    });

    const linkTo = page => sort === 'newest' ? seo.pagedPath(profilePath, page)
        : profilePath + '?' + new URLSearchParams(page === 1 ? { sort } : { sort, page });
    res.render('pages/seller-profile', {
        cardCategory: await cardCategories(undefined,res.locals.contentLocale?.language),
        seller, rating, follow, ...catalog, sorts, sort, profilePath, linkTo,
        reviewsPath: seo.sellerPath(sellerId), listingPath: seo.listingPath,
        reportReasons: require('../models/sellerReport.model').reasons
    });
}

module.exports = { show };

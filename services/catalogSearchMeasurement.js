const { createHmac } = require('node:crypto');
const { keys } = require('./i18n');
const { normalize, popular, popularLabel } = require('./smartSearch');
const { params } = require('./searchFilters');
const { fieldsByKey } = require('./listingAttributes');
const { safeSearchText } = require('./catalogSearchText');
const anonymousSearchMarker = Buffer.alloc(32);

// Analytics may display only public suggestions, including their known aliases.
const publicPhrases = new Map(popular.flatMap(phrase =>
    keys.map(language => [normalize(popularLabel(phrase, language)), phrase])));
const prefetch = req => /prefetch|prerender/i.test(req.get('Sec-Purpose') || req.get('Purpose') || '') ||
    Boolean((req.get('Sec-Fetch-Dest') || req.get('Sec-Fetch-Site')) &&
        req.get('Sec-Fetch-Mode') && req.get('Sec-Fetch-Mode') !== 'navigate');

function measurableText(value) {
    if (!value) return true;
    return /\p{L}/u.test(value) && !/[@:/\\<>{}=]|(?:[\d+][\s().-]*){7}|\b(?:localhost|test|undefined|null|select|script)\b|(?:password|token|secret)\s/i.test(value);
}

const hint = ({ cityId, minPrice, maxPrice, attributeQuery }, correction) => {
    if (correction) return 'typo';
    if (attributeQuery || minPrice !== null) return 'strict';
    if (maxPrice !== null) return 'price';
    return cityId ? 'city' : 'supply';
};

function replay(filters, alias) {
    if (alias==null || alias.length>100) return null;
    if (filters.attributeFilters?.some(({key}) => !['enum','number'].includes(fieldsByKey.get(key)?.type))) return null;
    const query = params({ ...filters, search:alias }).toString();
    return query.length <= 512 ? query : null;
}

function replayPath(query, phrase, exact=false) {
    if (!query || query.length > 512) return null;
    const values = new URLSearchParams(query);
    const text=values.get('search') || '';
    const same=exact ? (text==='' ? phrase==='' : safeSearchText(text)===phrase) : publicPhrases.get(text)===phrase;
    if (!same || !values.size) return null;
    for (const [key,value] of values) {
        if (key==='search') continue;
        if (['category_id','country_id','city_id'].includes(key) && /^\d{1,10}$/.test(value)) continue;
        if (['min_price','max_price'].includes(key) && /^\d{1,10}(?:\.\d{1,2})?$/.test(value)) continue;
        if (key==='currency' && /^[A-Z]{3}$/.test(value)) continue;
        if (key==='sort' && /^[a-z_]{1,20}$/.test(value)) continue;
        const match=/^attr_([a-z0-9_]+)$/.exec(key);
        const name=match?.[1];
        if (name) {
            if (fieldsByKey.get(name)?.type==='enum' && /^[a-zA-Z0-9_-]{1,60}$/.test(value)) continue;
            if (fieldsByKey.get(name.replace(/_(?:min|max)$/,''))?.type==='number' &&
                /_(?:min|max)$/.test(name) && Number.isFinite(Number(value)) && /^-?\d{1,12}(?:\.\d{1,6})?$/.test(value)) continue;
        }
        return null;
    }
    return '/search?'+values;
}

function search(req, filters, category, total, requestedPage, correction) {
    if (req.session?.user?.role === 'admin' || prefetch(req) || req.query.edit_saved !== undefined) return null;
    const { countryId, cityId, categoryId, search, currency, minPrice, maxPrice, attributeQuery } = filters;
    const dimensions = { categoryId, countryId, cityId };
    const meaningful = search || cityId || currency || minPrice !== null || maxPrice !== null || attributeQuery ||
        (!category && (countryId || categoryId));
    if (!meaningful || requestedPage !== 1 ||
        (req.query.page !== undefined && req.query.page !== '1')) return dimensions;
    const alias = normalize(search);
    const eligibleText=measurableText(search)&&measurableText(alias);
    if (!req.catalogAnonymous && (!eligibleText || !process.env.SESSION_SECRET)) return dimensions;
    const searchText = search ? eligibleText ? safeSearchText(search) : null : '';
    const criteria = [searchText, countryId, cityId, categoryId, currency, minPrice, maxPrice, attributeQuery || ''];
    const signature = req.catalogAnonymous ? anonymousSearchMarker : createHmac('sha256', process.env.SESSION_SECRET).update(JSON.stringify(criteria)).digest();
    const phrase = eligibleText ? publicPhrases.get(alias) || null : null;
    const termLocales = phrase ? keys.filter(language=>normalize(popularLabel(phrase,language))===alias) : [];
    const empty = total === 0;
    return { ...dimensions, signature, empty, phrase, searchText, replay:replay(filters, searchText ?? (empty && phrase ? alias : null)),
        hint:empty ? hint(filters, correction) : null, locale:termLocales.length===1 ? termLocales[0] : null };
}

module.exports = { search, prefetch, replayPath };

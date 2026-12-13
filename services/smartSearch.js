const { getCategoryAncestors } = require('../models/category.model');
const { slugFor, termsFor } = require('./searchConcepts');
const { translate } = require('./i18n');

const aliases = {
    смартфон: ['smartphones'], телефон: ['phones'], ноутбук: ['laptops'], квартира: ['apartments'],
    сантехник: ['plumbing'], сантехника: ['plumbing'], volkswagen: ['vw'], vw: ['volkswagen']
};
const popular = ['iPhone', 'iPhone 15 Pro', 'Samsung', 'Samsung Galaxy', 'Samsung Galaxy S24', 'Mercedes',
    'BMW', 'BMW X5', 'Volkswagen', 'Volkswagen Golf', 'ноутбук', 'смартфон', 'квартира', 'сантехник'];
const popularLabels = new Map(['searchLaptopTerm','searchSmartphoneTerm','searchApartmentTerm','searchPlumberTerm']
    .map(key => [translate('ru', key), key]));
const popularLabel = (value, language) => popularLabels.has(value) ? translate(language, popularLabels.get(value)) : value;
const brandFields = "('car_brand','car_model','device_brand','device_model')";
const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[‐‑‒–—−]/gu, '-').replace(/\s+/gu, ' ').trim();
const tokenize = value => normalize(value).split(/[\s-]+/u).filter(Boolean);
const like = value => value.replace(/[!%_]/g, '!$&');
const aliasesFor = token => Object.hasOwn(aliases, token) ? aliases[token] : [];

function categoryIndex(categories) {
    const active = categories.filter(item => item.is_active);
    const byId = new Map(categories.map(item => [Number(item.id), item]));
    return active.map(item => {
        const trail = getCategoryAncestors(item, byId);
        if (trail.some(parent => !parent.is_active)) return null;
        return { item, trail, label: trail.map(parent => parent.name).join(' / ') };
    }).filter(Boolean);
}

function categoryMatches(token, index, equivalents) {
    const slugs = [...aliasesFor(token), slugFor(token,equivalents)];
    return index.filter(({ trail }) => trail.some(item => slugs.includes(item.slug) ||
        tokenize(item.name + ' ' + (item.originalName || '')).some(word => word === token || (token.length >= 3 && word.startsWith(token)))))
        .map(({ item }) => item.id);
}

function predicates(parts, pattern) {
    return parts.map(value => pattern === 'prefix' ? like(value) + '%' : '%' + like(value) + '%');
}

function textMatch(column, values) {
    return `(${values.map(() => column + " LIKE ? ESCAPE '!'").join(' OR ')})`;
}

function inCategories(ids) {
    return ids.length ? `l.category_id IN (${ids.map(() => '?').join(',')})` : 'FALSE';
}

function searchPlan(query, categories, equivalents, translatedLocale = null) {
    const normalized = normalize(query);
    const tokens = [...new Set(tokenize(normalized))];
    if (!tokens.length) tokens.push(normalized);
    const index = categoryIndex(categories);
    const tokensData = [];
    for (const token of tokens) {
        const candidates = new Set([token]);
        for (const word of aliasesFor(token)) {
            if (word === 'vw' || word === 'volkswagen') candidates.add(word);
        }
        for (const word of termsFor(token,equivalents)) candidates.add(word);
        const terms = Array.from(candidates).slice(0,10);
        tokensData.push({ terms, contains: predicates(terms), categoryIds: categoryMatches(token,index,equivalents) });
    }
    const terms = [...new Set(tokensData.flatMap(data => data.terms))];
    const categoryIds = [...new Set(tokensData.flatMap(data => data.categoryIds))];
    const words = [...new Set(terms.flatMap(term => term.match(/[\p{L}\p{N}]{2,}/gu) || []))];
    const prefix = predicates(terms, 'prefix');
    const branches = ['SELECT id FROM recent_candidates'];
    const candidateParams = [];
    if (words.length) {
        branches.push('SELECT id FROM listings WHERE MATCH(title,description) AGAINST (? IN BOOLEAN MODE)');
        const fullText=words.map(word => word+'*').join(' ');
        candidateParams.push(fullText);
        if(translatedLocale){
            branches.push("SELECT listing_id FROM listing_translations WHERE locale=? AND status='ready' AND MATCH(title,description) AGAINST (? IN BOOLEAN MODE)");
            const translatedWords=tokensData.map(data=>[...new Set(data.terms.flatMap(term=>term.match(/[\p{L}\p{N}]{2,}/gu)||[]))])
                .filter(group=>group.length).map(group=>'+('+group.map(word=>word+'*').join(' ')+')').join(' ');
            candidateParams.push(translatedLocale,translatedWords);
        }
    }
    branches.push(`SELECT listing_id FROM listing_attributes WHERE field_key IN ${brandFields} AND ${textMatch('text_value', prefix)}`);
    candidateParams.push(...prefix);
    if (categoryIds.length) {
        branches.push(`SELECT l.id FROM listings l WHERE ${inCategories(categoryIds)}`);
        candidateParams.push(...categoryIds);
    }
    branches.push(`SELECT l.id FROM cities natural_city JOIN listings l ON l.city_id=natural_city.id
        WHERE natural_city.is_active=1 AND ${textMatch('natural_city.name', prefix)}`);
    candidateParams.push(...prefix);

    const attributes = data => `EXISTS (SELECT 1 FROM listing_attributes sa WHERE sa.listing_id=l.id AND sa.field_key IN ${brandFields}
        AND ${textMatch('sa.text_value', data.contains)})`;
    const title = data => textMatch('l.title', data.contains);
    const textWhere = tokensData.map(data => `(${title(data)} OR ${attributes(data)} OR ${inCategories(data.categoryIds)}
        OR (ci.is_active=1 AND ${textMatch('ci.name', data.contains)}) OR ${textMatch('l.description', data.contains)}${translatedLocale?
            ' OR '+textMatch('tx.title',data.contains)+' OR '+textMatch('tx.description',data.contains):''})`).join(' AND ');
    const textParams = tokensData.flatMap(data => [...data.contains, ...data.contains, ...data.categoryIds, ...data.contains, ...data.contains,
        ...(translatedLocale?[...data.contains,...data.contains]:[])]);
    const ranking = [
        '(CASE WHEN l.title = ? THEN 100 ELSE 0 END)',
        "(CASE WHEN l.title LIKE ? ESCAPE '!' THEN 60 ELSE 0 END)",
        `(CASE WHEN ${tokens.map(() => "l.title LIKE ? ESCAPE '!'").join(' AND ')} THEN 40 ELSE 0 END)`,
        `(CASE WHEN ${tokensData.map(attributes).join(' AND ')} THEN 22 ELSE 0 END)`,
        `(CASE WHEN ${inCategories(categoryIds)} THEN 10 ELSE 0 END)`,
        `(CASE WHEN ${tokensData.map(data => textMatch('l.description', data.contains)).join(' AND ')} THEN 3 ELSE 0 END)`
    ].join(' + ');
    const tokenParams = tokensData.flatMap(data => data.contains);
    const scoreParams = [normalized, '%' + like(normalized) + '%', ...predicates(tokens), ...tokenParams, ...categoryIds, ...tokenParams];
    return { candidates: branches.join(' UNION DISTINCT '), candidateParams, textWhere, textParams, ranking, scoreParams, translatedLocale };
}

function distance(a, b, limit) {
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) {
            row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        if (Math.min(...row) > limit) return limit + 1;
        previous = row;
    }
    return previous[b.length];
}

function correction(query, categories, values = []) {
    const original = tokenize(query);
    if (original.length > 6) return null;
    const dictionary = [...new Set([...popular, ...Object.keys(aliases), ...values, ...categoryIndex(categories).map(({ item }) => item.name)]
        .flatMap(tokenize))].slice(0, 240);
    const fixed = original.map(token => {
        if (token.length < 4 || token.length > 24 || dictionary.includes(token) || /\d/u.test(token)) return token;
        let best = token, score = token.length >= 6 ? 3 : 2;
        for (const option of dictionary) {
            if (option[0] !== token[0] || option.length > 24) continue;
            const difference = distance(token, option, score - 1);
            if (difference < score) { score = difference; best = option; }
        }
        return best;
    });
    return fixed.some((token, i) => token !== original[i]) ? fixed.join(' ') : null;
}

module.exports = { normalize, tokenize, like, categoryIndex, searchPlan, correction, popular, popularLabel, brandFields };

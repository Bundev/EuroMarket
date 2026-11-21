const db = require('../config/db');
const { isServiceCategoryId } = require('./category.model');
const { url: logoUrl } = require('../services/carrierLogos');

const methods = Object.freeze({
    pickup: 'Самовывоз',
    city: 'Доставка по городу',
    domestic: 'Доставка по стране',
    international: 'Международная доставка'
});
const prices = Object.freeze({ free: 'Бесплатно', fixed: 'Фиксированная сумма', negotiable: 'По договорённости' });
const fields = ['method', 'priceType', 'amount', 'estimate', 'terms', 'carriers'];

function fail(message) {
    throw Object.assign(new Error(message), { status: 400, field: 'delivery' });
}

function parse(input) {
    let values;
    try {
        if (typeof input !== 'string' || input.length > 8000) throw new Error();
        values = JSON.parse(input);
    } catch { fail('Проверьте условия доставки.'); }
    if (!Array.isArray(values) || values.length > 4) fail('Выберите допустимые способы доставки.');
    const result = new Map();
    for (const item of values) {
        if (!item || typeof item !== 'object' || Object.keys(item).some(key => !fields.includes(key)) ||
            typeof item.method !== 'string' || !Object.hasOwn(methods, item.method) || result.has(item.method) ||
            typeof item.priceType !== 'string' || !Object.hasOwn(prices, item.priceType) ||
            typeof item.estimate !== 'string' || Array.from(item.estimate).length > 80 ||
            typeof item.terms !== 'string' || Array.from(item.terms).length > 500 ||
            !Array.isArray(item.carriers) || item.carriers.length > 12 ||
            new Set(item.carriers).size !== item.carriers.length ||
            item.carriers.some(id => typeof id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(id))) {
            fail('Проверьте способ, сроки и условия доставки.');
        }
        if ((item.method === 'pickup' && item.carriers.length) ||
            (['domestic', 'international'].includes(item.method) && !item.carriers.length)) {
            fail('Для доставки по стране или за границу выберите перевозчика. Для самовывоза он не нужен.');
        }
        let amount = null;
        if (item.priceType === 'fixed') {
            if (typeof item.amount !== 'string' || !/^(?:0|[1-9]\d{0,9})(?:[.,]\d{1,2})?$/.test(item.amount)) {
                fail('Укажите неотрицательную стоимость доставки с точностью до двух знаков.');
            }
            const [whole, fraction = ''] = item.amount.replace(',', '.').split('.');
            amount = whole + '.' + fraction.padEnd(2, '0');
        }
        result.set(item.method, { method: item.method, priceType: item.priceType, amount,
            estimate: item.estimate.trim(), terms: item.terms.trim(), carriers: [...item.carriers].sort() });
    }
    return Object.keys(methods).filter(method => result.has(method)).map(method => result.get(method));
}

async function catalog(connection = db, countryId) {
    const [rows] = await connection.execute(
        `SELECT p.id,p.name,p.logo_file,NULL AS countryId,1 AS international FROM delivery_carriers p
           WHERE p.is_active=1 AND p.is_universal=1
         UNION ALL
         SELECT p.id,p.name,p.logo_file,c.id,o.supports_international FROM delivery_carriers p
           JOIN delivery_carrier_origins o ON o.carrier_id=p.id AND o.is_active=1
           JOIN countries c ON c.code=o.country_code AND c.is_active=1
           WHERE p.is_active=1 AND p.is_universal=0${countryId === undefined ? '' : ' AND c.id=?'}
         ORDER BY name,id`, countryId === undefined ? [] : [countryId]);
    return rows.map(({ logo_file, ...carrier }) => ({ ...carrier, logoUrl: logoUrl(logo_file) }));
}

async function validate(options, categoryId, countryId, connection) {
    if (!options.length) return;
    if (await isServiceCategoryId(connection, categoryId)) fail('Условия доставки доступны только для товаров.');
    if (!options.some(item => item.carriers.length)) return;
    const available = new Map((await catalog(connection, countryId)).map(carrier => [carrier.id, carrier]));
    for (const item of options) {
        if (item.carriers.some(id => !available.has(id) ||
            (item.method === 'international' && !available.get(id).international))) {
            fail('Выберите службы с поддержкой выбранного способа доставки из страны объявления.');
        }
    }
}

async function load(listingId, connection = db, snapshot) {
    const [rows] = await connection.execute(
        `SELECT d.method,d.price_type AS priceType,d.amount,d.estimate,d.terms,p.id AS carrierId,p.name AS carrierName,p.logo_file
         FROM listing_delivery d LEFT JOIN listing_delivery_carriers dc ON dc.listing_id=d.listing_id AND dc.method=d.method
         LEFT JOIN delivery_carriers p ON p.id=dc.carrier_id
         WHERE d.listing_id=?${snapshot ? ' AND EXISTS (SELECT 1 FROM listings l WHERE l.id=d.listing_id AND l.review_version=? AND l.status=?)' : ''}
         ORDER BY d.method,dc.carrier_id`, snapshot ? [listingId, snapshot.review_version, snapshot.status] : [listingId]);
    const options = new Map();
    for (const row of rows) {
        if (!options.has(row.method)) {
            const { method, priceType, amount, estimate, terms } = row;
            options.set(method, { method, priceType, amount, estimate, terms, carriers: [], carrierEntries: [] });
        }
        if (row.carrierId) {
            const option = options.get(row.method);
            option.carriers.push(row.carrierId);
            option.carrierEntries.push({ id: row.carrierId, name: row.carrierName, logoUrl: logoUrl(row.logo_file) });
        }
    }
    return [...options.values()];
}

async function replace(listingId, options, connection) {
    await connection.execute('DELETE FROM listing_delivery WHERE listing_id=?', [listingId]);
    if (!options.length) return;
    const values = options.map(({ method, priceType, amount, estimate, terms }) =>
        [listingId, method, priceType, amount, estimate, terms]);
    await connection.query('INSERT INTO listing_delivery(listing_id,method,price_type,amount,estimate,terms) VALUES ?', [values]);
    const carriers = options.flatMap(item => item.carriers.map(id => [listingId, item.method, id]));
    if (carriers.length) {
        await connection.query('INSERT INTO listing_delivery_carriers(listing_id,method,carrier_id) VALUES ?', [carriers]);
    }
}

module.exports = { methods, prices, parse, catalog, validate, load, replace, fail };

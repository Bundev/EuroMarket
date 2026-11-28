const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ejs = require('ejs');
const i18n = require('../services/i18n');
const locale = require('../middleware/locale');
const db = require('../config/db');
const pageContext = require('../middleware/pageContext');
const translationTerms = require('../models/translationTerms.model');
const attributes = require('../services/listingAttributes');
const { presentAttributeGroups } = require('../services/attributePresentation');
const { attributeRecords, translatedLocales } = require('../services/i18nSeed');

const seed = fs.readFileSync(path.join(__dirname, '../database/seed.sql'), 'utf8');
const countries = [...seed.matchAll(/\('([A-Z]{2})', '([^']+)', '([A-Z]{3})', '[a-z]+'\)/g)]
    .map(([, code, name, currency], index) => Object.freeze({ id: index + 1, code, name, currency }));

function request(language, session = {}) {
    return { method: 'GET', path: '/profile', url: '/profile', session, query: {},
        get: name => name === 'Accept-Language' ? language : undefined };
}

test('SQL country labels follow all eight locales and preserve stored geography and unknown names', () => {
    assert.equal(countries.length, 10);
    assert.deepEqual(i18n.keys.map(language => i18n.countryName(language, 'DE', 'Германия')),
        ['Germany', 'Німеччина', 'Deutschland', 'Niemcy', 'Allemagne', 'Alemania', 'Germania', 'Германия']);
    for (const language of i18n.keys) {
        const res = { locals: {}, vary() {}, set() {} };
        locale.bind(request(language), res);
        const expected = new Intl.DisplayNames([language], { type: 'region', fallback: 'none' });
        for (const country of countries) assert.equal(res.locals.countryName(country.code, country.name), expected.of(country.code));
        assert.equal(res.locals.countryName('ZZ', '<local & custom>'), '<local & custom>');
        assert.equal(res.locals.countryName(null, null), null);
        assert.equal(ejs.render('<%= countryName("ZZ", "<local & custom>") %>', res.locals), '&lt;local &amp; custom&gt;');
    }
});

test('page context keeps country identity when language changes and uses seed translations for untranslated attribute records', async () => {
    const execute = db.execute;
    const storedAttributes = translationTerms.attributes;
    const session = { selectedCountry: 'PL' };
    const measurements = [];
    db.execute = async sql => {
        assert.match(sql, /FROM countries/);
        return [countries];
    };
    translationTerms.attributes = async language => language === 'ru' ? new Map() :
        new Map([[['car_fuel', 'label', ''].join('\0'), 'Custom translated label']]);
    try {
        for (const language of i18n.keys) {
            const req = request(language, session);
            const res = { locals: {}, vary() {}, set() {} };
            await new Promise((resolve, reject) => pageContext(req, res, error => error ? reject(error) : resolve()));
            assert.equal(session.selectedCountry, 'PL');
            assert.strictEqual(res.locals.selectedCountryInfo, countries.find(c => c.code === 'PL'));
            assert.equal(res.locals.selectedCountryInfo.currency, 'PLN');
            assert.equal(res.locals.countryName('PL', 'Польша'), i18n.countryName(language, 'PL', 'Польша'));
            const header = await ejs.renderFile(path.join(__dirname, '../views/partials/header.ejs'), res.locals);
            assert.match(header, /name="country_id" value="2"/);
            for (const country of countries) {
                const marker = `value="${country.code}" ${country.code === 'PL' ? 'selected' : ''}>`;
                assert.ok(header.includes(marker + ejs.escapeXML(res.locals.countryName(country.code, country.name))), country.code);
                measurements.push({ code:country.code, id:country.id, currency:country.currency, language,
                    label:res.locals.countryName(country.code, country.name), selected:country.code === session.selectedCountry, status:'PASS' });
            }
            assert.equal(res.locals.attributeText('car_fuel', 'label', 'Топливо'), language === 'ru' ? 'Топливо' : 'Custom translated label');
            const index = translatedLocales.indexOf(language);
            if (index < 0) continue;
            for (const { id: [field, part, source], labels } of attributeRecords()) {
                const expected = field === 'car_fuel' && part === 'label' ? 'Custom translated label' : labels[index];
                assert.equal(res.locals.attributeText(field, part, 'SOURCE', source), expected);
            }
            const fields = attributes.fieldsFor(1, [{ id: 1, system_key: 'vehicles' }]);
            const filename = path.join(__dirname, '../views/partials/attribute-fields.ejs');
            const groups = presentAttributeGroups([{ fields, ids: [1] }],res.locals);
            const html = await ejs.renderFile(filename, { ...res.locals, groups,
                categorySelect: '#category', selectedCategoryId: 1, values: new Map(), filterMode: false });
            assert.match(html, /value="good"/);
            assert.ok(html.includes(ejs.escapeXML(res.locals.attributeText('condition', 'hint', '', 'good'))));
        }
        assert.equal(measurements.length, 80);
        const batch = process.env.EUROMARKET_COUNTRY_MATRIX_BATCH24 === '1' ? '024' :
            process.env.EUROMARKET_COUNTRY_MATRIX_BATCH23 === '1' ? '023' :
            process.env.EUROMARKET_COUNTRY_MATRIX_BATCH22 === '1' ? '022' :
            process.env.EUROMARKET_COUNTRY_MATRIX_BATCH21 === '1' ? '021' :
            process.env.EUROMARKET_COUNTRY_MATRIX_BATCH20 === '1' ? '020' :
            process.env.EUROMARKET_COUNTRY_MATRIX_BATCH19 === '1' ? '019' :
            process.env.EUROMARKET_COUNTRY_MATRIX_BATCH18 === '1' ? '018' : null;
        if (batch) {
            const output = path.join(__dirname, '../docs/i18n-batch-' + batch + '-country-matrix.json');
            fs.writeFileSync(output + '.tmp', JSON.stringify({ count:measurements.length, measurements }, null, 2) + '\n');
            fs.renameSync(output + '.tmp', output);
        }
    } finally {
        db.execute = execute;
        translationTerms.attributes = storedAttributes;
    }
});

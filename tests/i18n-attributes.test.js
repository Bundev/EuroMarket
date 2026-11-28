const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ejs = require('ejs');
const i18n = require('../services/i18n');
const attributes = require('../services/listingAttributes');
const { presentAttributeGroups } = require('../services/attributePresentation');
const listingAttributes = require('../models/listingAttributes.model');
const pageContext = require('../middleware/pageContext');
const db = require('../config/db');
const translationTerms = require('../models/translationTerms.model');
const baseline = require('../docs/i18n-batch-016-reconciliation.json');

const ids = require('../docs/i18n-batch-016-strict-review.json').next_batch.translated_attribute_source_ids;
const cases = ids.map(id => baseline.current.find(row => row.id === id));
const templates = path.join(__dirname, '../views/partials/attribute-fields.ejs');
const profiles = ['vehicles', 'electronics', 'real-estate'].map((system_key, index) => {
    const id = index + 1;
    return { id, system_key, fields: attributes.fieldsFor(id, [{ id, system_key }]) };
});

function context(language) {
    const req = { session: {}, url: '/search', path: '/search', query: {}, get: name => name === 'Accept-Language' ? language : undefined };
    const res = { locals: {}, vary() {}, set() {} };
    return new Promise((resolve, reject) => pageContext(req, res, error => error ? reject(error) : resolve(res.locals)));
}

test('the form boundary translates condition hints before rendering and detects a raw projection', async () => {
    const { attributeTextFor } = require('../services/attributePresentation');
    const { attributeRecords, translatedLocales } = require('../services/i18nSeed');
    const [field] = attributes.fieldsFor(1,[{id:1,system_key:'electronics'}]).filter(item=>item.key==='condition');
    const rawHint = field.options.find(option=>option.code==='new').hint;
    const translations = attributeRecords().find(({id})=>id.join('/')==='condition/hint/new').labels;
    for (const [index,language] of translatedLocales.entries()) {
        const tr=(key,params)=>i18n.translate(language,key,params);
        const prepared = presentAttributeGroups([{ids:[1],fields:[field]}],{tr,attributeText:attributeTextFor(language,new Map())});
        const mutated = structuredClone(prepared);
        mutated[0].fields[0].options[0].hint=rawHint;
        const render = groups=>ejs.renderFile(templates,{groups,tr,categorySelect:'fixture',selectedCategoryId:1,values:new Map(),filterMode:false});
        const expected = ejs.escapeXML(translations[index]);
        assert.ok((await render(prepared)).includes('<dd>'+expected+'</dd>'),language);
        const unsafe = await render(mutated);
        assert.ok(!unsafe.includes('<dd>'+expected+'</dd>'),language);
        assert.ok(unsafe.includes('<dd>'+ejs.escapeXML(rawHint)+'</dd>'));
        assert.equal(prepared[0].fields[0].options[0].code,'new');
    }
});

test('attribute catalog rejects a missing locale, copied Russian text and a missing attribute record', () => {
    const filename = require.resolve('../services/i18nSeed');
    const { createRequire } = require('node:module');
    const load = createRequire(filename);
    const script = vm.runInThisContext('(function(require,module,__dirname){' + fs.readFileSync(filename, 'utf8') + '\n})');
    for (const [change, expected] of [
        [text => text.replace('|Mileage|', '| |'), /attributes.psv/],
        [text => text.replace('|Mileage|', '|Пробег|'), /Cyrillic attribute translation in en/],
        [text => text.split(/\r?\n/).filter(line => !line.startsWith('car_mileage|label|')).join('\n'), /Attribute seed does not match definitions/]
    ]) {
        const module = { exports: {} };
        script(name => name === 'node:fs' ? { readFileSync(file, encoding) {
            const text = fs.readFileSync(file, encoding);
            if (!file.endsWith('attributes.psv')) return text;
            const mutated = change(text);
            assert.notEqual(mutated, text);
            return mutated;
        } } : load(name), module, path.dirname(filename));
        assert.throws(module.exports.prepared, expected);
    }
});

test('all 37 source values are translated in the editor and applicable display and filter paths', async () => {
    assert.equal(cases.length, 37);
    const previousQuery = db.execute;
    const previousAttributes = translationTerms.attributes;
    db.execute = async sql => {
        assert.match(sql, /FROM countries/);
        return [[{ id: 1, code: 'DE', name: 'Германия', currency: 'EUR' }]];
    };
    translationTerms.attributes = async () => new Map();
    const measurements = [];
    try {
        for (const language of i18n.keys) {
            const locals = await context(language);
            for (const row of cases) {
                const [key, part, source] = row.evidence.translation_key.split('/');
                const profile = profiles.find(candidate => candidate.fields.some(field => field.key === key &&
                    (key !== 'condition' || field.options.some(option => option.code === source))));
                const field = profile.fields.find(item => item.key === key);
                const expected = row.evidence.translations[language];
                const actual = locals.attributeText(key, part, row.text, source);
                assert.equal(actual, expected, `${row.id} ${language}`);
                const value = source || (field.type === 'number' ? '2' : field.options?.[0] ?? 'fixture');
                const fieldName = 'attr_' + key;
                const values = new Map([[key, value]]);
                const groups = presentAttributeGroups([{ ids: [profile.id], fields: [field] }],locals);
                const render = (filterMode, inputs) => ejs.renderFile(templates, { ...locals, groups,
                    categorySelect: 'fixture', selectedCategoryId: profile.id, values: inputs, filterMode });
                const edit = await render(false, values);
                assert.ok(edit.includes(ejs.escapeXML(expected)), `editor ${row.id} ${language}`);
                const paths = { create_edit: 'PASS' };
                if (part === 'hint') {
                    paths.listing_comparison_and_filters = 'NOT_APPLICABLE: hints appear only in the editor';
                } else {
                    const normalized = attributes.listingValues([field], { [fieldName]: value }).get(key);
                    assert.equal(normalized, field.type === 'number' ? Number(value) : value);
                    const [shown] = listingAttributes.formatted(new Map([[key, normalized]]), null, { text: locals.attributeText });
                    assert.ok(shown[part === 'label' ? 'label' : 'value'].includes(expected));
                    paths.listing_comparison = 'PASS';
                    const input = field.type === 'number' ? { [fieldName + '_min']: value } : { [fieldName]: value };
                    const filters = attributes.filters([field], input);
                    assert.equal(filters.query.get(Object.keys(input)[0]), value);
                    assert.ok((await render(true, filters.query)).includes(ejs.escapeXML(expected)));
                    const saved = attributes.savedFilters(profile.id, [{ id: profile.id, system_key: profile.system_key }], filters.query);
                    assert.deepEqual(saved.constraints, filters.constraints);
                    assert.ok(attributes.labels(saved.constraints, locals)[0].includes(expected));
                    paths.search_and_saved_filters = 'PASS';
                }
                measurements.push({ id: row.id, attribute: key, part, source: row.text, stored_value: source || null,
                    category: profile.system_key, language, expected, actual, paths, status: 'PASS' });
            }
        }
        assert.equal(measurements.length, 296);
        const batch = process.env.EUROMARKET_ATTRIBUTE_MATRIX_BATCH24 === '1' ? '024' :
            process.env.EUROMARKET_ATTRIBUTE_MATRIX_BATCH23 === '1' ? '023' :
            process.env.EUROMARKET_ATTRIBUTE_MATRIX_BATCH22 === '1' ? '022' :
            process.env.EUROMARKET_ATTRIBUTE_MATRIX_BATCH21 === '1' ? '021' :
            process.env.EUROMARKET_ATTRIBUTE_MATRIX_BATCH20 === '1' ? '020' :
            process.env.EUROMARKET_ATTRIBUTE_MATRIX_BATCH19 === '1' ? '019' :
            process.env.EUROMARKET_ATTRIBUTE_MATRIX_BATCH18 === '1' ? '018' :
            process.env.EUROMARKET_ATTRIBUTE_MATRIX_BATCH17 === '1' ? '017' : null;
        if (batch) {
            const output = path.join(__dirname, '../docs/i18n-batch-' + batch + '-attribute-matrix.json');
            const tmp = output + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify({ count: measurements.length, measurements }, null, 2) + '\n');
            fs.renameSync(tmp, output);
        }
    } finally {
        db.execute = previousQuery;
        translationTerms.attributes = previousAttributes;
    }
});

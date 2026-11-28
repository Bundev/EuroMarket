const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { keys } = require('./i18n');
const { fieldsByKey, conditionOption } = require('./listingAttributes');

const dbPath = path.join(__dirname,'../database');
const read = name => fs.readFileSync(path.join(dbPath,name),'utf8');
const translatedLocales = keys.filter(locale => locale !== 'ru');
function records(file,prefix) {
    const [header,...rows] = read(file).trimEnd().split(/\r?\n/);
    assert.deepEqual(header.split('|'),[...prefix,...translatedLocales]);
    const unique = new Set();
    return rows.map((row,i) => {
        const values = row.split('|');
        const id = values.slice(0,prefix.length);
        const labels = values.slice(prefix.length);
        assert.equal(labels.length,translatedLocales.length,file + ':' + (i+2));
        assert.ok(labels.every(label => label.trim() && label.length <= (prefix.length === 1 ? 150 : 300)),file + ':' + (i+2));
        assert.ok(!unique.has(id.join('\0')),file + ': duplicate ' + id.join('/'));
        unique.add(id.join('\0'));
        return { id,labels };
    });
}
function scope() {
    const [,roots,branches,leaves] = read('migrations/027_category_catalog.sql').split('INSERT INTO categories(');
    const values = block => block.split(/\r?\n/).filter(line => /^\s*SELECT '/.test(line))
        .map(line => [...line.matchAll(/'([^']*)'/g)].map(match => match[1]));
    const categories = new Set([...values(roots).map(row => row[0]),...values(branches).map(row => row[1]),...values(leaves).map(row => row[3])]);
    const attributes = [];
    for (const [key,field] of fieldsByKey) {
        attributes.push([key,'label','']);
        if (field.unit) attributes.push([key,'unit','']);
        for (const option of field.options || []) {
            attributes.push([key,'value',option.code || option]);
            if (option.hint) attributes.push([key,'hint',option.code]);
        }
    }
    if (conditionOption('repair')) attributes.push(['condition','value','repair'],['condition','hint','repair']);
    return { categories,attributes };
}
function attributeRecords() {
    const rows = records('i18n/attributes.psv',['field','part','source']);
    for (const { id, labels } of rows) {
        for (const [index, language] of translatedLocales.entries()) {
            assert.ok(language === 'uk' || !/\p{Script=Cyrillic}/u.test(labels[index]),
                'Cyrillic attribute translation in ' + language + ': ' + id.join('/'));
        }
    }
    return rows;
}
function prepared() {
    const category = records('i18n/categories.psv',['slug']);
    const attribute = attributeRecords();
    const required = scope();
    const seeded = new Set([...read('migrations/029_multilingual.sql').matchAll(/SELECT '([^']+)'(?: AS slug)?,\s*'en'/g)].map(match => match[1]));
    const remaining = [...required.categories].filter(slug => !seeded.has(slug));
    assert.deepEqual(category.map(row => row.id[0]).sort(),remaining.sort(),'Category seed does not match catalog 027');
    assert.deepEqual(attribute.map(row => row.id.join('\0')).sort(),required.attributes.map(row => row.join('\0')).sort(),'Attribute seed does not match definitions');
    return { category,attribute,required,seeded };
}
module.exports = { prepared, attributeRecords, translatedLocales };

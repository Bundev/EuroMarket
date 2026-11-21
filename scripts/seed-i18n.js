const { prepared,translatedLocales } = require('../services/i18nSeed');

const { category,attribute } = prepared();
// Hex literals avoid dependency on the client code page and SQL escaping modes.
const quote = value => "CONVERT(X'" + Buffer.from(value,'utf8').toString('hex') + "' USING utf8mb4)";
const rows = (records,params) => records.flatMap(({id,labels}) => labels.map((label,index) =>
    params(id,translatedLocales[index],label).map(quote).join(',')));
const categoryRows = rows(category,(id,locale,label) => [id[0],locale,label])
    .map((row,index) => {
        const fields = row.split(',');
        return 'SELECT ' + fields.map((field,position) => field + (index === 0 ? ' AS ' + ['slug','locale','name'][position] : '')).join(',');
    });
const attributeRows = rows(attribute,(id,locale,label) => [locale,...id,label]).map(row => '(' + row + ')');
process.stdout.write(`START TRANSACTION;
INSERT INTO category_translations(category_id,locale,name)
SELECT COALESCE(c.id,a.category_id), seed.locale,seed.name
FROM (
${categoryRows.join('\nUNION ALL\n')}
) seed LEFT JOIN categories c ON c.slug=seed.slug
LEFT JOIN category_aliases a ON a.slug=seed.slug
WHERE COALESCE(c.id,a.category_id) IS NOT NULL
ON DUPLICATE KEY UPDATE name=category_translations.name;

INSERT INTO attribute_translations(locale,field_key,part,source_value,translated_text) VALUES
${attributeRows.join(',\n')}
ON DUPLICATE KEY UPDATE translated_text=attribute_translations.translated_text;
COMMIT;
`);

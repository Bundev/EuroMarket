const { pipeline } = require('node:stream/promises');
const xlsx = require('./listingImportXlsx');

async function send(res, format, filename, sheetName, rows) {
    res.set({
        'Cache-Control': 'private, no-store',
        'Content-Disposition': 'attachment; filename="' + filename + '.' + format + '"'
    });
    if (format === 'xlsx') {
        res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        await pipeline(xlsx.write(rows, { sheetName }), res);
        return;
    }
    const cell = value => {
        let text = String(value ?? '');
        if (typeof value === 'string' && /^\s*[=+@\-]/.test(text)) text = "'" + text;
        return '"' + text.replaceAll('"', '""') + '"';
    };
    res.type('text/csv').send('\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n'));
}

module.exports = { send };

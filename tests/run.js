const { readdirSync } = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const verifyTestEnvironment = require('./test-environment');

async function installLocaleFixture(db) {
    const [[target]] = await db.query('SELECT DATABASE() AS name');
    if (target.name !== 'euromarket_test') throw new Error('Locale fixture requires euromarket_test');
    const [previous] = await db.query('SELECT * FROM market_locale_settings WHERE id=1').catch(error=>{
        if (error.code === 'ER_NO_SUCH_TABLE') return [[]];
        throw error;
    });
    if (!previous.length) {
        const [countries] = await db.query('SELECT id,is_active FROM countries');
        const connection = await db.getConnection();
        try {
            await require('./apply-migrations')(connection,['034_market_settings.sql']);
        } finally {
            connection.release();
        }
        for (const row of countries) await db.execute('UPDATE countries SET is_active=? WHERE id=?',[row.is_active,row.id]);
    }
    // Existing suites cover all eight dictionaries. The market suite exercises the restricted rollout separately.
    const locales = JSON.stringify(require('../services/i18n').keys);
    await db.execute("UPDATE market_locale_settings SET public_languages=?,admin_languages=?,public_default='ru',admin_default='ru' WHERE id=1",[locales,locales]);
    return async () => {
        if (!previous.length) return db.query('DELETE FROM market_locale_settings WHERE id=1');
        const row = previous[0];
        await db.execute('UPDATE market_locale_settings SET public_languages=?,admin_languages=?,public_default=?,admin_default=? WHERE id=1',
            [row.public_languages,row.admin_languages,row.public_default,row.admin_default]);
    };
}

async function main() {
    await verifyTestEnvironment();
    const suites = readdirSync(__dirname).filter(name => name.endsWith('.integration.js')).sort();
    if (!suites.length) throw new Error('Интеграционные наборы не найдены.');
    const db = require('../config/db');
    let failed = 0;
    let restore;
    try {
        restore = await installLocaleFixture(db);
        for (const suite of suites) {
            console.log('\n▶ ' + suite);
            const start = performance.now();
            const result = spawnSync(process.execPath, [path.join(__dirname, suite)], {
                stdio: 'inherit', cwd: path.join(__dirname, '..')
            });
            const passed = result.status === 0;
            if (!passed) failed++;
            console.log(`${passed ? 'PASS' : 'FAIL'} ${suite} (${((performance.now() - start) / 1000).toFixed(2)} с)`);
        }
    } finally {
        try { if(restore) await restore(); }
        finally { await db.end(); }
    }
    console.log(`\nВсего: ${suites.length}. Прошло: ${suites.length - failed}. Ошибок: ${failed}.`);
    process.exitCode = failed ? 1 : 0;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });

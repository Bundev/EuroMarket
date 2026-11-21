const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const catalog = fs.readFileSync(path.join(root, 'services/i18n.js'), 'utf8');
const audit = fs.readFileSync(path.join(__dirname, 'i18n-audit.js'), 'utf8');
const fixtures = {
    template: { file: 'views/fixture.ejs', content: '<h1>Пробная непереведённая подпись</h1>' },
    client: { file: 'public/js/fixture.js', content: "label.textContent = 'Пробный текст браузера';" },
    server: { file: 'controllers/fixture.js', content: "res.status(400).send('Пробная ошибка сервера');" }
};
const catalogMutations = {
    // A whitespace-only translation can pass the runtime truthiness check.
    missing: source => source.replace(/^    back:\[(['"])(.*?)\1,(['"])(.*?)\3,/m,
        (_, enQuote, en) => '    back:' + JSON.stringify([en, ' ']).slice(0, -1) + ','),
    placeholder: source => source.replace('Search: “{query}”', 'Search: “{wrong}”'),
    structure: source => source.replace(/^    back:.*$/m, "    back:['Back'],")
};
function runFixture(name) {
    const fixture = fixtures[name];
    const virtualFile = fixture && path.join(root, fixture.file);
    const dictionaryFile = path.join(root, 'services/i18n.js');
    const input = catalogMutations[name]?.(catalog) ?? catalog;
    if (catalogMutations[name]) assert.notEqual(input, catalog, name);
    const module = { exports: {} };
    new Function('module', input)(module);
    const virtualFs = {
        readFileSync(file, encoding) {
            if (file === dictionaryFile) return input;
            if (file === virtualFile) return fixture.content;
            return fs.readFileSync(file, encoding);
        },
        readdirSync(dir) {
            return virtualFile && dir === path.dirname(virtualFile) ? [path.basename(virtualFile)] : [];
        }
    };
    const auditProcess = { argv: ['node', 'i18n-audit.js', '--strict', '--json'] };
    new Function('__dirname', 'process', 'console', 'require', audit)(__dirname, auditProcess, console, name => {
        if (name === 'node:fs') return virtualFs;
        if (name === '../services/i18n') return module.exports;
        return require(name);
    });
    process.exitCode = auditProcess.exitCode || 0;
}

if (process.argv[2]) {
    runFixture(process.argv[2]);
} else {
    function launch(name) {
        const run = spawnSync(process.execPath, [__filename, name], { encoding: 'utf8' });
        assert.ifError(run.error);
        return run;
    }
    assert.equal(launch('clean').status, 0);
    for (const [name, fixture] of Object.entries(fixtures)) {
        const run = launch(name);
        assert.equal(run.status, 1, run.stderr);
        const report = JSON.parse(run.stdout);
        assert.equal(report.confirmedDistinct + report.requiresReview, 1);
        assert.equal(report.unresolved[0].file, fixture.file);
    }
    for (const [name, diagnostic] of Object.entries({
        missing: /uk:back is empty or missing/,
        placeholder: /en:queryHeading placeholder mismatch/,
        structure: /Invalid i18n key: back/
    })) {
        const run = launch(name);
        assert.equal(run.status, 1, run.stderr);
        assert.match(run.stderr, diagnostic);
    }
    console.log('i18n audit: clean fixture and six regressions passed');
}

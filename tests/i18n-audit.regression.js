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
const contexts = {
    diagnostic: { file: 'controllers/fixture.js', content: "const logError = require('../services/logError'); logError('Пробная диагностика', error);" },
    technicalBecameResponse: { file: 'controllers/fixture.js', content: "res.send('Пробная диагностика');" },
    adjacentResponse: { file: 'controllers/fixture.js', content: "const logError = require('../services/logError'); logError('Пробная диагностика', error);\nres.send('Пробная ошибка ответа');" },
    sameLineJson: { file: 'controllers/fixture.js', content: "const logError = require('../services/logError'); logError('Пробная диагностика', error); res.json({error: 'Пробная ошибка ответа'});" },
    knownJson: { file: 'controllers/fixture.js', content: "res.json({error: 'Ошибка сервера'});" },
    knownTemplate: { file: 'views/fixture.ejs', content: "<h1><%= 'Ошибка сервера' %></h1>" },
    translatedTemplate: { file: 'views/fixture.ejs', content: "<h1><%= tr('serverErrorShort') %></h1>" },
    unknownKey: { file: 'views/fixture.ejs', content: "<h1><%= tr('undefinedFixtureKey') %></h1>" },
    rawAttribute: { file: 'views/fixture.ejs', content: "<option><%= 'Пробное значение атрибута' %></option>" }
};
const flows = {
    localDiagnostic: ["const message = 'Диагностика'; console.error(message);", 0, 1, 0],
    aliasedDiagnostic: ["const warn = console.warn; const message = 'Диагностика'; const detail = message; warn(detail);", 0, 1, 0],
    nestedDiagnostic: ["const message = 'Диагностика'; console.error('context', { details: [message] });", 0, 1, 0],
    equality: ["if (value === 'Служебный код') refresh();", 0, 1, 0],
    mixed: ["const label = 'Диагностика'; console.error(label); res.json({ detail: { label } });", 1, 1, 1],
    branch: ["const label = 'Метка'; if (ok) console.error(label); else node.textContent = label;", 1, 1, 1],
    knownAlias: ["const label = 'Ошибка сервера'; res.json({ error: label });", 1, 1, 1],
    innerHtml: ["const label = 'Метка'; node.innerHTML = label;", 1, 1, 1],
    arbitraryCall: ["const label = 'Метка'; handler(label);", 1, 1, 1],
    shadowedLogger: ["function run(console) { console.error('Метка'); }", 1, 1, 1],
    replacedLogger: ["console.error = send; console.error('Метка');", 1, 1, 1],
    dynamicProperty: ["const labels = { message: 'Метка' }; res.json(labels[name]);", 1, 1, 1],
    unknownExport: ["module.exports = 'Метка';", 1, 1, 1],
    localReturn: ["function label() { return 'Ошибка сервера'; } res.send(label());", 1, 1, 1],
    localParameter: ["function send(value) { res.json({ error: value }); } send('Ошибка сервера');", 1, 1, 1],
    localDiagnosticParameter: ["function emit(value) { console.error(value); } emit('Диагностика');", 0, 1, 0],
    recursiveCall: ["function forward(value) { forward(value); } forward('Диагностика');", 1, 1, 1],
    fakeTranslator: ["function translate(text) { return text; } res.send(translate('Метка'));", 1, 1, 1],
    importedLoggerMutation: ["const write = require('../services/logError'); write('Метка');", 1, 1, 1],
    malformedJs: ["const malformed = ;", 1, 0, 0],
    malformedEjs: ["<% if ( %>", 1, 0, 0],
    idCollision: ["console.log('Диагностика'); console.log('Другие данные');", 1, 2, 0]
};
const catalogMutations = {
    // A whitespace-only translation can pass the runtime truthiness check.
    missing: source => source.replace(/^    back:\[(['"])(.*?)\1,(['"])(.*?)\3,/m,
        (_, enQuote, en) => '    back:' + JSON.stringify([en, ' ']).slice(0, -1) + ','),
    placeholder: source => source.replace('Search: “{query}”', 'Search: “{wrong}”'),
    structure: source => source.replace(/^    back:.*$/m, "    back:['Back'],")
};
const graphFixtures = {
    commonJsRender: {
        'models/fixture.js': "module.exports = function label() { return 'Ошибка сервера'; };",
        'controllers/fixture.js': "const label = require('../models/fixture'); res.render('fixture', { message: label() });",
        'views/fixture.ejs': '<h1><%= message %></h1>'
    },
    esmJson: {
        'models/fixture.js': "export function label() { return 'Ошибка сервера'; }",
        'controllers/fixture.js': "import { label as message } from '../models/fixture.js'; res.json({ message: message() });"
    },
    commonJsParameter: {
        'models/fixture.js': 'function output(message) { res.send(message); } module.exports = { output };',
        'controllers/fixture.js': "const { output: show } = require('../models/fixture'); show('Ошибка сервера');"
    },
    unknownTemplate: {
        'controllers/fixture.js': "res.render(view, { message: 'Ошибка сервера' });"
    },
    includedTemplate: {
        'controllers/fixture.js': "res.render('fixture', { message: 'Ошибка сервера' });",
        'views/fixture.ejs': "<%- include('./snippet') %>",
        'views/snippet.ejs': '<p><%= message %></p>'
    },
    templateChanged: {
        'controllers/fixture.js': "res.render('fixture', { message: 'Ошибка сервера' });",
        'views/fixture.ejs': "<%- include('./snippet') %>",
        'views/snippet.ejs': '<p><%= someHelper(message) %></p>'
    },
    rawSearchTermMutation: {
        'controllers/fixture.js': "res.render('fixture', { message: 'автомобиль' });",
        'views/fixture.ejs': '<h1><%= message %></h1>'
    },
    searchConsumerAdded: {
        'models/fixture.js': "function term() { return 'ноутбук'; } module.exports = { term };",
        'controllers/one.js': "const { term } = require('../models/fixture'); console.error(term());",
        'controllers/two.js': "const { term } = require('../models/fixture'); res.json({ label:term() });"
    },
    attributeIncludeBypass: {
        'controllers/fixture.js': "res.render('fixture', { hint: 'Товар не использовался.' });",
        'views/fixture.ejs': "<%- include('./hint') %>",
        'views/hint.ejs': '<dt><%= hint %></dt>'
    },
    multipleConsumers: {
        'models/fixture.js': "module.exports = function label() { return 'Служебная диагностика'; };",
        'controllers/one.js': "const get = require('../models/fixture'); console.error(get());",
        'controllers/two.js': "const get = require('../models/fixture'); res.send(get());"
    }
};
const dynamicFixtures = {
    finiteDiagnostic: ["const method = flag ? 'error' : 'warn'; console[method]('Диагностика');",0,'technical'],
    finiteJson: ["const method = flag ? 'json' : 'send'; res[method]('Ошибка сервера');",1,'user'],
    foldedDom: ["const prop = 'text' + 'Content'; element[prop] = 'Ошибка сервера';",1,'user'],
    unknownDispatch: ["const method = pick(); console[method]('Пробная диагностика');",1,'unknown'],
    mutableDispatch: ["let method = 'error'; method = override; console[method]('Пробная диагностика');",1,'unknown'],
    boundLocale: ["const locale = require('../middleware/locale'); function page(req,res) { locale.bind(req,res); res.json({ message:res.locals.uiText('Ошибка сервера') }); }",0,'localized'],
    unboundLocale: ["res.json({ message:res.locals.uiText('Ошибка сервера') });",1,'unknown'],
    changedBinder: ["const locale = require('../middleware/locale'); function page(req,res) { locale.bind(req,res); res.json({ message:res.locals.uiText('Ошибка сервера') }); }",1,'unknown'],
    mixedTranslation: ["const locale = require('../middleware/locale'); function page(req,res) { locale.bind(req,res); res.json({ raw:'Ошибка сервера', message:res.locals.uiText('Ошибка сервера') }); }",1,'user'],
    fakeLocaleBinder: ["const locale = { bind() {} }; function page(req,res) { locale.bind(req,res); res.send(res.locals.uiText('Ошибка сервера')); }",1,'unknown'],
    changedDictionaryKey: ["const locale = require('../middleware/locale'); function page(req,res) { locale.bind(req,res); res.send(res.locals.uiText('Пробная неизвестная подпись')); }",1,'unknown'],
    staleLocale: ["const locale = require('../middleware/locale'); function page(req,res) { locale.bind(req,res); res.locals.uiText = value => value; res.send(res.locals.uiText('Ошибка сервера')); }",1,'unknown'],
    fixedLocale: ["const { translate: t } = require('../services/i18n'); const language = 'de'; const key = 'serverErrorShort'; res.json({ error:t(language,key) });",1,'user'],
    diagnosticTable: ["const table = { entry:'Пробная диагностика' }; if (Object.hasOwn(table, key)) console.error(table[key]);",0,'technical'],
    leakedTable: ["const table = { entry:'Пробная диагностика' }; if (Object.hasOwn(table, key)) console.error(table[key]); res.json({ message:table[key] });",1,'user'],
    writtenTable: ["const table = { entry:'Пробная диагностика' }; table[key] = override; console.error(table[key]);",1,'unknown'],
    escapedTable: ["const table = { entry:'Пробная диагностика' }; forward(table); console.error(table[key]);",1,'unknown'],
    tableWithImperativeGetter: ["const table = { entry:'Пробная диагностика', get other(){ return this; } }; console.error(table[key]);",1,'unknown'],
    tableWithCustomPrototype: ["const table = { entry:'Пробная диагностика', __proto__: unknownPrototype }; console.error(table[key]);",1,'unknown'],
    discardedCaughtError: ["try { throw new Error('Локальная диагностика'); } catch (error) { node.textContent = fallback; }",0,'technical'],
    forwardedCaughtError: ["try { throw new Error('Локальная диагностика'); } catch (error) { node.textContent = error.message; }",1,'unknown'],
    asyncErrorEscape: ["try { async function load() { throw new Error('Локальная диагностика'); } load(); } catch {}",1,'unknown'],
    shadowedError: ["function render(Error) { try { throw new Error('Локальная диагностика'); } catch {} }",1,'unknown'],
    searchTermInDirectEjs: ["res.render('fixture', { message: 'автомобиль' });",1,'unknown'],
    dictionaryHintInDom: ["const hint = 'Товар не использовался.'; element.innerHTML = hint;",1,'user'],
    replacedGlobalError: ["globalThis.Error = handler; try { throw new Error('Локальная диагностика'); } catch {}",1,'unknown'],
    setMembership: ["const values = new Set(['автомобиль']); if (values.has(input)) work();",0,'technical'],
    setToJson: ["const values = new Set(['автомобиль']); res.json(Array.from(values));",1,'user'],
    setToEjs: ["const values = new Set(['автомобиль']); res.render(view, {label:[...values]});",1,'unknown'],
    setToDom: ["const values = new Set(['автомобиль']); for (const value of values) node.textContent = value;",1,'user'],
    setIteratorConsole: ["const values = new Set(['автомобиль']); for (const value of values) console.error(value);",0,'technical'],
    setAddJson: ["const values = new Set(); values.add('автомобиль'); res.json(Array.from(values));",1,'user'],
    setAddEscape: ["const values = new Set(); values.add('автомобиль'); callback(values);",1,'unknown'],
    setAliasJson: ["const values = new Set(['автомобиль']); const alias = values; res.json([...alias]);",1,'user'],
    setShadowed: ["function use(Set){ const values=new Set(['автомобиль']); console.error(Array.from(values)); }",1,'unknown'],
    setMethodMutation: ["const values = new Set(['автомобиль']); values.has = arbitrary; values.has(input);",1,'unknown'],
    setAddReplaced: ["const values = new Set(); values.add = arbitrary; values.add('автомобиль'); values.has(input);",1,'unknown'],
    setAliasMutation: ["const values = new Set(['автомобиль']); const alias=values; alias.add=arbitrary; values.has(input);",1,'unknown'],
    setIteratorMutation: ["const values = new Set(['автомобиль']); values[Symbol.iterator]=arbitrary; for(const term of values) console.error(term);",1,'unknown'],
    setUnsafeBranch: ["const values = new Set(['автомобиль']); if (ok) values.has(input); else res.json(Array.from(values));",1,'user'],
    setAsyncMutation: ["const values = new Set(['автомобиль']); async function modify(){ values.add(input); } values.has(input);",1,'unknown'],
    setCallback: ["const values = new Set(['автомобиль']); values.forEach(callback); values.has(input);",1,'unknown'],
    nestedFieldDom: ["const vm = { items:[{ display:{ hint:'Товар не использовался.' } }] }; node.textContent=vm.items[0].display.hint;",1,'user'],
    nestedFieldJson: ["const vm = { display:{ hint:'Товар не использовался.' } }; const alias=vm; res.json({ label:alias.display.hint });",1,'user'],
    nestedFieldDynamic: ["const vm = { display:{ hint:'Товар не использовался.' } }; res.json(vm.display[field]);",1,'unknown'],
    nestedFieldWrite: ["const vm = { display:{ hint:'Товар не использовался.' } }; vm.display.hint=override; console.error(vm.display.hint);",1,'unknown']
};
function runFixture(name) {
    const flow = flows[name];
    const fixture = fixtures[name] ?? contexts[name] ?? (dynamicFixtures[name] && {
        file:'controllers/fixture.js',content:dynamicFixtures[name][0]
    }) ?? (flow && {
        file: name === 'malformedEjs' ? 'views/fixture.ejs' : 'controllers/fixture.js', content: flow[0]
    });
    const virtualFiles = new Map(Object.entries(graphFixtures[name] ?? (fixture ? { [fixture.file]:fixture.content } : {}))
        .map(([file,content])=>[path.join(root,file),content]));
    const dictionaryFile = path.join(root, 'services/i18n.js');
    const input = catalogMutations[name]?.(catalog) ?? catalog;
    if (catalogMutations[name]) assert.notEqual(input, catalog, name);
    const module = { exports: {} };
    new Function('module', input)(module);
    const virtualFs = {
        readFileSync(file, encoding) {
            if (file === dictionaryFile) return input;
            if (virtualFiles.has(file)) return virtualFiles.get(file);
            if (name === 'importedLoggerMutation' && file === path.join(root, 'services/logError.js')) {
                return 'module.exports = function logError(label) { res.send(label); };';
            }
            if (name==='changedBinder' && file===path.join(root,'middleware/locale.js')) {
                return fs.readFileSync(file,encoding).replace('uiText:value => i18n.localText(language,value)','uiText:value => value');
            }
            return fs.readFileSync(file, encoding);
        },
        readdirSync(dir) {
            return [...virtualFiles.keys()].filter(file=>dir===path.dirname(file)).map(file=>path.basename(file));
        }
    };
    const auditProcess = { argv: ['node', 'i18n-audit.js', '--strict', '--json'] };
    new Function('__dirname', 'process', 'console', 'require', audit)(__dirname, auditProcess, console, name => {
        if (name === 'node:fs') return virtualFs;
        if (name === '../services/i18n') return module.exports;
        if (name === 'node:crypto' && process.argv[2] === 'idCollision') {
            const hash = { update: () => hash, digest: () => '0'.repeat(64) };
            return { createHash: () => hash };
        }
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
    const contextResults = {
        diagnostic: [0, 1, 0], technicalBecameResponse: [1, 1, 1], adjacentResponse: [1, 2, 1],
        sameLineJson: [1, 2, 1], knownJson: [1, 1, 1], knownTemplate: [1, 1, 1],
        translatedTemplate: [0, 0, 0], unknownKey: [1, 0, 0], rawAttribute: [1, 1, 1]
    };
    for (const [name, expected] of Object.entries(contextResults)) {
        const run = launch(name);
        const report = JSON.parse(run.stdout);
        assert.deepEqual([run.status, report.unresolved.length, report.unresolved.filter(item => item.assessment !== 'excluded').length], expected, name);
        if (name === 'unknownKey') assert.equal(report.unknown[0].key, 'undefinedFixtureKey');
    }
    for (const [name, [, ...expected]] of Object.entries(flows)) {
        const run = launch(name);
        const report = JSON.parse(run.stdout);
        assert.deepEqual([run.status, report.unresolved.length, report.unresolved.filter(item => item.assessment !== 'excluded').length], expected, name);
        assert.equal(report.analysis.errors.length, name.startsWith('malformed') || name === 'idCollision' ? 1 : 0, name);
    }
    for (const name of Object.keys(graphFixtures)) {
        const run = launch(name);
        const report = JSON.parse(run.stdout);
        assert.equal(run.status,1,name);
        assert.equal(report.analysis.errors.length,0,name);
        const [entry] = report.unresolved;
        assert.equal(entry.evidence.classification,['unknownTemplate','templateChanged'].includes(name)?'unknown':'user',name);
        if(name==='commonJsRender') assert.ok(entry.evidence.dependencies['views/fixture.ejs']);
        if(name==='multipleConsumers') assert.ok(entry.evidence.paths.some(path=>path.kind==='technical'));
        if(name==='searchConsumerAdded') assert.ok(entry.evidence.paths.some(path=>path.kind==='technical'));
        if(name==='attributeIncludeBypass') assert.ok(entry.evidence.dependencies['views/hint.ejs']);
        if(name==='includedTemplate'||name==='templateChanged') assert.ok(entry.evidence.dependencies['views/snippet.ejs']);
    }
    for (const [name,[,exit,classification]] of Object.entries(dynamicFixtures)) {
        const run=launch(name);
        const report=JSON.parse(run.stdout);
        assert.equal(run.status,exit,name);
        assert.equal(report.analysis.errors.length,0,name);
        assert.equal(report.unresolved[0].evidence.classification,classification,name);
        if (name==='boundLocale') {
            assert.equal(report.unresolved[0].evidence.paths[0].key,'serverErrorShort');
            assert.equal(report.unresolved[0].evidence.paths[0].locale,'request_bound_locals');
            assert.ok(report.unresolved[0].evidence.dependencies['middleware/locale.js']);
        }
        if (name==='mixedTranslation') {
            assert.equal(report.unresolved.length,2);
            assert.notEqual(report.unresolved[1].assessment,'excluded');
            assert.equal(report.unresolved[1].evidence.classification,'unknown');
        }
    }
    console.log('i18n audit: clean fixture, 73 existing and 20 collection/structure regressions passed');
}

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { keys, dictionary, translate } = require('../services/i18n');
const { prepared } = require('../services/i18nSeed');
const { analyzer, VERSION: flowVersion } = require('./i18n-source-flow');
const ejs = require('ejs');

const root = path.join(__dirname,'..');
const read = file => fs.readFileSync(path.join(root,file),'utf8');
const analysisErrors = [];
const normalize = value => value.trim().replace(/\s+/gu,' ');
const placeholders = value => [...new Set(Array.from(value.matchAll(/\{([a-zA-Z0-9_]+)\}/g),match => match[1]))].sort();
const source = read('services/i18n.js');
const rawMessages = vm.runInNewContext(source + '\nmessages;', { module: { exports: {} } });
const declared = [...source.matchAll(/^    ([a-zA-Z][a-zA-Z0-9]+):\s*\[/gm)].map(match => match[1]);
assert.equal(new Set(declared).size,declared.length,'Duplicate dictionary keys');
const russian = dictionary('ru');
for (const language of keys) {
    const metadata = { content: JSON.stringify({
        [translate('ru','inCompare')]:translate(language,'inCompare'),
        [translate('ru','compareSelection')]:translate(language,'compareSelection')
    }) };
    const window = {};
    vm.runInNewContext(read('public/js/ui-text.js'),{
        document:{ querySelector:() => metadata },window
    });
    assert.equal(window.EuroMarketText(translate('ru','inCompare')),translate(language,'inCompare'));
    assert.equal(window.EuroMarketText(translate('ru','compareSelection'),{ count:2 }),
        translate(language,'compareSelection',{ count:2 }));
    assert.equal(window.EuroMarketText('toString'),'toString');
    assert.equal(window.EuroMarketText('<b>listing data</b>'),'<b>listing data</b>');
}
const placeholderFindings = [];
assert.deepEqual(Object.keys(russian).sort(),declared.sort(),'Dictionary declaration does not match audit format');
assert.deepEqual(keys.slice().sort(),['de','en','es','fr','it','pl','ru','uk']);
for (const [key, translations] of Object.entries(rawMessages)) {
    assert.ok(Array.isArray(translations) && translations.length === keys.length,key + ' must have eight translations');
    for (const [index, language] of keys.entries()) {
        assert.ok(typeof translations[index] === 'string' && translations[index].trim(),language + ':' + key + ' is empty or missing');
    }
}
for (const locale of keys) {
    const current = dictionary(locale);
    assert.deepEqual(Object.keys(current),Object.keys(russian));
    for (const [key,text] of Object.entries(current)) {
        assert.ok(text.trim(),locale + ':' + key + ' is empty');
        assert.deepEqual(placeholders(text),placeholders(russian[key]),locale + ':' + key + ' placeholder mismatch');
        assert.equal(translate('unsupported',key),russian[key],key + ' fallback mismatch');
        if (locale !== 'ru' && (/[А-Яа-яЁё]/u.test(russian[key]) && text === russian[key] && locale !== 'uk' ||
            /^(?:TODO|TBD|TRANSLATE(?:_ME)?|\[untranslated\])$/i.test(text.trim()))) {
            placeholderFindings.push({locale,key});
        }
    }
}

const translations = new Map(Object.entries(russian).map(([key,value]) => [normalize(value),key]));
const invalidBoundaryKeys = new Set(placeholderFindings.map(finding=>finding.key));
const flow = analyzer(read,Object.fromEntries(Object.entries(russian).filter(([key])=>!invalidBoundaryKeys.has(key))));
const duplicates = Object.entries(russian).filter(([,value],index,entries) => entries.findIndex(([,other]) => value === other) !== index);
assert.equal(duplicates.length,0,'Duplicate Russian labels make literal lookup ambiguous');
const roots = ['views','public/js','controllers','routes','models','middleware','services','config'];
const usage = new Set();
const unresolved = [];
const unknown = [];
let files = 0;
const fingerprint = item => [item.file,item.kind,normalize(item.text)].join('\0');
const occurrenceCounts = new Map();
const recordedIds = new Set();
function occurrenceId(item, counts) {
    const signature = fingerprint(item);
    const sequence = (counts.get(signature) || 0) + 1;
    counts.set(signature,sequence);
    return createHash('sha256').update(signature + '\0' + sequence).digest('hex').slice(0,24);
}
function classify(item,context,evidence) {
    const { file,kind,text } = item;
    if (/^(?:tests\/|.*(?:\.test|\.preview)\.)/.test(file)) return ['testData','excluded'];
    if (kind === 'markup' && /^[\s,…:;()–—-]*$/u.test(text.replace(/[А-Яа-яЁё]/gu,'')) && text.length < 2) {
        return ['falsePositive','excluded'];
    }
    if (evidence?.classification === 'user') return [file.startsWith('public/js/') ? 'client' : 'server','confirmed'];
    if (evidence?.classification === 'technical') return ['technical','excluded'];
    if (evidence?.classification === 'localized') return ['localized','excluded'];
    if (/\$\{|\{[a-zA-Z0-9_]+\}/.test(text)) return ['dynamic','review'];
    if (kind === 'markup' || kind === 'attribute') return ['interface','confirmed'];
    if (file.startsWith('public/js/')) {
        return ['client',/\b(?:textContent|innerText|placeholder|confirm|alert|new Option|\.show)\b/.test(context) ? 'confirmed' : 'review'];
    }
    if (/\b(?:flash\(|\.send\(|\.json\(|editorError\()/.test(context)) return ['server','confirmed'];
    if (file.endsWith('.ejs')) return ['dynamic','review'];
    return ['server','review'];
}
function record(file, index, content, value, kind, evidence) {
    const text = normalize(value);
    if (kind!=='fixed_locale_call' && !/[А-Яа-яЁё]/u.test(text)) return;
    const line = content.slice(0,index).split('\n').length;
    const lines = content.split('\n');
    const [category,assessment] = classify({file,kind,text},lines.slice(Math.max(0,line-2),line+1).join(' '),evidence);
    const item = { file,line,kind,text,category,assessment };
    const key = translations.get(text);
    const id = occurrenceId(item,occurrenceCounts);
    if (recordedIds.has(id)) analysisErrors.push({ file,line,message:'Duplicate occurrence ID: ' + id });
    recordedIds.add(id);
    const reason = assessment === 'confirmed' ?
        'Cyrillic source detected in a probable user-visible output.' :
        assessment === 'review' ? 'The execution context needs manual verification.' :
        'Matched the audit rule for ' + category + '.';
    unresolved.push({ ...item,id,reason,...(key && { existingKey:key }),...(evidence && { evidence }) });
}
const sources = [];
for (const folder of roots) {
    for (const relative of fs.readdirSync(path.join(root,folder),{recursive:true}).filter(file => /\.(js|ejs)$/.test(file))) {
        const file = path.posix.join(folder,relative.replaceAll('\\','/'));
        if (file === 'services/i18n.js') continue;
        files++;
        const content = read(file);
        let program;
        try {
            if (file.endsWith('.ejs')) ejs.compile(content,{ filename:file });
            else program = flow.load(file,content);
        } catch (error) {
            analysisErrors.push({ file,message:error.message });
        }
        sources.push({file,content,program});
    }
}
try { flow.connect(); }
catch (error) { analysisErrors.push({ phase:'module_graph',message:error.message }); }
for (const {file,content,program} of sources) {
        if (program) {
            try {
                for (const finding of flow.fixedLocaleOutputs(file,program)) {
                    record(file,finding.offset,content,finding.text,'fixed_locale_call',finding.evidence);
                }
            } catch (error) {
                analysisErrors.push({file,phase:'fixed_locale',message:error.message});
            }
        }
        for (const match of content.matchAll(/\b(?:tr|navText)\??\s*\(?\.?\(\s*['"]([\w.]+)['"]/g)) {
            usage.add(match[1]);
            if (!Object.hasOwn(russian,match[1])) unknown.push({file,key:match[1]});
        }
        if (file.endsWith('.ejs')) {
            const markup = content.replace(/<%[\s\S]*?%>/g, match => match.replace(/[^\n]/g,' '));
            for (const match of markup.matchAll(/>([^<>]+)</g)) record(file,match.index,content,match[1],'markup');
            for (const match of markup.matchAll(/(?:title|placeholder|aria-label|alt)="([^"]+)"/g)) record(file,match.index,content,match[1],'attribute');
        }
        const code = file.endsWith('.ejs') ? [...content.matchAll(/<%[\s\S]*?%>/g)] : [{0:content,index:0}];
        for (const segment of code) {
            const cleaned = segment[0].replace(/^[ \t]*\/\/[^\n]*/gm, match => ' '.repeat(match.length));
            for (const match of cleaned.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
                const preceding = cleaned.slice(0, match.index);
                const following = cleaned.slice(match.index + match[0].length);
                let evidence;
                if (program && /[А-Яа-яЁё]/u.test(match[2])) {
                    try {
                        evidence = flow.analyze(file,segment.index + match.index,program);
                    } catch (error) {
                        analysisErrors.push({ file,offset:segment.index + match.index,message:error.message });
                    }
                }
                const known = translations.get(normalize(match[2]));
                if (known) {
                    const linePrefix = cleaned.slice(cleaned.lastIndexOf('\n', match.index - 1) + 1, match.index);
                    const directOutput = /(?:\b(?:textContent|innerText|placeholder)\s*=|\b(?:confirm|alert|Option)\s*\(|\.send\s*\()\s*$/u;
                    const directTemplateOutput = /^<%[=-]\s*$/.test(preceding) && /^\s*%>$/.test(following);
                    const directJsonField = /\.json\(\s*\{[^;\n]*\b(?:error|message)\s*:\s*$/.test(linePrefix);
                    const unresolvedConsumer = evidence?.paths.some(route => route.boundary || route.kind==='localized' ||
                        ['unresolved_template_consumer','unresolved_dynamic_field','unresolved_sibling_field','unresolved_array_spread'].includes(route.reason) ||
                        route.via?.some(step => step.node === 'ArrayExpression'));
                    if (directOutput.test(linePrefix) || directTemplateOutput || directJsonField ||
                        evidence?.classification === 'user' || unresolvedConsumer) {
                        record(file,segment.index + match.index,content,match[2],'literal',evidence);
                    } else {
                        usage.add(known);
                    }
                } else {
                    record(file,segment.index + match.index,content,match[2],'literal',evidence);
                }
            }
        }
}
const unused = Object.keys(russian).filter(key => !usage.has(key));
const baselineOption = process.argv.find(arg => arg.startsWith('--baseline='));
const previous = baselineOption ? JSON.parse(fs.readFileSync(baselineOption.slice(11),'utf8')) : null;
const baselineSource = previous?.baseline?.items?.length ? previous.baseline.items : previous?.unresolved || [];
const currentItems = new Map(unresolved.map(item => [item.id,item]));
const baselineCounts = new Map();
const baseline = baselineSource.map(item => {
    const generatedId = occurrenceId(item,baselineCounts);
    const id = item.id || generatedId;
    const current = currentItems.get(id);
    if (current) return { ...item,id,currentLine:current.line,category:current.category,assessment:current.assessment,remaining:true };
    const known = translations.has(normalize(item.text));
    const [category,assessment] = item.category ? [item.category,item.assessment] : classify(item,'');
    return { ...item,id,category,assessment,remaining:false,dictionaryMatch:known,
        resolution:'Not redetected; this alone does not prove that the output is translated.' };
});
const confirmed = new Set(unresolved.filter(item => item.assessment === 'confirmed').map(item => item.text));
const totals = {};
for (const item of unresolved) totals[item.category] = (totals[item.category] || 0) + 1;
const coverage = Object.fromEntries(keys.map(locale => {
    const translated = Object.keys(russian).length - placeholderFindings.filter(item => item.locale === locale).length;
    return [locale,{ dictionaryTranslated:translated,confirmedUntranslated:locale === 'ru' ? 0 : confirmed.size,
        measuredPercent: Math.round(1000 * translated / (Object.keys(russian).length + (locale === 'ru' ? 0 : confirmed.size))) / 10 }];
}));
const seed = prepared();
const dataCoverage = Object.fromEntries(keys.map(locale => [locale,{
    catalogNames:{ total:seed.required.categories.size, shipped:locale === 'ru' ? seed.required.categories.size : seed.seeded.size,
        shippedPercent:locale === 'ru' ? 100 : Math.round(1000 * seed.seeded.size / seed.required.categories.size) / 10,
        prepared:seed.required.categories.size,preparedPercent:100 },
    attributeLabelsValuesHintsUnits:{ total:seed.attribute.length, prepared:seed.attribute.length,preparedPercent:100,
        originalLocale:locale === 'ru' }
}]));
const report = { files, keys:Object.keys(russian).length, locales:keys.length, unknown, unused,placeholderFindings,
    analysis:{ version:flowVersion,errors:analysisErrors,raw:unresolved.length,
        active:unresolved.filter(item => item.assessment !== 'excluded').length },
    methodology:'Interface percentages cover dictionary keys and distinct high-confidence strings only. Strings tagged review need human classification. Catalog coverage is for the standard seed; custom production data was not queried.',
    coverage, dataCoverage, confirmedDistinct:confirmed.size,
    measuredSourceStrings:Object.keys(russian).length + confirmed.size,
    requiresReview:unresolved.filter(item => item.assessment === 'review').length,
    falsePositives:totals.falsePositive || 0, categories:totals, unresolved,
    baseline:{ count:baseline.length,notReproduced:baseline.filter(item => !item.remaining).length,items:baseline } };
if (process.argv.includes('--json')) console.log(JSON.stringify(report,null,2));
else {
    console.log(`Files: ${files}. Keys: ${report.keys} × ${report.locales}. Unknown references: ${unknown.length}. Candidates for review: ${unresolved.length}.`);
    console.log('Possibly unused: ' + (unused.join(', ') || 'none'));
}
if (unknown.length || placeholderFindings.length ||
    (process.argv.includes('--strict') && (analysisErrors.length || unresolved.some(item => item.assessment !== 'excluded')))) process.exitCode = 1;

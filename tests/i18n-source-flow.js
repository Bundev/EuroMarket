const path = require('node:path').posix;
const { createHash } = require('node:crypto');
const { parse, parseExpressionAt } = require('acorn');

const VERSION = 6;
const MAX_STEPS = 200;
const MAX_FILE_LENGTH = 500_000;
const hash = text => createHash('sha256').update(text).digest('hex');
const options = { ecmaVersion: 'latest', sourceType: 'commonjs' };

function index(source) {
    if (source.length > MAX_FILE_LENGTH) throw new Error('Source analysis file limit exceeded');
    let tree;
    try { tree = parse(source, options); }
    catch { tree = parse(source, { ...options, sourceType:'module' }); }
    const nodes = [];
    const parents = new Map();
    const byStart = new Map();
    const identifiers = new Map();
    function visit(node, parent) {
        nodes.push(node);
        parents.set(node, parent);
        if (node.type === 'Literal' || node.type === 'TemplateLiteral') byStart.set(node.start, node);
        const propertyName = parent && !parent.computed && (
            parent.type === 'MemberExpression' && parent.property === node ||
            parent.type === 'Property' && parent.key === node && parent.value !== node
        );
        if (node.type === 'Identifier' && !propertyName) {
            if (!identifiers.has(node.name)) identifiers.set(node.name, []);
            identifiers.get(node.name).push(node);
        }
        for (const child of Object.values(node)) {
            if (Array.isArray(child)) {
                for (const element of child) if (element?.type) visit(element, node);
            } else if (child?.type) visit(child, node);
        }
    }
    visit(tree, null);
    return { nodes, parents, byStart, identifiers };
}

function finiteStrings(node,model,depth = 0) {
    if (!node || depth >= 8) return [];
    if (node.type === 'Literal' && ['string','number'].includes(typeof node.value)) return [String(node.value)];
    if (node.type === 'TemplateLiteral' && !node.expressions.length) return [node.quasis[0].value.cooked];
    if (node.type === 'Identifier' && model) {
        const refs = model.identifiers.get(node.name) ?? [];
        const declarations = refs.filter(ref => {
            const parent = model.parents.get(ref);
            return parent?.type === 'VariableDeclarator' && parent.id === ref;
        });
        if (declarations.length !== 1) return [];
        const declaration = model.parents.get(declarations[0]);
        const statement = model.parents.get(declaration),scope = model.parents.get(statement);
        if (statement.kind !== 'const' || !['BlockStatement','Program'].includes(scope?.type) ||
            refs.some(ref => ref !== declaration.id && (!within(ref,scope,model) || !isRead(ref,model)))) return [];
        return finiteStrings(declaration.init,model,depth+1);
    }
    if (node.type !== 'ConditionalExpression' && !(node.type === 'BinaryExpression' && node.operator === '+')) return [];
    const branch = node.type === 'ConditionalExpression';
    const left = finiteStrings(branch ? node.consequent : node.left,model,depth+1);
    const right = finiteStrings(branch ? node.alternate : node.right,model,depth+1);
    if (!left.length || !right.length || left.length * right.length > 16) return [];
    if (!branch && node.left.type !== 'TemplateLiteral' && node.right.type !== 'TemplateLiteral' &&
        typeof node.left.value !== 'string' && typeof node.right.value !== 'string') return [];
    return [...new Set(branch ? [...left,...right] : left.flatMap(a => right.map(b => a+b)))];
}

function isRead(node,model) {
    const parent = model.parents.get(node);
    return !(parent?.type === 'AssignmentExpression' && parent.left === node ||
        parent?.type === 'UpdateExpression' || parent?.type === 'ForOfStatement' && parent.left === node ||
        parent?.type === 'ForInStatement' && parent.left === node ||
        ['VariableDeclarator','FunctionDeclaration','FunctionExpression','ArrowFunctionExpression','ObjectPattern','ArrayPattern',
            'RestElement','AssignmentPattern','CatchClause','ImportSpecifier'].includes(parent?.type) && parent.init !== node);
}

function properties(node,model) {
    return !node?.computed ? [node?.property?.name].filter(Boolean) : finiteStrings(node.property,model);
}

function staticProperty(node,model) {
    const found = properties(node,model);
    return found.length === 1 ? found[0] : null;
}

function trustedSet(model) {
    return model.identifiers.get('Set')?.every(ref => {
        const parent=model.parents.get(ref);
        return parent?.type==='NewExpression' && parent.callee===ref;
    }) && !['globalThis','global','window','eval'].some(name=>model.identifiers.has(name));
}

function trustedArrayMethod(method,model) {
    return method?.object?.name==='Array' && staticProperty(method,model)==='from' &&
        model.identifiers.get('Array')?.every(ref=>{
            const member=model.parents.get(ref),call=model.parents.get(member);
            return member?.type==='MemberExpression' && member.object===ref && call?.type==='CallExpression' && call.callee===member;
        }) && !['globalThis','global','window','eval'].some(name=>model.identifiers.has(name));
}

function setBinding(receiver,model) {
    if (receiver?.type!=='Identifier') return null;
    const refs=model.identifiers.get(receiver.name) ?? [];
    const declarations=refs.filter(ref=>{
        const owner=model.parents.get(ref);
        return owner?.type==='VariableDeclarator' && owner.id===ref;
    });
    if(declarations.length!==1)return null;
    const declaration=model.parents.get(declarations[0]),statement=model.parents.get(declaration);
    const init=declaration.init;
    return statement?.kind==='const' && init?.type==='NewExpression' && init.callee.name==='Set' &&
        init.arguments.length<=1 && (!init.arguments.length ||
            init.arguments[0].type==='ArrayExpression' && !init.arguments[0].elements.some(item=>item?.type==='SpreadElement')) &&
        trustedSet(model) &&
        refs.every(ref=>ref===declaration.id||within(ref,model.parents.get(statement),model)&&isRead(ref,model))
        ? { refs:refs.filter(ref=>ref!==declaration.id),init } : null;
}

function plainObject(node) {
    return node?.type==='ObjectExpression' && node.properties.every(p=>p.type==='Property' &&
        p.kind==='init' && !p.method && !p.computed && (p.key.name??p.key.value)!=='__proto__');
}

function within(node, scope, model) {
    for (let current = node; current; current = model.parents.get(current)) {
        if (current === scope) return true;
    }
    return false;
}

function constInitializer(identifier, model) {
    const references = model.identifiers.get(identifier.name) ?? [];
    const declarations = references.filter(node => {
        const parent = model.parents.get(node);
        return parent?.type === 'VariableDeclarator' && parent.id === node;
    });
    if (declarations.length !== 1) return null;
    const declaration = model.parents.get(declarations[0]);
    const statement = model.parents.get(declaration);
    const scope = model.parents.get(statement);
    if (statement?.kind !== 'const' || !['Program','BlockStatement'].includes(scope?.type) ||
        !references.every(node => {
            const parent = model.parents.get(node);
            return node === declaration.id || (within(node, scope, model) &&
                parent?.type === 'CallExpression' && parent.callee === node);
        })) return null;
    return declaration.init;
}

function consoleSink(node, model) {
    if (node?.type === 'Identifier') node = constInitializer(node, model);
    if (node?.type !== 'MemberExpression' || node.object.name !== 'console' ||
        !properties(node,model).length || !properties(node,model).every(name => ['error','warn','log'].includes(name))) return false;
    return model.identifiers.get('console').every(reference => {
        const member = model.parents.get(reference);
        const consumer = model.parents.get(member);
        return member?.type === 'MemberExpression' && member.object === reference && (
            consumer?.type === 'CallExpression' && consumer.callee === member ||
            consumer?.type === 'VariableDeclarator' && consumer.init === member &&
                consumer.id.type === 'Identifier' && constInitializer(consumer.id, model) === member
        );
    });
}

function isStaticRequire(node, model) {
    return node?.type === 'CallExpression' && node.callee.name === 'require' &&
        node.arguments.length === 1 && typeof node.arguments[0].value === 'string' &&
        model.identifiers.get('require').every(reference => {
            const parent = model.parents.get(reference);
            return parent?.type === 'CallExpression' && parent.callee === reference;
        });
}

function exportsMember(node) {
    return node?.type === 'MemberExpression' && node.object.name === 'module' && staticProperty(node) === 'exports';
}

function localFunction(identifier, model) {
    if (identifier?.type !== 'Identifier') return null;
    const references = model.identifiers.get(identifier.name) ?? [];
    const declarations = references.filter(node => {
        const parent = model.parents.get(node);
        return parent?.type === 'FunctionDeclaration' && parent.id === node;
    });
    if (declarations.length !== 1) return null;
    const declaration = declarations[0];
    const fn = model.parents.get(declaration);
    const scope = model.parents.get(fn);
    if (!['Program','BlockStatement'].includes(scope?.type)) return null;
    const calls = references.filter(node => node !== declaration).map(node => {
        const parent = model.parents.get(node);
        return within(node, scope, model) && parent?.type === 'CallExpression' && parent.callee === node ? parent : null;
    });
    return calls.length && calls.every(Boolean) ? { declaration: fn, calls } : null;
}

function containingFunction(node, model) {
    for (let parent = model.parents.get(node); parent; parent = model.parents.get(parent)) {
        if (['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(parent.type)) return parent;
    }
    return null;
}

function discardedError(constructor,argument,model) {
    if (constructor?.type!=='NewExpression' || constructor.callee.name!=='Error' ||
        constructor.arguments.length!==1 || constructor.arguments[0]!==argument) return null;
    if (model.identifiers.has('eval') || !model.identifiers.get('Error').every(reference=>{
        const owner=model.parents.get(reference);
        return owner?.type==='NewExpression' && owner.callee===reference;
    }) || model.nodes.some(node=>
        (node.type==='AssignmentExpression' && properties(node.left,model).includes('Error')) ||
        (node.type==='UpdateExpression' && properties(node.argument,model).includes('Error')) ||
        (node.type==='UnaryExpression' && node.operator==='delete' && properties(node.argument,model).includes('Error'))
    )) return null;
    const statement=model.parents.get(constructor);
    if (statement?.type!=='ThrowStatement') return null;
    const scope=containingFunction(statement,model);
    for(let child=statement,parent=model.parents.get(child);parent&&parent!==scope;child=parent,parent=model.parents.get(parent)) {
        if(parent.type!=='TryStatement'||parent.block!==child||!parent.handler)continue;
        const {param,body}=parent.handler;
        if(!param)return parent.handler;
        if(param.type!=='Identifier')return null;
        return model.identifiers.get(param.name).some(reference=>within(reference,body,model)) ? null : parent.handler;
    }
    return null;
}

function verifyLogger(source) {
    const model = index(source);
    const assignments = model.nodes.filter(node => node.type === 'AssignmentExpression' && exportsMember(node.left));
    const fn = assignments.length === 1 ? assignments[0].right : null;
    if (fn?.type !== 'FunctionExpression' || fn.params[0]?.type !== 'Identifier') return false;
    const parameter = fn.params[0];
    const references = model.identifiers.get(parameter.name).filter(node => node !== parameter);
    return references.length > 0 && references.every(node => {
        const call = model.parents.get(node);
        return call?.type === 'CallExpression' && call.arguments[0] === node && consoleSink(call.callee, model);
    });
}

function isUserSink(parent,node,model) {
    if (parent.type === 'AssignmentExpression' && parent.right === node &&
        properties(parent.left,model).some(name=>['textContent','innerText','innerHTML','placeholder','title'].includes(name))) return true;
    if (parent.type !== 'CallExpression' && parent.type !== 'NewExpression') return false;
    return properties(parent.callee,model).some(name=>['send','json','show','setAttribute'].includes(name)) ||
        ['alert', 'confirm', 'Option'].includes(parent.callee.name);
}

function analyzer(read, russian = {}) {
    const modules = new Map();
    const callers = new Map();
    const targets = new Map();
    let logger;
    let localizationContract;
    const keysBySource = new Map(Object.entries(russian).map(([key,value])=>[value,key]));
    function verifyLocalizationContract(dependencies) {
        if (!localizationContract) {
            // Runtime contracts are signatures of reviewed modules, independent of formatting and message values.
            const expected = {
                'middleware/locale.js':'8f5e82e5a33c621be119adf894841018b1e8bcb6ea17c372e350fbc8bddaf77f',
                'services/i18n.js':'671b02e636599d51402963409e42cd6bd4b9e14ea91dbdb4b1791ceff1f2a7f9'
            };
            const digests = {};
            const verified = Object.entries(expected).every(([file,signature])=>{
                const content=read(file), tree=parse(content,options);
                digests[file]=hash(content);
                const isMessages=node=>file==='services/i18n.js' && node.declarations?.some(d=>d.id.name==='messages');
                const entries=tree.body.filter(isMessages);
                if (file==='services/i18n.js') {
                    const declaration=entries[0]?.declarations;
                    const catalog=declaration?.[0]?.init;
                    if (entries.length!==1 || declaration.length!==1 || catalog?.type!=='ObjectExpression' ||
                        !catalog.properties.every(p=>p.type==='Property' && p.kind==='init' && !p.computed &&
                            p.value?.type==='ArrayExpression' && p.value.elements.every(e=>typeof e?.value==='string'))) return false;
                }
                return hash(JSON.stringify(tree.body.filter(node=>!isMessages(node)),
                    (key,value)=>['start','end','raw'].includes(key)?undefined:value))===signature;
            });
            localizationContract={verified,digests};
        }
        Object.assign(dependencies,localizationContract.digests);
        return localizationContract.verified;
    }
    function localizationPath(call,file,model,source,dependencies) {
        const candidate=call.callee.type==='ChainExpression'?call.callee.expression:call.callee;
        if (candidate.type!=='MemberExpression' || staticProperty(candidate,model)!=='uiText' ||
            staticProperty(candidate.object,model)!=='locals') return null;
        const response = candidate.object.object;
        const key=keysBySource.get(source.value);
        const unknown = reason=>({kind:'unknown',reason,boundary:'request_uiText',key});
        if (call.arguments.length!==1 || call.arguments[0]!==source || !key || /\{\w+\}/u.test(source.value)) {
            return unknown('unverified_translation_key_or_interpolation');
        }
        let output=call;
        const property=model.parents.get(output);
        if (property?.type==='Property' && property.value===output && !property.computed) {
            const object=model.parents.get(property);
            if (object?.type==='ObjectExpression' && object.properties.length===1) output=object;
        }
        const sink=model.parents.get(output);
        const owner=model.parents.get(sink);
        const block=model.parents.get(owner);
        if (response?.type!=='Identifier' || !sink || !isUserSink(sink,output,model) ||
            sink.arguments?.length!==1 || sink.callee?.object?.name!==response.name ||
            owner?.type!=='ExpressionStatement' || block?.type!=='BlockStatement') {
            return unknown('unverified_boundary_consumer');
        }
        const binder = block.body[block.body.indexOf(owner)-1]?.expression;
        const binding = binder?.callee?.object;
        if (binder?.type!=='CallExpression' || staticProperty(binder.callee,model)!=='bind' ||
            binder.arguments.length!==2 || binder.arguments[1].name!==response.name || binder.arguments[0].type!=='Identifier' ||
            binding?.type!=='Identifier') return unknown('unverified_request_locale');
        const declarations=(model.identifiers.get(binding.name)??[]).map(ref=>model.parents.get(ref))
            .filter(node=>node?.type==='VariableDeclarator' && node.id.name===binding.name &&
                model.parents.get(node)?.kind==='const');
        const importNode=declarations.length===1?declarations[0].init:null;
        if (!isStaticRequire(importNode,model) || !importNode.arguments[0].value.startsWith('.')) return unknown('unverified_locale_binder');
        const importTarget=path.normalize(path.join(path.dirname(file),importNode.arguments[0].value.replace(/\.js$/,'')+'.js'));
        if (importTarget!=='middleware/locale.js' ||
            !within(binding,model.parents.get(model.parents.get(declarations[0])),model) ||
            !model.identifiers.get(binding.name).every(ref=>
            ref===binding || ref===declarations[0].id) || !verifyLocalizationContract(dependencies)) {
            return unknown('unverified_locale_binder');
        }
        return {kind:'localized',sink:staticProperty(sink.callee,model),key,locale:'request_bound_locals',offset:sink.start};
    }
    function importedTranslator(callee,file,model) {
        if (callee.type!=='Identifier') return false;
        const refs=model.identifiers.get(callee.name) ?? [];
        return refs.some(reference=>{
            const prop=model.parents.get(reference),pattern=model.parents.get(prop),declaration=model.parents.get(pattern);
            if (prop?.type!=='Property' || prop.value!==reference || prop.key.name!=='translate' || prop.computed ||
                pattern?.type!=='ObjectPattern' || declaration?.type!=='VariableDeclarator' ||
                model.parents.get(declaration)?.kind!=='const' || !isStaticRequire(declaration.init,model)) return false;
            const relative=declaration.init.arguments[0].value;
            if (!relative.startsWith('.') || path.normalize(path.join(path.dirname(file),relative.replace(/\.js$/,'')+'.js'))!=='services/i18n.js') return false;
            const scope=model.parents.get(model.parents.get(declaration));
            return ['Program','BlockStatement'].includes(scope?.type) && refs.every(ref=>
                ref===reference || (within(ref,scope,model) && model.parents.get(ref)?.type==='CallExpression' &&
                    model.parents.get(ref).callee===ref));
        });
    }
    function fixedLocaleOutputs(file,model) {
        const findings=[];
        for (const call of model.nodes) {
            if (call.type!=='CallExpression' || !importedTranslator(call.callee,file,model)) continue;
            const [language,keyExpression]=call.arguments;
            const locales=finiteStrings(language,model);
            const key=finiteStrings(keyExpression,model);
            if (!locales.length || key.length!==1 || !Object.hasOwn(russian,key[0])) continue;
            let output=call;
            const owner=model.parents.get(output);
            if (owner?.type==='Property' && owner.value===output) output=model.parents.get(owner);
            const sink=model.parents.get(output);
            if (!sink || !isUserSink(sink,output,model)) continue;
            const dependencies={[file]:model.digest};
            if (!verifyLocalizationContract(dependencies)) continue;
            findings.push({offset:call.start,text:russian[key[0]],evidence:{version:VERSION,classification:'user',dependencies,
                paths:[{kind:'user',reason:'fixed_locale_at_sink',key:key[0],locales,sink:staticProperty(sink.callee ?? sink.left,model),offset:sink.start}]}});
        }
        return findings;
    }
    function load(file, source) {
        if (!modules.has(file)) {
            const content = source ?? read(file);
            modules.set(file, { ...index(content), digest: hash(content) });
        }
        return modules.get(file);
    }
    function resolve(from, specifier) {
        if (typeof specifier !== 'string' || !specifier.startsWith('.')) return null;
        const base = path.normalize(path.join(path.dirname(from),specifier));
        return [base,base+'.js',base+'/index.js'].find(file => modules.has(file));
    }
    function functionValue(node, model) {
        if (['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(node?.type)) return node;
        if (node?.type !== 'Identifier') return null;
        const declarations = (model.identifiers.get(node.name) ?? []).map(reference => model.parents.get(reference))
            .filter(parent => parent?.type === 'FunctionDeclaration' && parent.id.name === node.name);
        return declarations.length === 1 ? declarations[0] : null;
    }
    function propertyName(node) {
        return !node.computed && (node.key?.name ?? node.key?.value);
    }
    function exportsOf(model) {
        const bindings = new Map();
        const add = (key,value) => {
            const fn = functionValue(value,model);
            if (fn) bindings.set(key,bindings.has(key) ? null : fn);
        };
        for (const node of model.nodes) {
            if (node.type === 'AssignmentExpression' && node.operator === '=' &&
                model.parents.get(model.parents.get(node))?.type === 'Program') {
                if (exportsMember(node.left) && node.right.type === 'ObjectExpression') {
                    for (const prop of node.right.properties) if (prop.type === 'Property' && prop.kind === 'init') add(propertyName(prop),prop.value);
                } else if (exportsMember(node.left)) add('default',node.right);
                else if (exportsMember(node.left.object) || node.left.object?.name === 'exports') add(staticProperty(node.left),node.right);
            } else if (node.type === 'ExportDefaultDeclaration') add('default',node.declaration);
            else if (node.type === 'ExportNamedDeclaration' && !node.source) {
                if (node.declaration?.type === 'FunctionDeclaration') add(node.declaration.id.name,node.declaration);
                for (const specifier of node.specifiers) add(specifier.exported.name,specifier.local);
            }
        }
        return bindings;
    }
    function connect() {
        const exported = new Map([...modules].map(([file,model]) => [file,exportsOf(model)]));
        for (const [file,model] of modules) {
            const bind = (from,key,local,scope,member = false) => {
                const fn = exported.get(from)?.get(key);
                if (!fn || local?.type !== 'Identifier') return;
                const references = model.identifiers.get(local.name).filter(node => node !== local);
                for (const node of references) {
                    const parent = model.parents.get(node);
                    const callee = member && parent?.type === 'MemberExpression' && parent.object === node
                        ? parent : !member ? node : null;
                    if (!callee || !within(node,scope,model) || member && staticProperty(callee) !== key) continue;
                    const call = model.parents.get(callee);
                    if (call?.type !== 'CallExpression' || call.callee !== callee) continue;
                    if (!callers.has(fn)) callers.set(fn,[]);
                    callers.get(fn).push({file,node:call});
                    targets.set(call,{file:from,node:fn});
                }
            };
            for (const node of model.nodes) {
                if (node.type === 'VariableDeclarator' && isStaticRequire(node.init,model)) {
                    const statement = model.parents.get(node),scope = model.parents.get(statement);
                    if (statement.kind !== 'const' || !['Program','BlockStatement'].includes(scope?.type)) continue;
                    const from = resolve(file,node.init.arguments[0].value);
                    if (node.id.type === 'Identifier') {
                        bind(from,'default',node.id,scope);
                        for (const key of exported.get(from)?.keys() ?? []) if (key !== 'default') bind(from,key,node.id,scope,true);
                    } else if (node.id.type === 'ObjectPattern') {
                        for (const prop of node.id.properties) if (prop.type === 'Property') bind(from,propertyName(prop),prop.value,scope);
                    }
                } else if (node.type === 'ImportDeclaration') {
                    const from = resolve(file,node.source.value),scope = model.parents.get(node);
                    for (const specifier of node.specifiers) {
                        if (specifier.type === 'ImportNamespaceSpecifier') {
                            for (const key of exported.get(from)?.keys() ?? []) bind(from,key,specifier.local,scope,true);
                        } else bind(from,specifier.imported?.name ?? 'default',specifier.local,scope);
                    }
                }
            }
        }
    }
    function templateSink(view, property, dependencies) {
        if (!/^[a-zA-Z0-9_/-]+$/.test(view ?? '') || !property) return null;
        return directTemplateOutput('views/'+view+'.ejs',property,dependencies,new Set());
    }
    function directTemplateOutput(template, property, dependencies, seen) {
        if (!template.startsWith('views/') || seen.has(template) || seen.size >= 25) return null;
        seen.add(template);
        let content;
        try { content = read(template); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        dependencies[template] = hash(content);
        for (const match of content.matchAll(/<%[=-]\s*([\s\S]*?)%>/g)) {
            let expression;
            try { expression = parseExpressionAt(match[1],0,options); } catch { continue; }
            if (match[1].slice(expression.end).trim()) continue;
            if (expression.type === 'CallExpression' && expression.callee.name === 'include' &&
                expression.arguments.length === 1 && typeof expression.arguments[0].value === 'string') {
                const requested = expression.arguments[0].value;
                if (!/^(?:\.\.?\/)?[a-zA-Z0-9_/.-]+$/.test(requested)) continue;
                const partial = path.normalize(path.join(path.dirname(template),requested.replace(/\.ejs$/,'')+'.ejs'));
                const sink = directTemplateOutput(partial,property,dependencies,seen);
                if (sink) return sink;
            }
            while (expression.type === 'MemberExpression' && staticProperty(expression) != null) expression = expression.object;
            if (expression.type === 'Identifier' && expression.name === property) return { template,offset:match.index };
        }
        return null;
    }
    function loggerSink(callee, file, model, dependencies) {
        if (consoleSink(callee, model)) return 'console';
        if (callee?.type !== 'Identifier') return null;
        const initializer = constInitializer(callee, model);
        if (!isStaticRequire(initializer, model)) return null;
        const specifier = initializer.arguments[0].value;
        if (!specifier.startsWith('.')) return null;
        const target = path.normalize(path.join(path.dirname(file), specifier.replace(/\.js$/, '') + '.js'));
        if (target !== 'services/logError.js') return null;
        if (!logger) {
            const content = read(target);
            logger = { verified: verifyLogger(content), digest: hash(content) };
        }
        if (!logger.verified) return null;
        dependencies[target] = logger.digest;
        return target;
    }
    function isObjectMembership(call, argument, model) {
        return call?.type==='CallExpression' && call.arguments[0]===argument &&
            call.callee.object?.name==='Object' && staticProperty(call.callee,model)==='hasOwn' &&
            model.identifiers.get('Object').every(reference=>{
                const member=model.parents.get(reference),parent=model.parents.get(member);
                return member?.type==='MemberExpression' && member.object===reference &&
                    parent?.type==='CallExpression' && parent.callee===member;
            });
    }
    function analyze(file, offset, model) {
        const source = model.byStart.get(offset);
        if (!source) return null;
        const dependencies = { [file]: model.digest };
        const paths = [];
        const pending = [{ file,node:source,via:[],fields:[],collection:null }];
        let steps = 0;
        while (pending.length) {
            if (++steps > MAX_STEPS) {
                paths.push({ kind: 'unknown', reason: 'flow_budget_exceeded' });
                break;
            }
            const { file,node,via,fields,collection } = pending.pop();
            const model = modules.get(file);
            dependencies[file] = model.digest;
            const parent = model.parents.get(node);
            const staticDataObject=node.type==='ObjectExpression' && node.properties.every(property=>
                property.type==='Property' && property.kind==='init' && !property.method && !property.computed &&
                propertyName(property)!=='__proto__' && typeof property.value?.value==='string');
            const next = via.concat({ file,node:node.type,offset:node.start,...(node.type==='Property'&&{ property:propertyName(node) }),
                ...(staticDataObject&&{ staticDataObject:true }),...(fields.length&&{fieldPath:fields}),...(collection&&{collection}) });
            const follow = (node,targetFile = file, projection = fields, shape = collection) =>
                pending.push({ file:targetFile,node,via:next,fields:projection,collection:shape });
            const unknown = reason=>paths.push({kind:'unknown',reason,offset:parent?.start,via:next});
            const directCall = parent?.type === 'CallExpression' && parent.arguments.includes(node);
            const setAdd = directCall && parent.arguments.length===1 && staticProperty(parent.callee,model)==='add'
                ? setBinding(parent.callee.object,model) : null;
            const discarded = node===source && discardedError(parent,node,model);
            const boundary = directCall && parent.arguments[0]===node && localizationPath(parent,file,model,source,dependencies);
            const diagnostic = directCall && (consoleSink(parent.callee, model) ? 'console' :
                parent.arguments[0] === node && loggerSink(parent.callee, file, model, dependencies));
            if (!parent) {
                paths.push({ kind: 'unknown', reason: 'unresolved_consumer', via: next });
            } else if (discarded) {
                paths.push({kind:'technical',sink:'discarded_caught_error',offset:discarded.start,via:next});
            } else if (boundary) {
                paths.push({...boundary,via:next});
            } else if (isUserSink(parent,node,model)) {
                paths.push({ kind: 'user', sink: properties(parent.callee ?? parent.left,model).join('|') || parent.callee?.name, offset: parent.start, via: next });
            } else if (directCall && staticProperty(parent.callee,model) === 'render') {
                const property = [...next].reverse().find(step => step.property)?.property;
                const sink = templateSink(parent.arguments[0]?.value,property,dependencies);
                paths.push(sink ? { kind:'user',sink:'ejs',...sink,via:next } :
                    { kind:'unknown',reason:'unresolved_template_consumer',via:next });
            } else if (diagnostic) {
                paths.push({ kind: 'technical', sink: diagnostic, offset: parent.start, via: next });
            } else if (setAdd) {
                for(const reference of setAdd.refs) if(reference!==parent.callee.object)follow(reference,file,[],'set');
                if (model.parents.get(parent)?.type!=='ExpressionStatement' || setAdd.refs.length===1) unknown('unresolved_set_add_result');
            } else if (parent.type==='NewExpression' && parent.callee.name==='Set' && parent.arguments.length===1 &&
                node.type==='ArrayExpression' && trustedSet(model)) {
                follow(parent,file,[],'set');
            } else if (collection==='set' && directCall && parent.arguments.length===1 && trustedArrayMethod(parent.callee,model)) {
                follow(parent,file,[],'array');
            } else if (collection==='set' && parent.type==='SpreadElement' && model.parents.get(parent)?.type==='ArrayExpression') {
                follow(model.parents.get(parent),file,[],'array');
            } else if (collection==='set' && parent.type==='MemberExpression' && parent.object===node) {
                const call=model.parents.get(parent);
                if (staticProperty(parent,model)==='has' && call?.type==='CallExpression' && call.callee===parent) {
                    paths.push({kind:'technical',sink:'set_membership',offset:call.start,via:next});
                } else {
                    const binding=setBinding(node,model);
                    if (!(staticProperty(parent,model)==='add' && call?.type==='CallExpression' && call.callee===parent &&
                        binding && containingFunction(node,model)===containingFunction(binding.init,model) &&
                        model.parents.get(call)?.type==='ExpressionStatement')) unknown('unresolved_set_operation');
                }
            } else if (collection && parent.type==='ForOfStatement' && parent.right===node && !parent.await) {
                const declaration=parent.left.kind==='const' && parent.left.declarations?.[0];
                const binding=declaration?.id;
                const refs=binding?.type==='Identifier' &&
                    model.identifiers.get(binding.name).filter(ref=>ref!==binding);
                if (refs?.length && refs.every(ref=>within(ref,parent.body,model)&&isRead(ref,model))) {
                    for(const ref of refs)follow(ref,file,fields.slice(collection==='array'?1:0),null);
                } else unknown('unresolved_iteration_binding');
            } else if (parent.type==='Property' && parent.value===node && plainObject(model.parents.get(parent))) {
                follow(parent,file,[String(propertyName(parent)),...fields],collection);
            } else if (parent.type==='ArrayExpression' && parent.elements.includes(node)) {
                if (parent.elements.some(item=>item?.type==='SpreadElement')) unknown('unresolved_array_spread');
                else follow(parent,file,[String(parent.elements.indexOf(node)),...fields],'array');
            } else if (fields.length && parent.type==='MemberExpression' && parent.object===node) {
                const member=staticProperty(parent,model);
                if(member===fields[0])follow(parent,file,fields.slice(1),collection);
                else if (via.at(-1)?.staticDataObject) follow(parent);
                else unknown(member==null?'unresolved_dynamic_field':'unresolved_sibling_field');
            } else if (via.at(-1)?.staticDataObject && isObjectMembership(parent,node,model)) {
                paths.push({kind:'technical',sink:'object_membership',offset:parent.start,via:next});
            } else if (via.at(-1)?.staticDataObject && parent.type==='MemberExpression' && parent.object===node) {
                // A read could return the tracked entry. A write or escaping object remains unknown downstream.
                follow(parent);
            } else if (parent.type === 'BinaryExpression' && ['===','!=='].includes(parent.operator) ||
                parent.type === 'SwitchCase' && parent.test === node) {
                paths.push({ kind: 'technical', sink: 'equality_comparison', offset: parent.start, via: next });
            } else if (parent.type === 'BinaryExpression' && parent.operator === '+' ||
                parent.type === 'ConditionalExpression' && parent.test !== node ||
                parent.type === 'TemplateLiteral' || parent.type === 'ArrayExpression' ||
                parent.type === 'Property' && parent.value === node || parent.type === 'ObjectExpression') {
                follow(parent);
            } else if (parent.type === 'VariableDeclarator' && parent.init === node && parent.id.type === 'Identifier' &&
                model.parents.get(parent)?.kind === 'const') {
                const references = model.identifiers.get(parent.id.name).filter(reference => reference !== parent.id);
                if (references.length) references.forEach(reference => follow(reference));
                else paths.push({ kind: 'unknown', reason: 'no_resolved_consumer', via: next });
            } else if (parent.type === 'ReturnStatement') {
                const owner = containingFunction(parent, model);
                const binding = owner?.type === 'FunctionDeclaration' && localFunction(owner.id, model);
                if (binding?.declaration === owner) binding.calls.forEach(call => follow(call));
                else paths.push({ kind: 'unknown', reason: 'unresolved_return_consumer', via: next });
                for (const call of callers.get(owner) ?? []) follow(call.node,call.file);
            } else if (directCall) {
                const binding = localFunction(parent.callee, model);
                const target = targets.get(parent);
                const owner = binding?.declaration ?? target?.node;
                const targetFile = target?.file ?? file;
                const targetModel = modules.get(targetFile);
                const parameter = owner?.params[parent.arguments.indexOf(node)];
                const references = parameter?.type === 'Identifier' &&
                    targetModel.identifiers.get(parameter.name).filter(reference => reference !== parameter);
                if (references?.length) references.forEach(reference=>follow(reference,targetFile));
                else paths.push({ kind: 'unknown', reason: 'unresolved_call_consumer', via: next });
                if (target) paths.push({ kind:'unknown',reason:'cross_module_call_not_certified',via:next });
            } else {
                paths.push({ kind: 'unknown', reason: parent.type, offset: parent.start, via: next });
            }
        }
        if (!paths.length) paths.push({kind:'unknown',reason:'no_proven_terminal'});
        const classification = paths.some(entry => entry.kind === 'user') ? 'user' :
            paths.every(entry => entry.kind === 'technical' || entry.kind === 'localized') ?
                (paths.some(entry=>entry.kind==='localized')?'localized':'technical') : 'unknown';
        return { version: VERSION, classification, dependencies, paths };
    }
    return { load, connect, analyze, fixedLocaleOutputs };
}

module.exports = { analyzer, VERSION };

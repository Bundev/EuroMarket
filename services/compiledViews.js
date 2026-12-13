const ejs = require('ejs');
const path = require('node:path');
const fs = require('node:fs/promises');

module.exports = function compiledViews(root) {
    let manifest;
    async function load() {
        const entries=await fs.readdir(root,{recursive:true,withFileTypes:true});
        const files=entries.filter(entry=>entry.isFile() && entry.name.endsWith('.ejs'));
        const sources=await Promise.all(files.map(async entry=>{
            const filename=path.join(entry.parentPath,entry.name);
            return [filename,{source:await fs.readFile(filename,'utf8'),includes:new Map()}];
        }));
        return new Map(sources);
    }

    function render(views, filename, locals) {
        const view=views.get(filename);
        if(!view) throw new Error('Missing view: '+path.relative(root,filename));
        if(!view.template) {
            view.template=ejs.compile(view.source,{filename});
            view.source=null;
        }
        locals.include=(name, additions)=>{
            let target=view.includes.get(name);
            if(!target) {
                target=ejs.resolveInclude(name,filename);
                if(!views.has(target))target=ejs.resolveInclude(name,root,true);
                view.includes.set(name,target);
            }
            const context=Object.assign(Object.create(null),locals,additions);
            return render(views,target,context);
        };
        return view.template(locals);
    }

    return (filename, data, callback)=>{
        manifest ??= load().catch(error=>{manifest=null;throw error;});
        manifest.then(views=>render(views,filename,Object.assign(Object.create(null),data)))
            .then(html=>callback(null,html),callback);
    };
};

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { normalize,checksum,split } = require('./migrationSql');

const directory = path.resolve(__dirname,'../database/migrations');
const pattern = /^(\d{3,6})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;
const identifier = '`?([a-z_][a-z0-9_]*)`?';
const table = new RegExp('^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?'+identifier,'i');
const trigger = new RegExp('^CREATE\\s+(?:OR\\s+REPLACE\\s+)?TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?'+identifier,'i');
const alter = new RegExp('^ALTER\\s+TABLE\\s+'+identifier,'i');
const additions = () => new RegExp('(?:^|,)\\s*ADD\\s+(?:(?:UNIQUE|FULLTEXT|SPATIAL)\\s+)?(COLUMN|INDEX|KEY)\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?'+identifier,'gim');
const sameTriggerFix = '019_fix_price_history_currency_collation.sql';
const seedPattern = /^INSERT\s+IGNORE\s+INTO\s+(market_locale_settings|seo_sitemap_state|referral_settings|catalog_analytics_state)\b/i;
const invalidFile = file => Object.assign(new Error('migrationFilesInvalid'),{key:'migrationFilesInvalid',file});

function artifacts(statements, file) {
    const found=new Set();
    for(const sql of statements){
        const created=table.exec(sql);
        const installed=trigger.exec(sql);
        const changed=alter.exec(sql);
        const seed=seedPattern.exec(sql);
        if(created)found.add('table:'+created[1].toLowerCase());
        if(installed)found.add('trigger:'+installed[1].toLowerCase());
        if(seed)found.add('seed:'+seed[1].toLowerCase());
        if(changed)for(const [,kind,name] of sql.slice(changed[0].length).matchAll(additions())){
            found.add((kind.toUpperCase()==='COLUMN'?'column:':'index:')+changed[1].toLowerCase()+'.'+name.toLowerCase());
        }
    }
    if(file===sameTriggerFix)found.add('proof:price_history_binary_currency');
    return [...found];
}

async function read(dir=directory) {
    const entries=await fs.readdir(dir,{withFileTypes:true});
    const versions=new Set(),result=[];
    for(const item of entries.filter(entry=>/\.sql$/i.test(entry.name))){
        const match=pattern.exec(item.name);
        if(!item.isFile() || !match || item.name.length>190) throw invalidFile(item.name);
        const version=Number(match[1]);
        if(version<1 || versions.has(version) || match[1]!==String(version).padStart(3,'0')) {
            throw invalidFile(item.name);
        }
        versions.add(version);
        const handle=await fs.open(path.join(dir,item.name),'r');
        let sql;
        try{
            const stat=await handle.stat();
            if(!stat.isFile() || stat.size>4*1024*1024)throw invalidFile(item.name);
            sql=normalize(new TextDecoder('utf-8',{fatal:true}).decode(await handle.readFile()));
        }catch(error){
            if(error.code==='ERR_ENCODING_INVALID_ENCODED_DATA')throw invalidFile(item.name);
            throw error;
        }finally{await handle.close();}
        let statements;
        try { statements=split(sql); } catch { statements=null; }
        result.push({filename:item.name,version,checksum:checksum(sql),statements,artifacts:artifacts(statements||[],item.name)});
    }
    return result.sort((left,right)=>left.version-right.version);
}

async function create(name,dir=directory) {
    if(typeof name!=='string' || name.length>90 || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(name)) throw new Error('migrationInvalidName');
    const lock=path.join(dir,'.create-migration.lock');
    let handle;
    try { handle=await fs.open(lock,'wx'); }
    catch(error){if(error.code==='EEXIST')throw new Error('migrationBusy');throw error;}
    try {
        await handle.writeFile(randomUUID());
        const files=await read(dir);
        const version=(files.at(-1)?.version||0)+1;
        if(version>999999)throw new Error('migrationFilesInvalid');
        const filename=String(version).padStart(3,'0')+'_'+name+'.sql';
        await fs.writeFile(path.join(dir,filename),'-- Describe the change and document recovery before adding SQL.\n',{flag:'wx'});
        return filename;
    } finally { await handle.close(); await fs.unlink(lock); }
}

module.exports={directory,read,create};

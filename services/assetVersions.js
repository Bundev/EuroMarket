const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');

const root=path.resolve(__dirname,'../public');
const versions=new Map();
for (const directory of ['css','js']) {
    const local=path.join(root,directory);
    for (const entry of fs.readdirSync(local,{withFileTypes:true})) {
        if(!entry.isFile()) continue;
        const file=path.join(local,entry.name);
        const version=createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0,16);
        versions.set('/'+directory+'/'+entry.name,version);
    }
}
const versionFor = filename => versions.get('/'+path.relative(root,filename).split(path.sep).join('/'));
const assetUrl = url => versions.has(url)?url+'?v='+versions.get(url):url;

module.exports={versionFor,assetUrl};

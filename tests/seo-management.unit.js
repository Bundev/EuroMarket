const assert = require('node:assert/strict');
const settings = require('../services/seoSettings');
const seo = require('../services/seo');

const validPage = settings.validatePage({locale:'uk',target_path:'/category/phones',meta_title:'Телефони',index_mode:'noindex'});
assert.equal(validPage.index_mode,'noindex');
assert.equal(settings.validatePage({locale:'uk',target_path:'/listing/12/%D1%82%D0%B5%D1%81%D1%82'}).target_path,
    '/listing/12/%D1%82%D0%B5%D1%81%D1%82');
for (const path of ['https://evil.test','//evil.test','/admin','/profile','/foo/%2e%2e/bar']) {
    assert.throws(()=>settings.validateRedirect({source_path:'/old',target_path:path,code:'301',is_active:'1'}));
}
assert.throws(()=>settings.validateRedirect({source_path:'/old',target_path:'/old',code:'301',is_active:'1'}));
assert.throws(()=>settings.validateTemplate({locale:'uk',meta_title:'{unknown}'}));
assert.equal(settings.expand('{title} — {site_name}',{title:'Книга',site_name:'EuroMarket'}),'Книга — EuroMarket');

const config={globals:new Map([['uk',{site_name:'EuroMarket'}]]),pages:new Map([['uk:/category/phones',validPage]]),
    templates:new Map(),categories:new Map(),categoryIds:new Map()};
const headers={};
const res={locals:{publicOrigin:'https://example.test',contentLocale:{language:'uk',socialLocale:'uk_UA'},
    publicLanguages:['uk','pl','de'],publicDefault:'uk',seoConfig:config},set:(name,value)=>{headers[name]=value}};
seo.apply(res,{path:'/category/phones',title:'Phones — EuroMarket',description:'Phones',languages:['uk','pl','de']});
assert.equal(res.locals.seo.indexable,false);
assert.equal(res.locals.seo.canonical,null);
assert.equal(res.locals.seo.title,'Телефони');
assert.equal(headers['X-Robots-Tag'],'noindex, follow');
assert.equal(res.locals.seoH1,null);
res.locals.seoConfig={enabled:false,globals:new Map(),pages:new Map(),templates:new Map(),
    categories:new Map(),categoryIds:new Map()};
seo.apply(res,{path:'/category/phones',title:'Phones',description:'Phones',languages:['uk']});
assert.equal(res.locals.seo.title,'Phones');

console.log('SEO validation, redirect safety, template expansion and noindex checks passed.');

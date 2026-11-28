const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const i18n = require('../services/i18n');
const locale = require('../middleware/locale');
const concepts = require('../services/searchConcepts');
const smart = require('../services/smartSearch');
const { attributeTextFor } = require('../services/attributePresentation');

test('search concepts expose identifiers independently of their private synonym sets', () => {
    for (const word of ['автомобиль','автомобіль','cars','samochód']) {
        assert.equal(concepts.slugFor(word),'passenger-cars');
        const terms=concepts.termsFor(word);
        assert.ok(terms.includes('автомобиль'));
        terms.length=0;
        assert.ok(concepts.termsFor(word).includes('автомобіль'));
    }
    assert.deepEqual(concepts.termsFor('unmatched-fixture'),[]);
    assert.equal(concepts.slugFor('unmatched-fixture'),undefined);
    const equivalent=new Map([['fixture','passenger-cars']]);
    assert.equal(concepts.slugFor('fixture',equivalent),'passenger-cars');
    const plan=smart.searchPlan('fixture',[],equivalent);
    assert.ok(plan.candidateParams.some(value=>typeof value==='string'&&value.includes('автомобиль')));
    assert.ok(plan.textParams.includes('%автомобиль%'));
    assert.ok(!plan.candidates.includes('автомобиль'));
    assert.ok(smart.searchPlan('100%',[]).textParams.some(value=>value.includes('100!%')));
});

test('attribute formatter preserves unknown values and honors catalog identity and overrides', () => {
    const unknown='Ошибка сервера <b>fixture</b>';
    for(const language of i18n.keys) {
        const text=attributeTextFor(language,new Map());
        assert.equal(text('custom','label',unknown),unknown);
        assert.equal(text('car_fuel','value','Ошибка сервера','custom'),'Ошибка сервера');
        const overrides=new Map([[['car_fuel','value','Газ'].join('\0'),'Fixture label']]);
        assert.equal(attributeTextFor(language,overrides)('car_fuel','value','Газ','Газ'),'Fixture label');
    }
});

test('suggestions send localized labels with canonical query values and no synonym payload', async () => {
    const controller=require('../controllers/search.controller');
    const categoryModel=require('../models/category.model'),searchModel=require('../models/search.model');
    const translations=require('../models/translations.model'),terms=require('../models/translationTerms.model');
    const original=[categoryModel.getAllCategories,searchModel.brandValues,searchModel.cities,translations.localizeCategories,terms.equivalents];
    categoryModel.getAllCategories=async()=>[{id:1,slug:'passenger-cars',name:'Fixture category',is_active:true,parent_id:null}];
    searchModel.brandValues=async()=>[];searchModel.cities=async()=>[];
    translations.localizeCategories=async entries=>entries;terms.equivalents=async()=>new Map();
    const app=express();
    app.use((req,res,next)=>{ req.session={};locale.bind(req,res);res.locals.countries=[];next(); });
    app.get('/api/search/suggestions',controller.suggestions);
    const server=app.listen(0,'127.0.0.1');
    try {
        await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));
        const base='http://127.0.0.1:'+server.address().port;
        const get=async (term,language)=>{
            const response=await fetch(base+'/api/search/suggestions?q='+encodeURIComponent(term),{headers:{'Accept-Language':language}});
            assert.equal(response.status,200);
            assert.equal(response.headers.get('content-language'),language);
            return (await response.json()).suggestions;
        };
        await Promise.all(i18n.keys.map(async language=>{
            const label=i18n.translate(language,'searchLaptopTerm');
            const offers=await get(label.slice(0,3),language);
            assert.equal(offers.find(item=>item.kind==='query').label,label);
            assert.equal(new URL(offers[0].url,base).searchParams.get('search'),'ноутбук');
            const concept=await get('автомобиль',language);
            assert.equal(concept.find(item=>item.kind==='category').label,'Fixture category');
            assert.ok(concept.every(item=>!Object.hasOwn(item,'words')&&!Object.hasOwn(item,'terms')));
            assert.equal(concept[0].label,'автомобиль');
        }));
    } finally {
        [categoryModel.getAllCategories,searchModel.brandValues,searchModel.cities,translations.localizeCategories,terms.equivalents]=original;
        await new Promise(resolve=>server.close(resolve));
    }
});

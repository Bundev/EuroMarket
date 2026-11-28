const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const express = require('express');
const ejs = require('ejs');
const i18n = require('../services/i18n');
const locale = require('../middleware/locale');
const db = require('../config/db');
const { actionState, timeline } = require('../services/dealView');

const localeLocals = language => {
    const res = { locals: {}, vary() {}, set() {} };
    locale.bind({ session:{}, url:'/', get: name => name==='Accept-Language' ? language : undefined },res);
    return res.locals;
};

function fakeNode() {
    return {
        children:[], style:{ setProperty() {} }, classList:{add() {}},
        append(...children) { this.children.push(...children); },
        setAttribute() {}, addEventListener() {}, matches() { return false; }, contains() { return false; }
    };
}

test('locale-bound toast catalog reaches the DOM for all explicit success keys', () => {
    const source = fs.readFileSync(path.join(__dirname,'../public/js/toasts.js'),'utf8');
    const keys = ['favoriteAdded','favoriteRemoved','messageSent','followed','unfollowed'];
    for (const language of i18n.keys) {
        const { toastTranslations } = localeLocals(language);
        for (const key of keys) {
            const container = fakeNode();
            container.dataset = { i18n:JSON.stringify(toastTranslations) };
            const window = { addEventListener() {}, innerHeight:900 };
            const document = { createElement:fakeNode, querySelector:selector=>selector==='[data-toast-container]'?container:null };
            vm.runInNewContext(source,{ window,document,sessionStorage:{ getItem:()=>null },
                requestAnimationFrame:callback=>callback(),setTimeout:()=>1 });
            window.EuroMarketToast.showKey('unknownKey','success');
            assert.equal(container.children.length,0);
            window.EuroMarketToast.showKey(key,'success');
            assert.equal(container.children[0].children[1].children[1].textContent,i18n.translate(language,key));
        }
    }
});

test('deal action labels render localized keys while submissions keep action codes', async () => {
    const file = path.join(__dirname,'../views/partials/deal-actions.ejs');
    const deal = { id:17,status:'requested',listing_status:'active',parties_active:true,created_at:new Date(0) };
    const { actions }=actionState(deal,'seller');
    assert.deepEqual(actions,[['accept','acceptPurchaseRequest'],['decline','declinePurchaseRequest']]);
    assert.deepEqual(timeline(deal).map(([,key])=>key),['purchaseRequestCreated']);
    for (const language of i18n.keys) {
        const html = await ejs.renderFile(file,{ ...localeLocals(language),deal,actions,favoritesCsrfToken:'fixture' });
        assert.match(html,/name="action" value="accept"/);
        assert.match(html,/name="action" value="decline"/);
        for (const [,key] of actions) assert.ok(html.includes(ejs.escapeXML(i18n.translate(language,key))));
    }
});

test('closing pending deals writes the established notification text from its message key', async () => {
    const { declinePendingForListing }=require('../models/deal.model');
    for (const key of ['sellerAcceptedDifferentPurchase','purchaseClosedListingSold','listingArchivedNotification','listingExpiredNotification']) {
        const calls = [];
        await declinePendingForListing({execute:async (sql,params)=>calls.push({sql,params})},17,key);
        assert.match(calls[0].sql,/INSERT INTO notifications/);
        assert.deepEqual(calls[0].params,[i18n.translate('ru',key),17]);
        assert.match(calls[1].sql,/UPDATE deals/);
        assert.deepEqual(calls[1].params,[17]);
    }
});

test('stored price offer notifications use the recipient locale and retain their amount', async () => {
    const notifications = require('../models/notification.model');
    const controller = require('../controllers/notification.controller');
    const list=notifications.list,count=notifications.count;
    const keys=['newOfferNotice','counterofferNotice','offerAcceptedNotice','offerDeclinedNotice'];
    notifications.list=async ()=>({items:keys.map(key=>({type:'listing_status',text:i18n.translate('ru',key)+' · 12.50 EUR'}))});
    notifications.count=async ()=>4;
    try {
        for (const language of i18n.keys) {
            await controller.latest({session:{user:{id:3}}},{locals:localeLocals(language),json(payload){
                assert.deepEqual(payload.items.map(item=>item.text),keys.map(key=>i18n.translate(language,key)+' · 12.50 EUR'));
            }});
        }
    } finally { notifications.list=list; notifications.count=count; }
});

test('the deal route translates model errors and keeps its CSRF and status contract', async () => {
    const original = db.execute;
    let queries = 0;
    db.execute = async (sql, params) => {
        assert.match(sql,/SELECT user_id FROM listings/);
        assert.deepEqual(params,[17]);
        queries++;
        return [[]];
    };
    const app = express();
    const csrf = 'a'.repeat(64);
    app.use(express.json());
    app.use((req,res,next)=>{req.session={user:{id:3},favoritesCsrfToken:csrf};locale.bind(req,res);next();});
    app.use(require('../routes/deal.routes'));
    const server = app.listen(0,'127.0.0.1');
    try {
        await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));
        const url='http://127.0.0.1:'+server.address().port+'/listings/17/purchase';
        const body=JSON.stringify({purchase_request_key:'96287db9-9aec-4d4f-b5a1-67eeaa6c9501'});
        const request=(language,token)=>fetch(url,{method:'POST',body,headers:{'Content-Type':'application/json',
            'X-CSRF-Token':token,'Accept-Language':language}});
        assert.equal((await request('en','wrong')).status,403);
        assert.equal(queries,0);
        await Promise.all(i18n.keys.map(async language=>{
            const response=await request(language,csrf);
            assert.equal(response.status,404);
            assert.equal(response.headers.get('content-language'),language);
            assert.equal(await response.text(),i18n.translate(language,'purchaseUnavailable'));
        }));
        assert.equal(queries,8);
    } finally {
        db.execute = original;
        await new Promise(resolve=>server.close(resolve));
    }
});

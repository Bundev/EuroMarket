const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const session = require('express-session');

async function main() {
    await require('./test-environment')();
    const db = require('../config/db');
    const [[target]] = await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name, 'euromarket_test');

    const listings = require('../models/listing.model');
    const { priceReductions } = require('../models/marketplaceTools.model');
    const { decideListing } = require('../models/admin.model');
    const bulk = require('../services/listingPriceUpdate');
    const xlsx = require('../services/listingImportXlsx');
    const seo = require('../services/seo');
    const insert = async (sql, values) => (await db.execute(sql, values))[0].insertId;
    const userIds = [];
    const listingIds = [];
    const newCountries = [];
    const stamp = randomUUID();
    let countryId, categoryId, server, oldBulkEnabled;
    const account = async role => {
        const id = await insert("INSERT INTO users(name,email,password_hash,role) VALUES ('Price fixture',?,'fixture',?)",
            [randomUUID() + '@example.net', role]);
        userIds.push(id);
        return id;
    };
    try {
        const seller = await account('user');
        const buyer = await account('user');
        const admin = await account('admin');
        countryId = await insert("INSERT INTO countries(code,name,currency,language,is_active) VALUES ('QX','Price fixture country','EUR','de',1)");
        const categorySlug = 'price-fixture-' + stamp;
        categoryId = await insert("INSERT INTO categories(slug,name) VALUES (?,'Price fixture category')", [categorySlug]);
        const fixture = { userId: seller, countryId, cityId: null, categoryId,
            title: 'Price fixture ' + stamp, description: 'Price display regression fixture',
            price: 100, currency: 'EUR', attributes: new Map() };

        async function approve(id) {
            const [[row]] = await db.execute('SELECT review_version FROM listings WHERE id=?', [id]);
            await decideListing(admin, id, Number(row.review_version), 'approve', 'Fixture', randomUUID(), true);
        }
        async function create(days, data = fixture) {
            const id = await listings.createListing(data);
            listingIds.push(id);
            assert.ok(await listings.publishListing(id, seller));
            await approve(id);
            if (days !== undefined) await db.execute('UPDATE listing_price_history SET published_at=CURRENT_TIMESTAMP(3)-INTERVAL ? DAY WHERE listing_id=?', [days, id]);
            return id;
        }
        async function edit(id, price, data = fixture) {
            await listings.updateListing(id, seller, { ...data, price });
            assert.equal((await priceReductions([{ id }])).size, 0, 'A pending price must stay private');
            await approve(id);
        }
        async function assertPrice(id, prior, current, hundredths, currency = 'EUR', reference = 'pricePriorThirtyDays') {
            const result = await priceReductions([{ id }, { id }]);
            if (prior === null) return assert.equal(result.size, 0);
            assert.equal(result.size, 1);
            const price = result.get(id);
            assert.deepEqual([Number(price.priorPrice), Number(price.currentPrice), price.currency, price.hundredths, price.reference],
                [prior, current, currency, hundredths, reference]);
        }

        const id = await create(45);
        await assertPrice(id, null);
        await edit(id, 90);
        await assertPrice(id, 100, 90, 1000);
        await edit(id, 120);
        await assertPrice(id, null);
        await edit(id, 95);
        await assertPrice(id, null); // 90 EUR was advertised during the reference period.

        [[{ enabled: oldBulkEnabled }]] = await db.query('SELECT enabled FROM listing_price_update_settings WHERE id=1');
        await db.query('UPDATE listing_price_update_settings SET enabled=1 WHERE id=1');
        assert.ok(await bulk.detect());
        const rows = await bulk.exportRows(seller, { ids: String(id) });
        assert.equal(rows.length, 2);
        rows[1][rows[0].indexOf('new_price')] = '80';
        const chunks = [];
        for await (const chunk of xlsx.write(rows)) chunks.push(chunk);
        const table = await xlsx.parse(Buffer.concat(chunks), 10);
        const job = await bulk.upload(seller, 'fixture.xlsx', table);
        await bulk.queue(seller, job, new Set());
        await bulk.processOne();
        assert.equal((await bulk.job(seller, job)).payload[0].state, 'created');
        await assertPrice(id, null);
        await approve(id);
        await assertPrice(id, 90, 80, 1111);

        const recent = await create(10);
        await edit(recent, 50);
        await assertPrice(recent, 100, 50, null, 'EUR', null);

        const newMarketListings = [];
        for (const [code, currency] of [['UA', 'UAH'], ['PL', 'PLN'], ['DE', 'EUR']]) {
            const [[country]] = await db.execute('SELECT id, is_active FROM countries WHERE code=?', [code]);
            if (country) assert.ok(country.is_active, code);
            const marketId = country?.id || await insert('INSERT INTO countries(code,name,currency,language,is_active) VALUES (?,?,?,?,1)',
                [code, 'Price fixture ' + code, currency, code === 'UA' ? 'uk' : code.toLowerCase()]);
            if (!country) newCountries.push(marketId);
            const sameDay = { ...fixture, countryId: marketId, currency };
            const fresh = await create(undefined, sameDay);
            await edit(fresh, 80, sameDay);
            const reference = code === 'DE' ? null : 'pricePriorSincePublication';
            await assertPrice(fresh, 100, 80, reference ? 2000 : null, currency, reference);
            newMarketListings.push({ id: fresh, reference });
        }

        const mixed = await create(45);
        await db.execute("INSERT INTO listing_price_history(listing_id,price,currency) VALUES (?,105,'PLN'),(?,100,'EUR')", [mixed, mixed]);
        await edit(mixed, 50);
        await assertPrice(mixed, null);

        await db.execute('INSERT INTO favorites(user_id,listing_id) VALUES (?,?)', [buyer, id]);
        const app = express();
        const sessions = session({ secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false });
        app.get('/price-display-fixture', sessions, (req, res) => {
            req.session.user = { id: buyer, role: 'user' };
            res.sendStatus(204);
        });
        app.use(require('../config/app')({ settings: { production: false, csp: 'enforce', publicOrigin: 'https://market.example.invalid' },
            sessionMiddleware: sessions }));
        server = await new Promise(resolve => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        const origin = 'http://127.0.0.1:' + server.address().port;
        const cookie = (await fetch(origin + '/price-display-fixture')).headers.get('set-cookie').split(';')[0];
        const [[listing]] = await db.execute('SELECT * FROM listings WHERE id=?', [id]);
        const detail = seo.listingPath(listing);
        for (const path of ['/?country=all', '/search?q=' + stamp, '/category/' + categorySlug, '/favorites', '/recommendations', detail]) {
            const response = await fetch(origin + path, { headers: { Cookie: cookie } });
            assert.equal(response.status, 200, path);
            const html = await response.text();
            assert.match(html, /class="published-price-reduction"/, path);
            assert.match(html, /class="published-price-change">-11[,.]11\s?%/, path);
        }
        for (const { id: fresh, reference } of newMarketListings) {
            const [[row]] = await db.execute('SELECT * FROM listings WHERE id=?', [fresh]);
            const response = await fetch(origin + seo.listingPath(row));
            assert.equal(response.status, 200);
            const html = (await response.text()).split('class="listing-price"')[1]?.split('listing-detail-favorite')[0];
            assert.ok(html);
            if (reference) assert.match(html, /class="published-price-change">-20\s?%/);
            else {
                assert.doesNotMatch(html, /class="published-price-change"/);
                assert.match(html, /class="published-price-reference">[^<]*100/);
            }
        }
        console.log('Published prices: manual editor, XLSX, same-day publications, historical-only prices, increases, currencies and six public views');
    } finally {
        if (server) await new Promise(resolve => server.close(resolve));
        if (oldBulkEnabled !== undefined) await db.execute('UPDATE listing_price_update_settings SET enabled=? WHERE id=1', [oldBulkEnabled]);
        await db.query('DELETE FROM listings WHERE id IN (?)', [listingIds.length ? listingIds : [0]]);
        if (categoryId) await db.execute('DELETE FROM categories WHERE id=?', [categoryId]);
        if (countryId) newCountries.push(countryId);
        if (newCountries.length) await db.query('DELETE FROM countries WHERE id IN (?)', [newCountries]);
        await db.query('DELETE FROM users WHERE id IN (?)', [userIds.length ? userIds : [0]]);
        await db.end();
    }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });


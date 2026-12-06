const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID, randomBytes } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const bcrypt = require('bcrypt');

require('dotenv').config({ quiet:true });
const db = require('../config/db');
const transaction = require('../config/transaction');
const listings = require('../models/listing.model');
const listingImages = require('../models/listingImage.model');
const moderation = require('../models/admin.model');
const images = require('../services/listingImages');
const attributes = require('../services/listingAttributes');
const { titlePrefix, sellerEmails } = require('../services/demoListings');
const entries = require('./demo-listing-data');

const sellers = ['Mira Winter','Emil Falk','Орися Берест','Тиміш Зорян','Lidia Wierzbicka','Célie Montbrun','Lea Valli','Nerea Solano'];
const cityNames = {
    DE:['Berlin','Hamburg','München','Munich','Köln','Cologne','Берлин','Берлін'],
    UA:['Київ','Kyiv','Киев','Львів','Lviv','Одеса','Odesa','Харків','Kharkiv'],
    PL:['Warszawa','Warsaw','Kraków','Krakow','Wrocław','Gdańsk','Варшава'],
    FR:['Paris','Lyon','Marseille','Toulouse','Париж'],
    IT:['Roma','Rome','Milano','Milan','Torino','Napoli','Рим'],
    ES:['Madrid','Barcelona','Valencia','Sevilla','Мадрид'],
    AT:['Wien','Vienna','Graz','Salzburg','Linz','Вена','Відень']
};
const countryCurrencies = { DE:'EUR',UA:'UAH',PL:'PLN',FR:'EUR',IT:'EUR',ES:'EUR',AT:'EUR' };
const listingNote = {
    DE:'Demoanzeige. Kein Verkauf und keine Zahlung.', AT:'Demoanzeige. Kein Verkauf und keine Zahlung.',
    UA:'Демонстраційне оголошення. Купівля та оплата недоступні.',
    PL:'Ogłoszenie demonstracyjne. Zakup i płatność są niedostępne.',
    FR:'Annonce de démonstration. Aucun achat ni paiement.',
    IT:'Annuncio dimostrativo. Acquisto e pagamento non disponibili.',
    ES:'Anuncio de demostración. No se admite compra ni pago.'
};
const licenses = new Set(['CC0-1.0','CC-BY-4.0','CC-BY-SA-4.0','PDM-1.0']);
const args = process.argv.slice(2);
const database = process.env.DB_NAME;
const directory = database==='euromarket_test' && process.env.DEMO_TEST_RECEIPT_DIR
    ? path.resolve(process.env.DEMO_TEST_RECEIPT_DIR) : path.resolve(__dirname,'../backups');
const receiptFile = path.join(directory,'demo-listings-' + database + '.json');

async function checkedBackup() {
    const requested = process.env.DEMO_VERIFIED_BACKUP;
    if (!requested) return backup();
    const file = await fs.realpath(requested);
    const relative = path.relative(await fs.realpath(directory),file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !file.endsWith('.sql')) {
        throw new Error('Verified backup must be a SQL file inside backups');
    }
    const expected = process.env.DEMO_VERIFIED_BACKUP_SHA256;
    const hash = createHash('sha256');
    for await (const part of createReadStream(file)) hash.update(part);
    const sha256 = hash.digest('hex');
    const { size } = await fs.stat(file);
    if (!expected || sha256!==expected || !size) throw new Error('Verified backup checksum mismatch');
    return { file,size,sha256 };
}

async function backup() {
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    const file = path.join(directory,'euromarket_before_demo_' + new Date().toISOString().replace(/[:.]/g,'-') + '.sql');
    const dump = spawn(process.env.DEMO_DUMP_BIN || 'mariadb-dump', [
        '--no-defaults','--protocol=tcp','--host='+process.env.DB_HOST,'--port='+(process.env.DB_PORT||3306),
        '--user='+process.env.DB_USER,'--single-transaction','--routines','--events','--triggers','--hex-blob','--databases',database
    ], { env:{ ...process.env, MYSQL_PWD:process.env.DB_PASSWORD }, windowsHide:true, stdio:['ignore','pipe','ignore'] });
    const exit = new Promise((resolve,reject) => {
        dump.once('error',reject);
        dump.once('close',resolve);
    });
    const [status] = await Promise.all([exit,pipeline(dump.stdout,createWriteStream(file,{flags:'wx',mode:0o600}))]);
    const { size } = await fs.stat(file);
    if (status !== 0 || !size) throw new Error('Database backup failed');
    const handle = await fs.open(file,'r');
    try {
        const tail = Buffer.alloc(Math.min(size,4096));
        await handle.read(tail,0,tail.length,size-tail.length);
        if (!tail.toString().includes('Dump completed on')) throw new Error('Incomplete database backup');
    } finally { await handle.close(); }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return { file,size,sha256:hash.digest('hex') };
}

async function loadPhotos() {
    const manifestPath = process.env.DEMO_PHOTOS_MANIFEST;
    if (!manifestPath) throw new Error('Set DEMO_PHOTOS_MANIFEST to a JSON manifest of approved local photos');
    const photoRows = JSON.parse(await fs.readFile(manifestPath,'utf8'));
    if (!Array.isArray(photoRows) || photoRows.length !== entries.length) throw new Error('Photo manifest must contain 30 rows');
    const hashes = new Set();
    const jobs = [];
    try {
        for (const row of photoRows) {
            if (!Array.isArray(row) || row.length < 2 || row.length > 5) throw new Error('Each listing requires 2–5 photos');
            const files = [];
            for (const photo of row) {
                const ownPhoto = photo.license==='ORIGINAL-DEMO' && photo.source==='EuroMarket demonstration artwork';
                if (!photo.file || !photo.author || (!ownPhoto && (!licenses.has(photo.license) || !/^https:\/\//.test(photo.source)))) {
                    throw new Error('Photo source, author and supported reuse license required');
                }
                const filePath = path.resolve(path.dirname(manifestPath),photo.file);
                if ((await fs.stat(filePath)).size > images.MAX_FILE_BYTES) throw new Error('Photo exceeds upload limits');
                const hash = createHash('sha256').update(await fs.readFile(filePath)).digest('hex');
                if (hashes.has(hash)) throw new Error('Duplicate photo in manifest');
                hashes.add(hash);
                files.push({ path:filePath });
            }
            const request = { imageUpload:await images.createJob(), files };
            jobs.push({ request, credits:row });
            jobs.at(-1).paths = await images.prepare(request);
        }
        return jobs;
    } catch (error) {
        await Promise.all(jobs.map(job=>images.dispose(job.request,false)));
        throw error;
    }
}

async function catalog(connection) {
    const [countries] = await connection.query('SELECT id,code,currency FROM countries WHERE code IN (?) AND is_active=1',[Object.keys(countryCurrencies)]);
    const [cities] = await connection.query('SELECT id,country_id,name FROM cities WHERE country_id IN (?) ORDER BY name,id',[countries.map(country=>country.id)]);
    const [tree] = await connection.query('SELECT id,parent_id,system_key,slug,is_active FROM categories');
    const groups = [ ['device_brand','device_model','device_storage','device_color'], ['car_brand','car_model','car_year','car_mileage','car_fuel','car_gearbox'],
        ['property_type','property_area','property_rooms','property_floor','property_condition'] ];
    const uses = new Map();
    return entries.map(([code,slug,price,title,description,values],index) => {
        const country = countries.find(item=>item.code===code);
        const category = tree.find(item=>item.slug===slug && item.is_active && item.parent_id);
        if (!country || country.currency!==countryCurrencies[code] || !category) throw new Error('Catalog entry is unavailable: ' + code + '/' + slug);
        const available = cities.filter(city=>city.country_id===country.id);
        const preferred = available.filter(city=>cityNames[code].includes(city.name));
        const candidates = preferred.length ? preferred : available;
        const count = uses.get(code) || 0;
        uses.set(code,count+1);
        const city = candidates[count%candidates.length];
        if (!city) throw new Error('No existing cities for ' + code);
        const fields = attributes.fieldsFor(category.id,tree);
        const group = index<5?groups[0]:index<9?groups[1]:groups[2];
        const input = {attributes_form:'1',item_condition:'good'};
        if (index<5) input.attr_device_warranty='Нет';
        for (const [offset,value] of (values||[]).entries()) if(value!==null) input['attr_'+group[offset]]=String(value);
        return { code,countryId:country.id,cityId:city.id,categoryId:category.id,currency:country.currency,
            title:titlePrefix+title,description:listingNote[code]+'\n\n'+description,price,itemCondition:'good',
            attributes:attributes.listingValues(fields,input) };
    });
}

async function demoAccounts(connection) {
    const [rows] = await connection.query('SELECT id,email,status,role FROM users WHERE email IN (?) FOR UPDATE',[sellerEmails]);
    return rows;
}

async function reusableSellers(connection) {
    const accounts = await demoAccounts(connection);
    if (!args.includes('--reuse-sellers')) {
        if (accounts.length) throw new Error('Demo dataset already exists. Use --reuse-sellers with a cleaned receipt to restore it.');
        return [];
    }
    if (!process.env.DEMO_REUSE_RECEIPT) throw new Error('Set DEMO_REUSE_RECEIPT to the archived cleanup receipt');
    const archived = await fs.realpath(process.env.DEMO_REUSE_RECEIPT);
    const root = await fs.realpath(directory);
    const filename = path.basename(archived);
    const prefix = path.basename(receiptFile) + '.cleaned.';
    if (path.dirname(archived) !== root || !filename.startsWith(prefix) || !/^[0-9]+$/.test(filename.slice(prefix.length))) {
        throw new Error('Invalid archived cleanup receipt path');
    }
    const receipt = JSON.parse(await fs.readFile(archived,'utf8'));
    const ids = sellerEmails.map(email=>accounts.find(row=>row.email===email && row.status==='active' && row.role==='user')?.id);
    if (receipt.database!==database || ids.some(id=>!id) || JSON.stringify(ids)!==JSON.stringify(receipt.accounts)) {
        throw new Error('Archived receipt does not match the eight demo sellers');
    }
    const [rows] = await connection.query('SELECT id FROM listings WHERE user_id IN (?) LIMIT 1 FOR UPDATE',[ids]);
    if (rows.length) throw new Error('Demo sellers still have listings. No duplicate data were inserted.');
    return ids;
}

async function seed(jobs, adminId) {
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    return transaction(async connection => {
        const accountIds = await reusableSellers(connection);
        const [previousNotices] = accountIds.length ? await connection.query('SELECT id FROM notifications WHERE user_id IN (?)',[accountIds]) : [[]];
        const data = await catalog(connection);
        const [[admin]] = await connection.execute("SELECT id FROM users WHERE id=? AND status='active' AND role='admin' FOR UPDATE",[adminId]);
        if (!admin) throw new Error('An active moderation account is required');
        if (!accountIds.length) for (const [index,email] of sellerEmails.entries()) {
            const hash = await bcrypt.hash(randomBytes(32).toString('hex'),12);
            const [account] = await connection.execute(
                'INSERT INTO users(name,email,password_hash,notify_followed_sellers) VALUES (?,?,?,FALSE)',
                [sellers[index],email,hash]);
            accountIds.push(account.insertId);
        }
        const records = [];
        for (const [index,item] of data.entries()) {
            const userId = accountIds[index%accountIds.length];
            const job = jobs[index];
            const credits = job.credits.map(({author,source,license})=>author+' · '+license+' · '+source);
            const description = item.description+'\n\n📷 '+credits.join('\n');
            const id = await listings.createListing({...item,description,userId},connection);
            await listingImages.addImages(id,job.paths,0,connection);
            await images.publish(job.request);
            for (const image of job.paths) await images.validateForReview(image);
            const age = index%30;
            await connection.execute(
                'UPDATE listings SET created_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? DAY), published_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? DAY), expires_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? DAY), subscription_announcement_pending=FALSE WHERE id=?',
                [age,age,30-age,id]);
            if (!await listings.publishListing(id,userId,connection)) throw new Error('Could not submit demo for moderation');
            const key = randomUUID();
            await moderation.decideListing(adminId,id,1,'approve','EuroMarket demonstration dataset',key,true,{connection});
            records.push({ id,userId,title:item.title,key,photos:job.paths,credits:job.credits });
        }
        const [allNotices] = await connection.query('SELECT id,event_key FROM notifications WHERE user_id IN (?)',[accountIds]);
        const [priceHistory] = await connection.query(
            'SELECT id,listing_id FROM listing_price_history WHERE listing_id IN (?) ORDER BY id',
            [records.map(item=>item.id)]);
        const previousIds = new Set(previousNotices.map(row=>row.id));
        const notices = allNotices.filter(row=>!previousIds.has(row.id));
        const receipt = { database,accounts:accountIds,records,notices,priceHistory };
        // Write the exact ownership record before COMMIT, including the ambiguous-COMMIT case.
        await fs.writeFile(receiptFile,JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600});
        return receipt;
    });
}

async function ensureNoExternalReferences(connection, receipt) {
    const [references] = await connection.execute(`SELECT TABLE_NAME AS tab,COLUMN_NAME AS col,REFERENCED_TABLE_NAME AS owner
        FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_SCHEMA=DATABASE()
          AND REFERENCED_TABLE_NAME IN ('users','listings') AND REFERENCED_COLUMN_NAME='id'`);
    for (const { tab,col,owner } of references) {
        const allowed = owner==='users' ? (tab==='listings' && col==='user_id') || (tab==='notifications' && col==='user_id') :
            ['listing_attributes','listing_images','listing_price_history'].includes(tab) && col==='listing_id';
        if (allowed) continue;
        const ids = owner==='users'?receipt.accounts:receipt.records.map(record=>record.id);
        const [rows] = await connection.query('SELECT 1 FROM ?? WHERE ?? IN (?) LIMIT 1 FOR UPDATE',[tab,col,ids]);
        if (rows.length) throw new Error('Cleanup refused: other data reference demo rows ('+tab+')');
    }
}

async function clean() {
    const receipt = JSON.parse(await fs.readFile(receiptFile,'utf8'));
    if (receipt.database!==database || receipt.accounts.length!==8 || receipt.records.length!==30) throw new Error('Invalid seed receipt');
    const tasks = await transaction(async connection => {
        const accounts = await demoAccounts(connection);
        if (accounts.length!==8 || !sellerEmails.every((email,index)=>accounts.some(row=>row.email===email && row.id===receipt.accounts[index]))) {
            throw new Error('Demo account ownership mismatch');
        }
        const [records] = await connection.query('SELECT id,user_id,title FROM listings WHERE user_id IN (?) FOR UPDATE',[receipt.accounts]);
        if (records.length!==30 || !receipt.records.every(item=>item.title.startsWith(titlePrefix) &&
            records.some(row=>row.id===item.id && row.user_id===item.userId && row.title===item.title))) throw new Error('Demo listing ownership mismatch');
        await ensureNoExternalReferences(connection,receipt);
        const [notices] = await connection.query('SELECT id,event_key FROM notifications WHERE user_id IN (?) FOR UPDATE',[receipt.accounts]);
        if (notices.some(row=>!receipt.notices.some(item=>item.id===row.id && item.event_key===row.event_key))) throw new Error('Cleanup refused: independent notifications exist');
        const listingIds = receipt.records.map(item=>item.id);
        const [priceHistory] = await connection.query(
            'SELECT id,listing_id FROM listing_price_history WHERE listing_id IN (?) ORDER BY id FOR UPDATE',[listingIds]);
        if (JSON.stringify(priceHistory)!==JSON.stringify(receipt.priceHistory)) throw new Error('Cleanup refused: price history changed');
        const deletions = [];
        for (const item of receipt.records) {
            const current = (await listingImages.getImagesByListingId(item.id,connection)).map(row=>row.image_path);
            if (JSON.stringify(current)!==JSON.stringify(item.photos)) throw new Error('Demo photographs changed');
            for (const photo of current) deletions.push(await images.queueDeletion(photo));
            await connection.execute('DELETE FROM admin_logs WHERE target_id=? AND action_key=? AND action=?',[item.id,item.key,'listing_review_approve_v1']);
        }
        await connection.query('DELETE FROM listing_images WHERE listing_id IN (?)',[listingIds]);
        await connection.query('DELETE FROM listings WHERE id IN (?)',[listingIds]);
        await connection.query('DELETE FROM users WHERE id IN (?)',[receipt.accounts]);
        return deletions;
    });
    for (const task of tasks) await images.finishDeletion(task);
    await fs.rename(receiptFile,receiptFile+'.cleaned.'+Date.now());
    console.log('Demo rows removed:',receipt.records.length);
}

async function main() {
    if (!['euromarket','euromarket_test'].includes(database)) throw new Error('Unsupported database');
    if (database==='euromarket_test') await require('../tests/test-environment')();
    if (database==='euromarket' && (!args.includes('--confirm=euromarket') || process.env.DEMO_GUARD_DEPLOYED!=='yes')) {
        throw new Error('Production writes require --confirm=euromarket and a deployed demo purchase guard');
    }
    await require('../services/userFileLock')(run);
}

async function run() {
    const lock = await db.getConnection();
    try {
        const [[target]] = await lock.query('SELECT DATABASE() AS name');
        if (target.name!==database) throw new Error('Unexpected database');
        const [[gate]] = await lock.query('SELECT GET_LOCK(?,10) AS acquired',['euromarket-demo:'+database]);
        if (gate.acquired!==1) throw new Error('Another demo operation is in progress');
        if (args.includes('--clean')) {
            if (database==='euromarket' && !args.includes('--confirm-delete-demo-sellers')) {
                throw new Error('This cleanup mode deletes demo seller accounts. Explicit --confirm-delete-demo-sellers is required.');
            }
            if (database==='euromarket') console.log('Backup:',await backup());
            await clean();
            return;
        }
        const adminId = Number(process.env.DEMO_MODERATOR_ID);
        if (!Number.isSafeInteger(adminId) || adminId<1) throw new Error('Set DEMO_MODERATOR_ID');
        await reusableSellers(lock);
        await catalog(lock);
        try {
            await fs.access(receiptFile);
            throw new Error('Existing seed receipt');
        } catch (error) {
            if (error.code!=='ENOENT') throw error;
        }
        const jobs = await loadPhotos();
        try {
            if (database==='euromarket') console.log('Backup:',await checkedBackup());
            const result = await seed(jobs,adminId);
            console.log({ listings:result.records.length,sellers:result.accounts.length,photos:jobs.flatMap(job=>job.paths).length,receipt:receiptFile });
        } finally {
            await Promise.all(jobs.map(job=>images.dispose(job.request,false)));
        }
    } finally {
        await lock.query('SELECT RELEASE_LOCK(?)',['euromarket-demo:'+database]).catch(()=>{});
        lock.release();
    }
}

main().catch(error=>{ console.error(error.code || error.message); process.exitCode=1; }).finally(()=>db.end());

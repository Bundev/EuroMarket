const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createHash } = require('node:crypto');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { Session } = require('node:inspector/promises');
const path = require('node:path');
const { monitorEventLoopDelay, PerformanceObserver } = require('node:perf_hooks');
const { channel } = require('node:diagnostics_channel');
const { getHeapSpaceStatistics } = require('node:v8');
const { mkdtemp, readFile, rmdir, unlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const express = require('express');
const session = require('express-session');

const context = new AsyncLocalStorage();
const percentile = (values, p) => values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*p)-1] || 0;
const average = values => values.reduce((sum,value)=>sum+value,0)/values.length;
const round = value => Math.round(value*10)/10;

async function backgroundClient(origin, scenarios, options) {
    const directory=await mkdtemp(path.join(tmpdir(),'avizo-load-client-'));
    const output=path.join(directory,'report.json');
    let child;
    try {
        child=fork(path.join(__dirname,'benchmark-performance-client.js'),[],{execArgv:[]});
        await new Promise((resolve,reject)=>{
            child.once('error',reject);
            child.once('close',(code,signal)=>{
                if(code===0)resolve();
                else reject(new Error('Load client failed: '+(signal || code)));
            });
            child.send({origin,scenarios,output,...options},error=>{if(error)reject(error);});
        });
        const report=JSON.parse(await readFile(output,'utf8'));
        assert.ok(report.elapsed>=options.duration,'Load client stopped before the requested duration');
        assert.ok(Object.values(report.stats).some(row=>row.count>0),'Load client sent no requests');
        return report;
    } finally {
        if(child && child.exitCode===null && child.signalCode===null) child.kill();
        await unlink(output).catch(error=>{if(error.code!=='ENOENT')throw error;});
        await rmdir(directory);
    }
}
const databaseCounters = new Set(['Threads_running','Threads_connected','Created_tmp_tables','Created_tmp_disk_tables',
    'Sort_merge_passes','Sort_rows','Innodb_row_lock_waits','Innodb_row_lock_time','Innodb_buffer_pool_bytes_data',
    'Innodb_buffer_pool_read_requests','Innodb_buffer_pool_reads','Innodb_data_read','Innodb_data_written',
    'Innodb_data_reads','Innodb_data_writes','Max_used_connections','Memory_used','Max_memory_used','Questions']);
async function databaseStatus(db) {
    const [rows]=await db.query('SHOW GLOBAL STATUS');
    return Object.fromEntries(rows.filter(row=>databaseCounters.has(row.Variable_name))
        .map(row=>[row.Variable_name,Number(row.Value)]));
}

async function run() {
    await require('../tests/test-environment')();
    const backgroundEnabled=process.env.PERF_BACKGROUND==='1';
    const external=process.env.PERF_EXTERNAL==='1';
    if(external && process.env.PERF_ANALYTICS==='1') process.env.ANALYTICS_TEST_TRACKING='1';
    if(backgroundEnabled) {
        assert.ok(process.env.DB_BACKUP_DIR,'Bench backups require isolated storage');
        for(const key of Object.keys(process.env)) if(key.startsWith('DB_BACKUP_DRIVE_'))delete process.env[key];
        assert.ok(require('../config/windowsBackups')({cli:true}),'Isolated backup storage verification failed');
    }
    if(process.env.PERF_MONITOR_OFF==='1') {
        const metrics=require('../services/performanceMetrics');
        metrics.start=()=>{};
        metrics.http=(req,res,next)=>next();
        metrics.observePool=()=>{};
    }
    if(external) {
        const modulePath=require.resolve('../services/logError');
        const logError=require(modulePath);
        require.cache[modulePath].exports=(label,error,detail)=>{
            logError(label,error,detail);
            if(error?.stack) console.error(error.name,error.code || 'NO_CODE',...String(error.stack).split(/\r?\n/).filter(line=>/^\s+at /.test(line)).slice(0,5));
        };
    }
    const db = require('../config/db');
    const workers=[];
    let server, background, sessionStore, heapProfile;
    const pool=db.pool;
    let poolWait, sqlRun, gc, admission;
    const loadTelemetry=require('../services/performanceMetrics');
    const checkPressure=loadTelemetry.underPressure;
    if (external) loadTelemetry.underPressure=()=>{
        const pressured=checkPressure();
        if (pressured && admission) {
            const pools=loadTelemetry.poolStatus().filter(pool=>['application','sessions'].includes(pool.name) &&
                pool.queueLimit && pool.queued>=Math.ceil(pool.queueLimit*.75));
            for (const {name,queued,queueLimit} of pools) {
                const entry=admission[name] ??= {count:0,minQueued:queued,maxQueued:queued,queueLimit};
                entry.count++;
                entry.minQueued=Math.min(entry.minQueued,queued);
                entry.maxQueued=Math.max(entry.maxQueued,queued);
            }
        }
        return pressured;
    };
    const timing=channel('avizo.sql.timing');
    function sampled(stats,elapsed) {
        stats.count++;
        stats.sum+=elapsed;
        const i=stats.count<=4000?stats.count-1:Math.floor(Math.random()*stats.count);
        if(i<4000)stats.samples[i]=elapsed;
    }
    const recordTiming=({stage,elapsed})=>{
        if(sqlRun && stage==='command')sampled(sqlRun,elapsed);
    };
    const gcObserver=new PerformanceObserver(entries=>{
        if(!gc)return;
        for(const entry of entries.getEntries())sampled(gc,entry.duration);
    });
    if(external) {
        timing.subscribe(recordTiming);
        gcObserver.observe({entryTypes:['gc']});
    }
    const get=pool.getConnection.bind(pool);
    pool.getConnection=function(callback){
        const stats=poolWait, start=performance.now();
        const queued=pool._allConnections.length>=pool.config.connectionLimit && pool._freeConnections.length===0;
        return get((error,connection)=>{
            if(stats && !error){
                const elapsed=performance.now()-start;
                stats.acquires++;
                if(queued)stats.queued++;
                const index=stats.acquires<=4000?stats.acquires-1:Math.floor(Math.random()*stats.acquires);
                if(index<4000)stats.samples[index]=elapsed;
            }
            callback(error,connection);
        });
    };
    try {
        const [[target]] = await db.query('SELECT DATABASE() AS name');
        assert.equal(target.name,'euromarket_test');
        const [[empty]] = await db.query('SELECT COUNT(*) AS n FROM listings');
        assert.equal(Number(empty.n),0,'Benchmark requires a fresh isolated schema');
        const cutoff = Number(process.env.PERF_MIGRATION_VERSION || 50);
        await require('../tests/apply-migrations')(db,undefined,{through:cutoff});
        const [countries] = await db.query('SELECT id,currency,code FROM countries WHERE is_active=1 ORDER BY code');
        const [categories] = await db.query('SELECT id,slug FROM categories WHERE is_active=1 AND parent_id IS NULL ORDER BY id LIMIT 6');
        assert.ok(countries.length && categories.length);
        const [seller] = await db.execute("INSERT INTO users(name,email,password_hash,email_verified_at) VALUES ('Fixture Seller','bench-seller@example.invalid','fixture',UTC_TIMESTAMP())");
        const [buyer] = await db.execute("INSERT INTO users(name,email,password_hash,email_verified_at) VALUES ('Fixture Buyer','bench-buyer@example.invalid','fixture',UTC_TIMESTAMP())");
        const [admin] = await db.execute("INSERT INTO users(name,email,password_hash,role,email_verified_at) VALUES ('Fixture Admin','bench-admin@example.invalid','fixture','admin',UTC_TIMESTAMP())");
        if(backgroundEnabled)background=await require('./benchmark-performance-background')({id:admin.insertId,name:'Fixture Admin'});
        const keys = new Map();
        for (const method of ['query','execute']) {
            const original = db[method].bind(db);
            db[method] = async function(sql, params, ...rest) {
                const request = context.getStore();
                if (!request) return original(sql, params, ...rest);
                const start = performance.now();
                try { return await original(sql, params, ...rest); }
                finally {
                    request.sql++;
                    if (typeof sql === 'string') {
                        const fingerprint = createHash('sha256').update(sql.replace(/\s+/g,' ').trim()).digest('hex').slice(0,12);
                        if (!keys.has(fingerprint) && keys.size < 1200) keys.set(fingerprint,{sql,params,hits:0,ms:0,max:0});
                        const entry = keys.get(fingerprint);
                        if (entry) {
                            const elapsed = performance.now()-start;
                            entry.hits++;
                            entry.ms += elapsed;
                            entry.max = Math.max(entry.max,elapsed);
                        }
                    }
                }
            };
        }
        const time = new Map();
        let phaseStats;
        let renderStats;
        const listingStages={};
        if(external) {
            const watches=[
                ['../models/listing.model','getListingById'],['../models/listingImage.model','getImagesByListingId'],
                ['../models/listingAttributes.model','load'],['../models/review.model','ratingFor'],
                ['../models/listingDelivery.model','load'],['../models/marketplaceTools.model','prices','priceReductions','priceAlert'],
                ['../models/translations.model','listingText','listingLanguages'],['../services/siteAds','slot'],
                ['../models/recommendation.model']
            ];
            for(const [name,...methods] of watches) {
                const file=require.resolve(name);
                const source=require(file);
                function measureStage(original,method) {
                    return async function (...args) {
                        if(!context.getStore()?.listing)return original.apply(this,args);
                        const start=performance.now();
                        try{return await original.apply(this,args);}
                        finally{
                            const stat=listingStages[name.split('/').at(-1)+'.'+method] ??= {count:0,ms:0,samples:[]};
                            stat.count++;
                            const elapsed=performance.now()-start;
                            stat.ms+=elapsed;
                            const idx=stat.count<=1000?stat.count-1:Math.floor(Math.random()*stat.count);
                            if(idx<1000)stat.samples[idx]=elapsed;
                        }
                    };
                }
                if(methods.length) for(const method of methods)source[method]=measureStage(source[method],method);
                else require.cache[file].exports=measureStage(source,'similar');
            }
        }
        const app = express();
        const databaseSessions=process.env.PERF_SESSION_STORE==='mariadb';
        const sessions=databaseSessions?require('../config/session'):session({secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false});
        const sessionOperations={get:0,set:0,touch:0,destroy:0};
        if(databaseSessions){
            sessionStore=sessions.store;
            await sessionStore.onReady();
            for(const name of Object.keys(sessionOperations)){
                const original=sessionStore[name].bind(sessionStore);
                sessionStore[name]=(...args)=>{
                    sessionOperations[name]++;
                    return original(...args);
                };
            }
        }
        const count=Number(process.env.PERF_HTTP_WORKERS || 1);
        assert.ok([1,2,4].includes(count) && (count===1 || external && databaseSessions));
        const workerOrigins=[];
        if(count>1){
            for(let i=0;i<count;i++){
                const total=Number(process.env.DB_POOL_SIZE || 10);
                const budget=Math.floor(total/count)+(i<total%count?1:0);
                const sessionBudget=Math.floor(4/count);
                const worker=fork(path.join(__dirname,'benchmark-performance-server.js'),[],{
                    execArgv:[],env:{...process.env,DB_POOL_SIZE:String(budget),DB_SESSION_POOL_SIZE:String(sessionBudget)}
                });
                workers.push(worker);
                const [message]=await once(worker,'message',{signal:AbortSignal.timeout(20000)});
                workerOrigins.push(message.origin);
            }
        }
        if(process.env.PERF_MESSAGE_SECURITY==='1')app.get('/fixture/chat/:index',sessions,(req,res)=>{
            const user=app.locals.benchmarkChatUsers?.[Number(req.params.index)];
            if(!user)return res.sendStatus(404);
            req.session.user={id:user.id,role:'user'};
            req.session.favoritesCsrfToken=require('node:crypto').randomBytes(32).toString('hex');
            res.json({csrf:req.session.favoritesCsrfToken});
        });
        app.get('/fixture/:role',sessions,(req,res)=>{req.session.user={id:req.params.role==='admin'?admin.insertId:buyer.insertId};res.sendStatus(204);});
        app.use((req,res,next)=>{
            const entry={sql:0,listing:req.path.startsWith('/listing/')};
            const start = performance.now();
            res.once('finish',()=>{
                const id=req.get('x-perf-id');
                const row=phaseStats && phaseStats[Number(id)%phaseStats.length];
                const elapsed=performance.now()-start;
                if (row) {
                    row.count++;
                    row.sql+=entry.sql;
                    const index=row.count<=4000?row.count-1:Math.floor(Math.random()*row.count);
                    if(index<4000)row.samples[index]=elapsed;
                } else if (id!==undefined) time.set(id,{sql:entry.sql,server:elapsed});
            });
            context.run(entry,next);
        });
        const targetApp=require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},sessionMiddleware:sessions});
        if (process.env.PERF_VIEW_CACHE==='1') targetApp.enable('view cache');
        const renders=targetApp.engines['.ejs'] || require('ejs').__express;
        if (external) targetApp.engine('ejs',(filename,options,callback)=>{
            const started=performance.now();
            renders(filename,options,(error,html)=>{
                if (renderStats) {
                    const view=path.basename(filename);
                    const entry=renderStats[view] ??= {count:0,ms:0};
                    entry.count++;
                    entry.ms+=performance.now()-started;
                }
                callback(error,html);
            });
        });
        app.use(targetApp);
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        const origin='http://127.0.0.1:'+server.address().port;
        const origins=workerOrigins.length?workerOrigins:[origin];
        const cookies={};
        for (const role of ['buyer','admin']) cookies[role]=(await fetch(origin+'/fixture/'+role)).headers.get('set-cookie').split(';')[0];
        const [country]=countries, [category]=categories;
        const scenarios=[
            ['home','/?country='+country.code,''],
            ['search','/search?search=bench-laptop&country=all',''],
            ['category','/category/'+category.slug+'?country=all',''],
            ['listing','/listings/1',''],
            ['profile','/profile',cookies.buyer],
            ['poll','/api/messages/unread',cookies.buyer],
            ['admin','/admin',cookies.admin]
        ];
        if(external) scenarios.push(['search-deep','/search?search=bench-laptop&country=all&page=200','']);
        let requestId=0;
        let guestCookies=[];
        async function measure([name,path,cookie],host=origin) {
            const id=String(++requestId);
            const start=performance.now();
            const response=await fetch(host+path,{redirect:'manual',headers:{Cookie:cookie,Referer:host+'/','x-perf-id':id,'Accept-Language':'uk','User-Agent':'Mozilla/5.0 AVIZO benchmark'}});
            const ttfb=performance.now()-start;
            const content=await response.arrayBuffer();
            const trace=time.get(id);
            time.delete(id);
            return {name,status:response.status,ttfb,total:performance.now()-start,bytes:content.byteLength,...trace};
        }
        const matrix=[];
        let previous=0;
        const stocks=external?[100000]:[1000,10000,100000];
        for(const stock of stocks) {
            const selector=(rows,column)=>'CASE MOD(seq,'+rows.length+') '+rows.map((item,index)=>'WHEN '+index+' THEN '+db.escape(item[column])).join(' ')+' END';
            await db.query(`INSERT INTO listings(user_id,category_id,country_id,title,description,price,currency,status,created_at,published_at,bumped_at)
                SELECT ?,${selector(categories,'id')},${selector(countries,'id')},
                CONCAT(IF(MOD(seq,7)=0,'bench-laptop ','bench-phone '),seq+?),'Synthetic performance listing',MOD(seq,4000)+1,
                ${selector(countries,'currency')},IF(MOD(seq,11)=0,'draft','active'),
                CURRENT_TIMESTAMP-INTERVAL MOD(seq,85) DAY,IF(MOD(seq,11)=0,NULL,CURRENT_TIMESTAMP-INTERVAL MOD(seq,85) DAY),
                IF(MOD(seq,23)=0,UTC_TIMESTAMP(3)-INTERVAL MOD(seq,15) HOUR,NULL)
                FROM seq_1_to_${stock-previous}`,[seller.insertId,previous]);
            previous=stock;
            await db.query('ANALYZE TABLE listings');
            if(process.env.PERF_MARKET_DEMAND==='1'){
                await require('./benchmark-market-demand').benchmark({db,origin,stock});
                return;
            }
            if(process.env.PERF_TRANSLATION==='1'){
                await require('./benchmark-listing-translation').benchmark({db,origin,stock,actor:admin.insertId});
                return;
            }
            if (process.env.PERF_SEO_COMPARE==='1' || process.env.PERF_SEO_FULL==='1' || process.env.PERF_SEO_CHECK==='1') {
                const sitemap=require('../routes/seo.routes');
                const config=await require('../services/seoSettings').snapshot({fresh:true});
                const market=await require('../services/marketSettings').read();
                const siteOrigin='https://market.example.invalid';
                assert.ok(market.public.includes('uk'));
                await db.execute(`INSERT INTO listing_translations(listing_id,locale,source_locale,title,description,status,source_hash)
                    SELECT id,'uk','en',CONCAT('Тестове оголошення ',id),'Синтетичний опис для тестування SEO','ready',
                        SHA2(CONCAT(OCTET_LENGTH(title),':',title,description),256)
                    FROM listings WHERE user_id=? AND status='active'`,[seller.insertId]);
                if(process.env.PERF_SEO_COMPARE==='1'){
                    await require('./benchmark-regional-seo').benchmark({db,targetApp,fixtureApp:app,siteOrigin,origin,stock,actor:admin.insertId,buyer:buyer.insertId,background});
                    return;
                }
                if(process.env.PERF_SEO_FULL==='1') {
                    const {runFullSeoBenchmark}=require('./benchmark-seo-audit');
                    await runFullSeoBenchmark({db,targetApp,siteOrigin,origin,stock,actor:admin.insertId});
                    return;
                }
                const inventoryStart=performance.now();
                const urls=await sitemap.inventory(siteOrigin,config,market);
                const inventoryMs=round(performance.now()-inventoryStart);
                assert.ok(urls.listingUrls.length>0 && urls.count>=urls.candidates);
                await sitemap.primeIndex(siteOrigin,urls.listingChunks);
                const mapResponse=await fetch(origin+'/sitemap.xml');
                assert.equal(mapResponse.status,200);
                const xml=await mapResponse.text();
                assert.match(xml,/<sitemapindex\b/);
                const auditStart=performance.now();
                const report=await require('../services/seoAudit').audit(targetApp,siteOrigin,config,market,urls);
                assert.ok(report.checked>0 && report.checked<=120);
                const result={stock,candidates:urls.candidates,urls:urls.count,inventoryMs,auditMs:round(performance.now()-auditStart),
                    checked:report.checked,indexable:report.indexable,noindex:report.noindex,findings:report.totals,rootBytes:Buffer.byteLength(xml)};
                await writeFile(process.env.PERF_OUTPUT,JSON.stringify(result,null,2));
                console.log(JSON.stringify(result));
                return;
            }
            if (stock === stocks[0]) {
                const listing = scenarios.find(([name])=>name==='listing');
                const canonical = await fetch(origin+listing[1],{redirect:'manual'});
                await canonical.arrayBuffer();
                assert.equal(canonical.status,301,'Listing fixture requires a canonical URL');
                const url = new URL(canonical.headers.get('location'),origin);
                assert.equal(url.origin,origin);
                listing[1] = url.pathname+url.search;
            }
            for(const host of new Set([origin,...origins])){
                for(const scenario of scenarios){
                    const status=(await measure(scenario,host)).status;
                    assert.equal(status,200,scenario[0]+' must render the page instead of redirecting');
                }
            }
            const selected=process.env.PERF_LEVELS;
            const levels=selected?selected.split(',').map(Number):[10,50,100];
            assert.ok(levels.length && levels.every(vus=>[10,50,100,200].includes(vus)));
            if(external && process.env.PERF_HEAP_SAMPLE==='1'){
                heapProfile=new Session();
                heapProfile.connect();
                await heapProfile.post('HeapProfiler.startSampling',{samplingInterval:524288});
            }
            const recoveryIndex=levels.length;
            if (external && process.env.PERF_RECOVERY==='1') levels.push(10);
            for (const [idx,vus] of levels.entries()) {
                const recovery=idx===recoveryIndex;
                if(recovery)await new Promise(resolve=>setTimeout(resolve,30000));
                const duration=Number(recovery?'30':process.env['PERF_SECONDS_'+vus]||0)*1000;
                const before=external?await databaseStatus(db):null;
                const profile=external && vus===100 && process.env.PERF_CPU_PROFILE ? new Session() : null;
                if (profile) {
                    profile.connect();
                    await profile.post('Profiler.enable');
                    await profile.post('Profiler.start');
                }
                const priorSessionOperations={...sessionOperations};
                const startedAt=new Date().toISOString();
                const start=performance.now(), cpu=process.cpuUsage(), loop=monitorEventLoopDelay({resolution:20});
                loop.enable();
                for(const worker of workers)worker.send('phase');
                let assigned=0;
                const samples=[];
                const jobs=Math.max(70,vus*2);
                let externalData;
                const memory=[];
                let sampler;
                if (external) {
                    phaseStats=scenarios.map(()=>({count:0,sql:0,samples:[]}));
                    renderStats={};
                    poolWait={acquires:0,queued:0,samples:[]};
                    admission={};
                    sqlRun={count:0,sum:0,samples:[]};
                    gc={count:0,sum:0,samples:[]};
                    const sampleMemory=()=>{
                        const usage=process.memoryUsage();
                        const spaces=getHeapSpaceStatistics();
                        memory.push({seconds:round((performance.now()-start)/1000),
                            rssMiB:round(usage.rss/1048576),heapMiB:round(usage.heapUsed/1048576),
                            heapTotalMiB:round(usage.heapTotal/1048576),externalMiB:round(usage.external/1048576),
                            oldMiB:round(spaces.filter(space=>['old_space','large_object_space'].includes(space.space_name))
                                .reduce((total,space)=>total+space.space_used_size,0)/1048576),
                            pools:require('../services/performanceMetrics').poolStatus().map(({name,busy,idle,queued})=>({name,busy,idle,queued}))});
                    };
                    sampleMemory();
                    sampler=setInterval(sampleMemory,10000);
                    let backgroundTimer, operation;
                    if(background && !recovery) backgroundTimer=setTimeout(()=>{
                        operation=background.run().then(value=>({ok:true,...value}),error=>({ok:false,error:error.key||error.code||error.message}));
                    },Math.max(1000,duration/3));
                    try { externalData=await backgroundClient(origins,scenarios,{vus,duration,requests:jobs,reuseGuest:databaseSessions,guestCookies}); }
                    finally { clearInterval(sampler); clearTimeout(backgroundTimer); }
                    sampleMemory();
                    if(operation)externalData.background=await operation;
                } else await Promise.all(Array.from({length:vus},async()=>{
                    while(assigned<jobs) samples.push(await measure(scenarios[assigned++%scenarios.length]));
                }));
                loop.disable();
                const elapsed=performance.now()-start;
                const used=process.cpuUsage(cpu);
                const row={stock,vus,requests:samples.length,rps:round(samples.length*1000/elapsed),
                    cpuPercent:round((used.user+used.system)/1000/elapsed*100),rssMiB:round(process.memoryUsage().rss/1048576),
                    loopP95Ms:round(loop.percentile(95)/1e6),errors:samples.filter(sample=>sample.status>=400).length,
                    routes:Object.fromEntries(scenarios.map(([name])=>{
                        const list=samples.filter(sample=>sample.name===name);
                        return [name,{ttfb:round(percentile(list.map(x=>x.ttfb),.95)),http:round(percentile(list.map(x=>x.total),.95)),
                            server:round(percentile(list.map(x=>x.server),.95)),sql:round(average(list.map(x=>x.sql))),bytes:Math.round(average(list.map(x=>x.bytes)))}];
                    }))};
                if (external) {
                    const stats=externalData.stats;
                    const after=await databaseStatus(db);
                    row.requests=Object.values(stats).reduce((a,b)=>a+b.count,0);
                    row.errors=Object.values(stats).reduce((a,b)=>a+b.errors,0);
                    row.errorsByRoute=Object.fromEntries(Object.entries(stats).filter(([,v])=>v.errors).map(([k,v])=>[k,v.errorsByStatus]));
                    row.rps=round(row.requests*1000/externalData.elapsed);
                    row.successRps=round((row.requests-row.errors)*1000/externalData.elapsed);
                    row.loadClient=externalData.client;
                    for(const [i,cookie] of Object.entries(externalData.guestCookies || {}))if(cookie)guestCookies[i]=cookie;
                    row.startedAt=startedAt;
                    row.elapsedSeconds=round(elapsed/1000);
                    row.memory=memory;
                    row.maxMonitoringGapSeconds=round(Math.max(0,...memory.slice(1).map((point,i)=>point.seconds-memory[i].seconds)));
                    row.renders=renderStats;
                    row.pressureAtAdmission=admission;
                    admission=null;
                    row.database={before,after};
                    row.pool={acquires:poolWait.acquires,queued:poolWait.queued,
                        p50Ms:round(percentile(poolWait.samples,.5)),p95Ms:round(percentile(poolWait.samples,.95)),
                        p99Ms:round(percentile(poolWait.samples,.99))};
                    const describe=stat=>({count:stat.count,totalMs:round(stat.sum),p95Ms:round(percentile(stat.samples,.95))});
                    row.sqlCommand=describe(sqlRun);
                    row.gc=describe(gc);
                    row.clientFailures=Object.fromEntries(Object.entries(stats).filter(([,v])=>v.failures && Object.keys(v.failures).length).map(([k,v])=>[k,v.failures]));
                    sqlRun=null;
                    gc=null;
                    const telemetry=require('../services/performanceMetrics');
                    row.cache=require('../services/publicCache').stats();
                    if (workers.length) row.httpProcesses=await Promise.all(workers.map(async worker=>{
                        const sample=once(worker,'message',{signal:AbortSignal.timeout(15000)});
                        worker.send('stats');
                        const [{stats,phase}]=await sample;
                        return {pid:stats.pid,resources:stats.resources,phase,pools:stats.pools,http:stats.http,
                            sqlWait:stats.sqlWait,sqlRun:stats.sqlRun,closed:stats.closed,cache:stats.cache};
                    }));
                    else if(telemetry.poolStatus){
                        row.httpProcesses=[{pid:process.pid,resources:telemetry.report('15m').resources,pools:telemetry.poolStatus()}];
                    }
                    if (databaseSessions) {
                        const [[sessionCount]]=await db.query('SELECT COUNT(*) AS n FROM sessions');
                        row.sessionCount=Number(sessionCount.n);
                        if(!workers.length)row.sessionOperations=Object.fromEntries(Object.entries(sessionOperations)
                            .map(([name,count])=>[name,count-priorSessionOperations[name]]));
                    }
                    row.background=externalData.background;
                    if(heapProfile){
                        const {profile:{head}}=await heapProfile.post('HeapProfiler.getSamplingProfile');
                        const allocations=new Map();
                        const pending=[head];
                        while(pending.length){
                            const item=pending.pop();
                            pending.push(...item.children);
                            if(!item.selfSize)continue;
                            const {url,functionName}=item.callFrame;
                            const key=path.basename(url)+':'+(functionName||'(anonymous)');
                            allocations.set(key,(allocations.get(key)||0)+item.selfSize);
                        }
                        row.heapSamples=[...allocations].sort((a,b)=>b[1]-a[1]).slice(0,12)
                            .map(([location,bytes])=>({location,estimatedMiB:round(bytes/1048576)}));
                    }
                    if(recovery)row.recovery=true;
                    poolWait=null;
                    scenarios.forEach(([name],idx)=>{
                        const {samples:list}=stats[name];
                        const trace=phaseStats[idx];
                        row.routes[name]={ttfb:round(percentile(list.map(x=>x.ttfb),.95)),http:round(percentile(list.map(x=>x.total),.95)),
                            successfulHttp:round(percentile(list.filter(x=>x.status===200).map(x=>x.total),.95)),
                            server:round(percentile(trace.samples,.95)),sql:round(trace.sql/(trace.count||1)),
                            bytes:Math.round(average(list.map(x=>x.bytes)))};
                    });
                    phaseStats=null;
                    renderStats=null;
                }
                if(profile) {
                    const {profile:data}=await profile.post('Profiler.stop');
                    profile.disconnect();
                    await writeFile(process.env.PERF_CPU_PROFILE,JSON.stringify(data));
                }
                matrix.push(row);
                console.log(JSON.stringify({stock,vus,rps:row.rps,rssMiB:row.rssMiB,errors:row.errors}));
                if(external && process.env.PERF_PROGRESS) await writeFile(process.env.PERF_PROGRESS,JSON.stringify({matrix},null,2));
                if (external && process.env.PERF_REQUIRE_CONTINUOUS==='1' && row.maxMonitoringGapSeconds>30) {
                    throw new Error('Endurance test interrupted: monitoring gap of '+row.maxMonitoringGapSeconds+' seconds');
                }
            }
        }
        const ranking=[...keys.entries()].sort((a,b)=>b[1].ms-a[1].ms);
        const topSql=ranking.slice(0,20).map(([fingerprint,item])=>({fingerprint,hits:item.hits,
            totalMs:round(item.ms),meanMs:round(item.ms/item.hits),sample:item.sql.replace(/\s+/g,' ').trim().slice(0,190)}));
        const plans=[];
        for(const [fingerprint,item] of ranking.filter(([,item])=>/^\s*(?:SELECT|WITH)\b/i.test(item.sql)).slice(0,20)) {
            try {
                const [plan]=await db.query('EXPLAIN '+item.sql,item.params);
                let actualMs;
                if(process.env.PERF_ANALYZE==='1') {
                    const [[execution]]=await db.query('ANALYZE FORMAT=JSON '+item.sql,item.params);
                    const details=JSON.parse(Object.values(execution)[0]);
                    actualMs=round(details.query_block?.r_total_time_ms || 0);
                }
                plans.push({fingerprint,hits:item.hits,mean:round(item.ms/item.hits),max:round(item.max),actualMs,
                    sample:item.sql.replace(/\s+/g,' ').trim().slice(0,190),plan:plan.map(({table,type,key,rows,Extra})=>({table,type,key,rows,Extra}))});
            } catch { /* A non-explainable instrumentation entry is not needed in the report. */ }
        }
        const variables=['innodb_buffer_pool_size','tmp_table_size','max_heap_table_size','sort_buffer_size','max_connections','thread_handling','performance_schema'];
        const [limits]=external?await db.query('SHOW GLOBAL VARIABLES WHERE Variable_name IN (?)',[variables]):[[]];
        const listingSteps=Object.fromEntries(Object.entries(listingStages).map(([name,x])=>[name,
            { count:x.count,mean:round(x.ms/x.count),p95:round(percentile(x.samples,.95)) }]));
        const [indexes]=await db.query('SHOW INDEX FROM listings');
        const [photoIndexes]=await db.query('SHOW INDEX FROM listing_images');
        const [[analytics]]=external && process.env.PERF_ANALYTICS==='1'
            ? await db.query('SELECT (SELECT COUNT(*) FROM site_page_views) AS pageViews,(SELECT COUNT(*) FROM site_visits) AS visits')
            : [[null]];
        if(analytics)assert.ok(Number(analytics.pageViews)>0,'Tracking must produce test page views');
        await writeFile(process.env.PERF_OUTPUT || 'benchmark-performance.json',JSON.stringify({matrix,topSql,plans,analytics,listingSteps,mariaLimits:Object.fromEntries(limits.map(row=>[row.Variable_name,row.Value])),photoIndexes:photoIndexes.map(row=>row.Key_name),
            indexes:indexes.map(({Key_name,Column_name,Seq_in_index})=>[Key_name,Column_name,Seq_in_index])},null,2));
    } finally {
        if(heapProfile)heapProfile.disconnect();
        if(external){
            loadTelemetry.underPressure=checkPressure;
            timing.unsubscribe(recordTiming);
            gcObserver.disconnect();
        }
        if(background)await background.stop();
        for(const worker of workers){
            if(worker.connected){
                const exited=once(worker,'exit',{signal:AbortSignal.timeout(15000)});
                worker.send('stop');
                try { await exited; } catch { worker.kill(); }
            }
        }
        if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
        if(sessionStore)await sessionStore.close();
        await db.end();
    }
}
run().catch(error=>{console.error(error.code || error.name,error.message);process.exitCode=1;});

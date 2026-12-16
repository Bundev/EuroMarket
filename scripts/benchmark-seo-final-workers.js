const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');

module.exports=async function prepare({db,siteOrigin,actor,backup}){
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    assert.equal(process.env.NODE_ENV,'test');
    const engines=require('../services/searchEngineIntegrations');
    const translations=require('../services/listingTranslationQueue');
    const market=require('../models/marketDemand.model');
    const metrics=require('../services/performanceMetrics');
    const fraud=process.env.PERF_ANTI_FRAUD==='1'?require('../services/antiFraud'):null;
    const fraudBatches=[];
    const security=process.env.PERF_ACCOUNT_SECURITY==='1'?require('../services/accountSecurity'):null;
    let securityMail=0;
    const provider=require('../services/translationProviders').find('mock');
    const originalTranslate=provider.translate;
    const counts={translations:0,indexNowBatches:0,indexNowUrls:0,googleCalls:0,bingCalls:0,searchJobs:0,pressureChecks:0,aggregateRuns:0};
    const json=value=>new Response(JSON.stringify(value));
    const mocks={
        google:{config:{property:'sc-domain:market.example.invalid',token:'test-only',canSubmit:false},
            transport:async(url)=>{
                counts.googleCalls++;
                const pathname=new URL(url).pathname;
                assert.equal(new URL(url).hostname,'www.googleapis.com');
                return json(pathname.endsWith('/query')?{rows:[]}:pathname.endsWith('/sitemaps')?{sitemap:[]}:{permissionLevel:'siteFullUser'});
            }},
        bing:{config:{key:'test-only'},transport:async url=>{
            counts.bingCalls++;
            assert.equal(new URL(url).hostname,'ssl.bing.com');
            return json({d:url.includes('/GetUserSites')?[{Url:siteOrigin+'/',IsVerified:true}]:[]});
        }},
        indexnow:{key:'benchmark-indexnow-test',transport:async(url,request)=>{
            assert.equal(url,'https://api.indexnow.org/indexnow');
            const data=JSON.parse(request.body);
            assert.ok(data.urlList.every(url=>url.startsWith(siteOrigin+'/')));
            counts.indexNowBatches++;
            counts.indexNowUrls+=data.urlList.length;
            return new Response(null,{status:202});
        }}
    };
    const [sample]=await db.query("SELECT id FROM listings WHERE status='active' ORDER BY id LIMIT 90");
    const oldTranslatePolicy=await translations.policy();
    assert.equal(Boolean(oldTranslatePolicy?.enabled),false);
    await translations.savePolicy(actor,{enabled:'1',provider:'mock',languages:'de',chars_per_day:'100000',requests_per_day:'200',
        chars_per_month:'100000',requests_per_month:'200',budget_day_micros:'0',budget_month_micros:'0'},randomUUID());
    await db.query("UPDATE seo_engine_settings SET enabled=1 WHERE provider IN ('google','bing','indexnow')");
    provider.translate=async value=>{await delay(130);return originalTranslate(value);};
    let inFlight,step=0,stopping=false;
    let loop;
    async function iteration(){
        if(stopping)return;
        if(metrics.poolStatus().some(pool=>pool.queued>0))counts.pressureChecks++;
        const search=async()=>{if(await engines.tick(siteOrigin,{mocks,schedule:false}))counts.searchJobs++;};
        const translate=async()=>{if(await translations.tick())counts.translations++;};
        if(security)await security.tick({brand:{name:'Benchmark fixture'},mock:async()=>{securityMail++;}});
        if(!fraud){await search();await translate();return;}
        await Promise.all([search(),translate(),(async()=>{
            const begin=performance.now();
            const processed=await fraud.tick();
            if(processed)fraudBatches.push({processed,ms:Math.round(performance.now()-begin)});
        })()]);
    }
    function start(){
        loop=setInterval(()=>{
            if(!inFlight)inFlight=iteration().catch(error=>{counts.workerError=error.code||error.name;}).finally(()=>{inFlight=null;});
        },700).unref();
    }
    async function seed(){
        const rows=sample.slice(step*30,++step*30);
        if(rows.length)await db.query("UPDATE listings SET price=price+1,description='Selling the used monitor with the original box' WHERE id IN (?)",
            [rows.map(row=>row.id)]);
        for(const source of ['google','bing'])await engines.add(db,siteOrigin,source,'sync');
        if(security&&await security.enabled()){
            await db.execute('UPDATE users SET email_verified_at=UTC_TIMESTAMP(3) WHERE id=?',[actor]);
            await require('../config/transaction')(async conn=>{
                const user=await security.lockUser(conn,actor);
                await security.history(conn,user,'password_changed',{key:'bench-'+step});
            });
        }
        if(fraud){
            for(const [number,row] of rows.entries()){
                fraud.observe('listing_edit',{account:actor,object:row.id,key:'bench',title:'Repeated fixture listing',content:'Synthetic catalog listing benchmark'});
                fraud.observe('message',{account:actor,object:number+1,key:row.id,content:'Synthetic benchmark repeated message'});
                fraud.observe('login_failed',{login:'fixture@example.invalid',ip:'192.0.2.10'});
            }
        }
    }
    async function workloads(){
        const aggregate=market.snapshot().then(done=>{if(done)counts.aggregateRuns++;return done;});
        // Let normal workers consume ready jobs before the backup obtains the shared lock.
        const archive=backup?(async()=>{await delay(2500);return backup.run();})():null;
        const settled=await Promise.allSettled([aggregate,archive]);
        return {aggregate:settled[0].status==='fulfilled'?settled[0].value:false,
            backup:settled[1].status==='fulfilled'?settled[1].value:null,
            error:settled.find(row=>row.status==='rejected')?.reason?.code||null};
    }
    async function stop(){
        stopping=true;
        clearInterval(loop);
        await inFlight;
        provider.translate=originalTranslate;
    }
    return {seed,start,workloads,stop,summary:()=>({...counts,securityMail,
        ...(fraud?{antiFraud:{processed:fraudBatches.reduce((n,batch)=>n+batch.processed,0),batches:fraudBatches.length,
            maxBatchMs:Math.max(0,...fraudBatches.map(batch=>batch.ms)),...fraud.state(),
            listings:require('../services/antiFraudListings').state()}}:{})
    })};
};

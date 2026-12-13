const assert=require('node:assert/strict');
const {writeFile}=require('node:fs/promises');
const {setTimeout:delay}=require('node:timers/promises');
const queue=require('../services/listingTranslationQueue');
const model=require('../models/translations.model');
const mock=require('../services/translationProviders');

async function benchmark({db,origin,stock,actor}){
    const [[schema]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(schema.name,'euromarket_test');
    assert.equal(stock,100000);
    const locale='de';
    await db.execute("INSERT INTO listing_translations(listing_id,locale,source_locale,title,description,status,source_hash,provider,translated_at) "+
        "SELECT id,?,'en',CONCAT('Quarzdisplay ',id),'Prüfdatensatz mit Halterung und Verpackung','ready',"+
        "SHA2(CONCAT(OCTET_LENGTH(title),':',title,description),256),'manual',UTC_TIMESTAMP(3) "+
        "FROM listings WHERE status='active' AND MOD(id,5)<>0",[locale]);
    const [[existing]]=await db.query("SELECT COUNT(*) AS n FROM listing_translations WHERE locale='de' AND status='ready'");
    const [items]=await db.query("SELECT id,title FROM listings WHERE status='active' AND MOD(id,5)<>0 ORDER BY id DESC LIMIT 2");
    assert.equal(items.length,2);
    const routes={original:'/de/search?search='+encodeURIComponent(items[0].title),
        translated:'/de/search?search='+encodeURIComponent('Quarzdisplay '+items[1].id)};
    async function measure(samples=10){
        const result={};
        for(const [name,route] of Object.entries(routes)){
            const latency=[],statuses={};
            for(let i=0;i<samples;i++){
                const start=performance.now();
                const response=await fetch(origin+route,{signal:AbortSignal.timeout(15000),headers:{'User-Agent':'AVIZO translation benchmark bot'}});
                const html=await response.text();
                statuses[response.status]=(statuses[response.status]||0)+1;
                if(response.status===200){
                    assert.ok(html.includes('/listing/'+items[name==='original'?0:1].id+'/'));
                    latency.push(performance.now()-start);
                }
            }
            latency.sort((a,b)=>a-b);
            result[name]={statuses,p95Ms:latency.length?Math.round(latency[Math.ceil(latency.length*.95)-1]):null};
        }
        return result;
    }
    await measure(1);
    const idle=await measure();
    await queue.savePolicy(actor,{enabled:'1',provider:'mock',languages:locale,chars_per_day:'20000',requests_per_day:'100',
        chars_per_month:'20000',requests_per_month:'100',budget_day_micros:'0',budget_month_micros:'0'},require('node:crypto').randomUUID());
    const [rows]=await db.query("SELECT id FROM listings WHERE status='active' AND MOD(id,5)=0 ORDER BY id DESC LIMIT 24");
    // Change only the synthetic listings without a saved translation.
    await db.query("UPDATE listings SET description='Selling the monitor with cable and original box' WHERE id IN (?)",[rows.map(row=>row.id)]);
    const service=mock.find('mock'),translate=service.translate;
    service.translate=async input=>{await delay(150);return translate(input);};
    const started=performance.now(),cpu=process.cpuUsage();
    let processed=0;
    try{
        const [busy]=await Promise.all([measure(),(async()=>{
            for(let i=0;i<60&&processed<rows.length;i++){
                if(await queue.tick())processed++;
                else await delay(100);
            }
        })()]);
        const [counter]=await db.query("SELECT chars,requests,reserved_micros FROM listing_translation_usage WHERE period='day'");
        assert.equal(processed,rows.length);
        const [plan]=await db.execute("EXPLAIN SELECT listing_id FROM listing_translations WHERE locale=? AND status='ready' AND MATCH(title,description) AGAINST (? IN BOOLEAN MODE)",
            [locale,'+quarzdisplay*']);
        const usage=process.cpuUsage(cpu);
        const result={stock,readyTranslations:Number(existing.n),idle,busy,processed,elapsedMs:Math.round(performance.now()-started),
            nodeCpuMs:Math.round((usage.user+usage.system)/1000),rssMiB:Math.round(process.memoryUsage().rss/1048576),
            usage:counter,translatedCandidateIndex:plan[0]?.key};
        await writeFile(process.env.PERF_OUTPUT,JSON.stringify(result,null,2)+'\n');
        console.log(JSON.stringify(result));
    }finally{service.translate=translate;}
}
module.exports={benchmark};

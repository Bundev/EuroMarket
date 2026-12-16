const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const {mkdtemp,readFile,writeFile}=require('node:fs/promises');
const {dirname,join}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const metrics=require('../services/performanceMetrics');
const automation=require('../services/seoAuditAutomation');
const regional=require('../services/regionalSeo');

async function sitemap(origin){
    async function xml(path){
        const response=await fetch(origin+path,{signal:AbortSignal.timeout(30000)});
        assert.equal(response.status,200,path);
        assert.match(response.headers.get('content-type'),/xml/);
        return response.text();
    }
    const urls=new Set();
    const locations=source=>Array.from(source.matchAll(/<loc>([^<]+)<\/loc>/g),item=>new URL(item[1]));
    function collect(source){
        assert.match(source,/<urlset\b/);
        for(const url of locations(source)){
            assert.ok(!urls.has(url.href),'duplicate Sitemap URL '+url.pathname);
            urls.add(url.href);
        }
    }
    const start=performance.now(),index=await xml('/sitemap.xml');
    const segments=/<sitemapindex\b/.test(index)?locations(index):[];
    if(!segments.length)collect(index);
    for(let offset=0;offset<segments.length;offset+=2)
        (await Promise.all(segments.slice(offset,offset+2).map(segment=>xml(segment.pathname)))).forEach(collect);
    return {segments:segments.length,urls:urls.size,regional:[...urls].filter(url=>new URL(url).pathname.includes('/market/')).length,
        rootBytes:Buffer.byteLength(index),milliseconds:Math.round(performance.now()-start)};
}

async function benchmark({db,targetApp,fixtureApp,siteOrigin,origin,stock,actor,buyer,background}) {
    const output=process.env.PERF_OUTPUT;
    assert.ok(output,'Specify an isolated output path');
    const directory=await mkdtemp(join(dirname(output),'seo-clients-'));
    await db.execute('UPDATE listings SET user_id=? WHERE MOD(FLOOR(id/17),2)=0',[buyer]);
    assert.equal(await regional.refresh(),true);
    const config=await require('../services/seoSettings').snapshot();
    const locales=await require('../services/marketSettings').publicLanguages();
    const regions=await regional.inventory(config,locales);
    assert.ok(regions.some(row=>row.languages.includes('uk')),
        'No Ukrainian regional variant: '+JSON.stringify(regions.filter(row=>!row.category_id&&!row.city_id)));
    const map=await sitemap(origin);
    assert.ok(map.regional>0);
    const market='/uk'+regions.find(row=>!row.city_id&&!row.category_id&&row.languages.includes('uk')).path;
    const scenarios=[['home','/uk/'],['search','/uk/search?search=bench-laptop&country=all'],['region',market]];
    const mixed=process.env.PERF_SEO_MIXED==='1';
    if(mixed)scenarios.push(['sitemap','/sitemap.xml']);
    let chatClients;
    if(process.env.PERF_MESSAGE_SECURITY==='1'){
        const [[database]]=await db.query('SELECT DATABASE() AS name');
        assert.equal(database.name,'euromarket_test');
        assert.equal(process.env.NODE_ENV,'test');
        const prefix='benchmark-chat-'+require('node:crypto').randomUUID();
        const [stockRows]=await db.query("SELECT id,user_id,title FROM listings WHERE status='active' ORDER BY id LIMIT 100");
        await db.query('INSERT INTO users(name,email,password_hash,email_verified_at) VALUES ?',
            [stockRows.map((_,index)=>['Chat benchmark',prefix+'-'+index+'@example.invalid','fixture',new Date()])]);
        const [users]=await db.execute('SELECT id FROM users WHERE email LIKE ? ORDER BY id',[prefix+'-%']);
        await db.query('INSERT INTO conversations(listing_id,buyer_id,seller_id,listing_title) VALUES ?',
            [users.map((user,index)=>[stockRows[index].id,user.id,stockRows[index].user_id,stockRows[index].title])]);
        const [threads]=await db.query('SELECT id,buyer_id FROM conversations WHERE buyer_id IN (?) ORDER BY buyer_id',[users.map(row=>row.id)]);
        fixtureApp.locals.benchmarkChatUsers=users;
        chatClients=[];
        for(let index=0;index<users.length;index++){
            const response=await fetch(origin+'/fixture/chat/'+index);
            assert.equal(response.status,200);
            const {csrf}=await response.json();
            chatClients.push({path:'/api/messages/'+threads[index].id,csrf,cookie:response.headers.getSetCookie()[0].split(';')[0]});
        }
        scenarios.push(['message',null,null,chatClients]);
    }
    const runDuration=Number(process.env.PERF_SEO_WINDOW_MS||18000);
    const matrix=[];
    let job,stop,workers;
    async function state(){
        if(!job)return null;
        const [[row]]=await db.execute('SELECT automation_state AS state,automation_checked AS checked,automation_planned AS planned FROM seo_audit_runs WHERE id=?',[job]);
        return row;
    }
    try{
        for(const audit of [false,true]){
            if(audit){
                job=await automation.enqueue({mode:'full'},actor,siteOrigin);
                assert.ok(job);
                stop=automation.start(targetApp,siteOrigin);
                for(let i=0;i<180;i++){
                    const snapshot=await state();
                    assert.notEqual(snapshot.state,'failed');
                    if(snapshot.checked>0)break;
                    await delay(1000);
                }
                assert.ok((await state()).checked>0,'Audit must be crawling when comparison begins');
                if(mixed){
                    workers=await require('./benchmark-seo-final-workers')({db,siteOrigin,actor,backup:background});
                    workers.start();
                }
            }
            for(const vus of [10,50,100]){
                const out=join(directory,(audit?'on':'off')+'-'+vus+'.json');
                if(workers)await workers.seed();
                const before=await state();
                const pending=async()=>chatClients?(await db.query('SELECT COUNT(*) AS pending FROM chat_message_signals WHERE event_id IS NULL'))[0][0].pending:0;
                const chatBefore=await pending();
                const work=workers?.workloads();
                const child=fork(join(__dirname,'benchmark-performance-client.js'),[],{execArgv:[]});
                const exited=once(child,'exit');
                child.send({origin,scenarios,output:out,vus,duration:runDuration,reuseGuest:true});
                const [code]=await exited;
                assert.equal(code,0);
                const raw=JSON.parse(await readFile(out,'utf8'));
                const requests=Object.values(raw.stats).reduce((sum,row)=>sum+row.count,0);
                const routes=Object.fromEntries(Object.entries(raw.stats).map(([name,row])=>{
                    const timings=row.samples.filter(sample=>sample.status===200).map(sample=>sample.total).sort((a,b)=>a-b);
                    return [name,{requests:row.count,errors:row.errors,byStatus:row.errorsByStatus,failures:row.failures,
                        p95Ms:timings.length?Math.round(timings[Math.ceil(timings.length*.95)-1]):null}];
                }));
                const result={audit,vus,elapsedMs:Math.round(raw.elapsed),requests,
                    requestsPerSecond:Math.round(requests/raw.elapsed*10000)/10,routes,
                    before,after:await state(),pools:metrics.poolStatus(),
                    ...(chatClients?{chatPending:{before:Number(chatBefore),after:Number(await pending())}}:{}),
                    ...(mixed?{background:await work,workers:workers?.summary()}: {})};
                matrix.push(result);
                console.log(JSON.stringify(result));
                await delay(5000);
            }
        }
    }finally{
        await workers?.stop();
        if(job)await automation.control(job,'cancel');
        await stop?.();
    }
    let chatRecovery=null;
    if(chatClients){
        const pending=async()=>Number((await db.query('SELECT COUNT(*) AS n FROM chat_message_signals WHERE event_id IS NULL'))[0][0].n);
        const before=await pending();
        for(let attempt=0;attempt<40&&await pending();attempt++){
            if(!await require('../services/antiFraud').tick())await delay(250);
        }
        chatRecovery={before,after:await pending()};
    }
    await writeFile(output,JSON.stringify({stock,map,matrix,chatRecovery},null,2)+'\n');
}
module.exports={benchmark};

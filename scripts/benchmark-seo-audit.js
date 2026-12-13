const assert=require('node:assert/strict');
const {writeFile}=require('node:fs/promises');
const {setTimeout:delay}=require('node:timers/promises');
const {poolStatus}=require('../services/performanceMetrics');

async function sample(origin,duration){
    const deadline=Date.now()+duration, values=[];
    let rejected=0,errors=0;
    while(Date.now()<deadline){
        const start=performance.now();
        try {
            const response=await fetch(origin+'/search?search=bench-laptop&country=all',{
                signal:AbortSignal.timeout(8000),headers:{'user-agent':'AVIZO benchmark bot'}});
            if(response.status===503)rejected++;
            else if(response.status!==200)errors++;
            await response.arrayBuffer();
            values.push(performance.now()-start);
        } catch {errors++;}
        await delay(300);
    }
    values.sort((a,b)=>a-b);
    return {requests:values.length,p95Ms:values[Math.ceil(values.length*.95)-1]||0,rejected,errors};
}

async function runFullSeoBenchmark({db,targetApp,siteOrigin,origin,stock,actor,resume=null}){
    const automation=require('../services/seoAuditAutomation');
    assert.ok(await automation.installed(),'Apply test migration 052');
    const baseline=resume?.baseline || await sample(origin,12000);
    const id=resume?.id || await automation.enqueue({mode:'full'},actor,siteOrigin);
    assert.ok(id);
    const stop=automation.start(targetApp,siteOrigin);
    const started=Date.now(), cpu=process.cpuUsage();
    const windows=[];
    try {
        while(true){
            const probe=await sample(origin,15000);
            const [[job]]=await db.execute('SELECT automation_state,automation_planned,automation_checked,findings FROM seo_audit_runs WHERE id=?',[id]);
            const cpuUsage=process.cpuUsage(cpu);
            windows.push({seconds:(Date.now()-started)/1000,probe,heap:process.memoryUsage().heapUsed,rss:process.memoryUsage().rss,
                cpuMs:(cpuUsage.user+cpuUsage.system)/1000,pools:poolStatus(),planned:job.automation_planned,checked:job.automation_checked,state:job.automation_state});
            const result={stock,baseline,windows,state:job.automation_state,...(resume?{resumedFrom:resume.checked}:{})};
            await writeFile(process.env.PERF_PROGRESS || process.env.PERF_OUTPUT,JSON.stringify(result,null,2));
            if(job.automation_state==='done'){
                const report=typeof job.findings==='string'?JSON.parse(job.findings):job.findings;
                await writeFile(process.env.PERF_OUTPUT,JSON.stringify({...result,report},null,2));
                console.log(JSON.stringify({stock,planned:job.automation_planned,checked:job.automation_checked,seconds:windows.at(-1).seconds}));
                break;
            }
            if(job.automation_state==='failed')throw new Error('Full SEO audit failed');
        }
    } finally {await stop();}
}
module.exports={runFullSeoBenchmark};

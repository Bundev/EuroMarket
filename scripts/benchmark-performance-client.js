'use strict';

const { writeFile } = require('node:fs/promises');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const {setTimeout:delay} = require('node:timers/promises');

let completed=false;
process.once('disconnect',()=>{if(!completed)process.exit(1);});

process.once('message', async ({ origin, scenarios, output, vus, duration, requests, reuseGuest, guestCookies = [] }) => {
    const stats = Object.fromEntries(scenarios.map(([name])=>[name,{ count:0, errors:0, errorsByStatus:{}, failures:{}, samples:[] }]));
    const started = performance.now(), until = started + duration;
    const cpu=process.cpuUsage(), loop=monitorEventLoopDelay({resolution:20});
    loop.enable();
    const origins=Array.isArray(origin)?origin:[origin];
    let issued = 0;
    try {
        await Promise.all(Array.from({length:vus},async(_,worker)=>{
            let guestCookie=guestCookies[worker] || '';
            while (duration ? performance.now()<until : issued<requests) {
                const sequence=issued++;
                const [name,path,cookie,chatClients]=scenarios[sequence%scenarios.length];
                const chat=chatClients?.[worker];
                const row=stats[name];
                const start=performance.now();
                let status=0, ttfb=0, bytes=0, retry=0;
                try {
                    const consent=worker%2 ? 'em_analytics_consent=v2; em_analytics_id='+(worker+1).toString(16).padStart(32,'0') : '';
                    const host=origins[(sequence+Math.floor(sequence/scenarios.length))%origins.length];
                    const res=await fetch(host+(chat?.path||path),{...(chat?{method:'POST',body:JSON.stringify({body:'Hello, I can collect the item from your listing.',client_key:require('node:crypto').randomUUID()})}:{}),redirect:'manual',signal:AbortSignal.timeout(60000),
                        headers:{...(chat?{'Content-Type':'application/json','X-CSRF-Token':chat.csrf}:{}),Cookie:[chat?.cookie||cookie||guestCookie,consent].filter(Boolean).join('; '),Referer:host+'/','x-perf-id':String(sequence),
                            'Accept-Language':'uk','User-Agent':'Mozilla/5.0 AVIZO benchmark'}});
                    if(reuseGuest && !cookie && !chat){
                        const issued=res.headers.getSetCookie().find(value=>value.startsWith('euromarket.sid='));
                        if(issued)guestCookies[worker]=guestCookie=issued.split(';',1)[0];
                    }
                    status=res.status;
                    if(status===503)retry=Math.min(5,Math.max(0,Number(res.headers.get('retry-after'))||0));
                    ttfb=performance.now()-start;
                    for await(const chunk of res.body || []) bytes+=chunk.byteLength;
                } catch (error) {
                    const key=error.name==='TimeoutError'?'timeout':error.name==='AbortError'?'aborted':'transport';
                    row.failures[key]=(row.failures[key] || 0)+1;
                    status=0;
                }
                row.count++;
                if(status!==200){ row.errors++; row.errorsByStatus[status]=(row.errorsByStatus[status] || 0)+1; }
                const sample={name,status,ttfb,bytes,total:performance.now()-start};
                const index=row.count<=4000?row.count-1:Math.floor(Math.random()*row.count);
                if(index<4000)row.samples[index]=sample;
                if(retry && duration)await delay(Math.min(retry*1000,Math.max(0,until-performance.now())));
            }
        }));
        const elapsed=performance.now()-started, use=process.cpuUsage(cpu);
        const client={cpuPercent:(use.user+use.system)/1000/elapsed*100,loopP95Ms:loop.percentile(95)/1e6,rssMiB:process.memoryUsage().rss/1048576};
        await writeFile(output,JSON.stringify({stats,elapsed,client,guestCookies}),{flag:'wx',mode:0o600});
        completed=true;
    } catch (error) {
        console.error('Load client failed to save its report:',error.code || error.name);
        process.exitCode=1;
        completed=true;
    } finally { loop.disable(); if(process.connected)process.disconnect(); }
});

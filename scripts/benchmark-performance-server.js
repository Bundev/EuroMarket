const assert=require('node:assert/strict');
const {once}=require('node:events');
const {monitorEventLoopDelay}=require('node:perf_hooks');
const express=require('express');

async function run(){
    const secret=process.env.SESSION_SECRET;
    await require('../tests/test-environment')();
    process.env.SESSION_SECRET=secret;
    const db=require('../config/db');
    const [[target]]=await db.query('SELECT DATABASE() AS name');
    assert.equal(target.name,'euromarket_test');
    const session=require('../config/session');
    await session.store.onReady();
    const app=express();
    app.disable('x-powered-by');
    app.use(require('../config/app')({settings:{production:false,csp:'enforce',publicOrigin:'https://market.example.invalid'},sessionMiddleware:session}));
    const server=app.listen(0,'127.0.0.1');
    await once(server,'listening');
    let stopping=false;
    async function stop(){
        if(stopping)return;
        stopping=true;
        server.closeAllConnections();
        await new Promise(resolve=>server.close(resolve));
        await session.store.close();
        await db.end();
        if(process.connected)process.disconnect();
    }
    const phaseLoop=monitorEventLoopDelay({resolution:20});
    let phaseStart, phaseCpu;
    process.on('message',message=>{
        if(message==='phase'){
            phaseLoop.reset();
            phaseLoop.enable();
            phaseStart=performance.now();
            phaseCpu=process.cpuUsage();
        }
        if(message==='stats'){
            const elapsed=performance.now()-phaseStart;
            const cpu=phaseCpu && process.cpuUsage(phaseCpu);
            const memory=process.memoryUsage();
            phaseLoop.disable();
            process.send({
                stats:require('../services/performanceMetrics').report('15m'),
                phase:{cpu:cpu?(cpu.user+cpu.system)/(1000*elapsed)*100:0,
                    loop:phaseLoop.percentile(95)/1e6,rss:memory.rss,heap:memory.heapUsed}
            });
        }
        if(message==='stop')void stop().catch(()=>{process.exitCode=1;});
    });
    process.once('disconnect',()=>void stop().catch(()=>{process.exitCode=1;}));
    process.send({origin:'http://127.0.0.1:'+server.address().port});
}
run().catch(error=>{console.error(error.code || error.name);process.exit(1);});

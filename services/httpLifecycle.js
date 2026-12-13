const { underPressure } = require('./performanceMetrics');

function closeHttp(server) {
    return new Promise((resolve,reject)=>{
        server.close(error=>error ? reject(error) : resolve());
        server.closeIdleConnections();
    });
}

function mountHealth(app,db) {
    let checkedAt = 0;
    let ready = false;
    let pending;
    const reply = (res,healthy) => res.set('Cache-Control','no-store').status(healthy ? 204 : 503).end();

    app.get('/health/live',(_req,res)=>reply(res,true));
    app.get('/health/ready',async (_req,res)=>{
        if(app.locals.draining || underPressure()) return reply(res,false);
        if(!pending && Date.now()-checkedAt>=1000){
            pending=db.query({sql:'SELECT 1',timeout:750}).then(()=>true,()=>false).then(result=>{
                ready=result;
                checkedAt=Date.now();
                pending=undefined;
                return result;
            });
        }
        if(pending){
            // The driver timeout starts after acquisition. Bound the HTTP probe as well.
            let timer;
            try {
                const healthy=await Promise.race([pending,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),900);})]);
                return reply(res,healthy && !app.locals.draining);
            } finally { clearTimeout(timer); }
        }
        return reply(res,ready && !app.locals.draining);
    });
}

module.exports = { closeHttp, mountHealth };

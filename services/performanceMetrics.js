const { createHash } = require('node:crypto');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { channel } = require('node:diagnostics_channel');
const { stats: cacheStats } = require('./publicCache');

const bucketMs = 5 * 60000;
const retention = 288;
const thresholds = [5,10,20,35,50,75,100,150,200,300,500,750,1000,1500,2500,5000,10000,30000];
const buckets = new Map();
const taskStates = new Map();
const hours = Object.freeze({ '15m': .25, '1h': 1, '6h': 6, '24h': 24 });
const histogram = () => ({ count:0, sum:0, max:0, errors:0, bins:thresholds.map(()=>0).concat(0) });
const interval = monitorEventLoopDelay({ resolution: 25 });
let timer;
const resources = {cpu:0, rss:0, heap:0, loop:0};
let lastCpu = process.cpuUsage();
let lastAt = performance.now();
const wrapped = new WeakSet();
const queueReaders = new Map();
const sqlTiming = channel('avizo.sql.timing');
let httpActive = 0;
const poolReaders=new Map();
const webPools=new Map();
const transactions=new Set();

function mark() {
    const now = Date.now();
    const start = Math.floor(now / bucketMs) * bucketMs;
    if (!buckets.has(start)) {
        buckets.set(start,{http:histogram(),sqlWait:histogram(),sqlRun:histogram(),poolWait:new Map(),closed:0,routes:new Map(),sql:new Map(),resources:[]});
        for (const time of buckets.keys()) if (time <= start-retention*bucketMs) buckets.delete(time);
    }
    return buckets.get(start);
}

function sample() {
    const now = performance.now();
    const cpu = process.cpuUsage(lastCpu);
    const memory = process.memoryUsage();
    Object.assign(resources,{cpu:(cpu.user+cpu.system)/(1000*Math.max(1,now-lastAt))*100,
        rss:memory.rss,heap:memory.heapUsed,loop:interval.percentile(95)/1e6});
    lastCpu = process.cpuUsage();
    lastAt = now;
    interval.reset();
    const entries=mark().resources;
    if(entries.length<12) entries.push({...resources});
}

function start() {
    if(timer) return;
    interval.enable();
    timer = setInterval(sample, 30000);
    timer.unref();
}

function collect(stat,elapsed,status) {
    stat.count++;
    stat.sum+=elapsed;
    stat.max=Math.max(stat.max,elapsed);
    stat.errors+=Number(status>=400);
    const bin=thresholds.findIndex(value=>elapsed<=value);
    stat.bins[bin<0?thresholds.length:bin]++;
}

function add(collection,key,limit,elapsed,status) {
    const canonical = !collection.has(key) && collection.size>=limit ? 'other' : key;
    if(!collection.has(canonical)) collection.set(canonical,histogram());
    collect(collection.get(canonical),elapsed,status);
}

function http(req,res,next) {
    const at=performance.now();
    httpActive++;
    const abort=()=>{
        res.removeListener('finish',finish);
        httpActive--;
        mark().closed++;
    };
    const finish=()=>{
        res.removeListener('close',abort);
        httpActive--;
        const elapsed=performance.now()-at;
        const current=mark();
        // Express route declarations are trusted code. The request URL, query and headers are never recorded.
        const route=typeof req.route?.path === 'string' ? req.route.path : 'static / unmatched';
        collect(current.http,elapsed,res.statusCode);
        add(current.routes,req.method+' '+route,80,elapsed,res.statusCode);
    };
    res.once('close',abort);
    res.once('finish',finish);
    next();
}

function fingerprint(sql) {
    return createHash('sha256').update(sql
        .replace(/'(?:''|\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,'?')
        .replace(/\b(?:0x[a-f0-9]+|\d+(?:\.\d+)?)\b/gi,'?').replace(/\s+/g,' ').trim()).digest('hex').slice(0,12);
}

function wrap(connection) {
    if(wrapped.has(connection)) return;
    wrapped.add(connection);
    const addCommand=connection.addCommand;
    connection.addCommand=function(command) {
        const type=command.constructor.name;
        if(type==='Query' || type==='Execute') {
            const start=command.start;
            command.start=function(...args) {
                const at=performance.now();
                command.once('end',()=>{
                    const elapsed=performance.now()-at;
                    const bucket=mark();
                    collect(bucket.sqlRun,elapsed,0);
                    if(sqlTiming.hasSubscribers)sqlTiming.publish({stage:'command',elapsed});
                    const sql=command.sql;
                    if(elapsed>=50 && typeof sql==='string') {
                        const operation=/^\s*(SELECT|WITH|INSERT|UPDATE|DELETE|ALTER|SHOW|SET|EXPLAIN)\b/i.exec(sql)?.[1].toUpperCase() || 'SQL';
                        add(bucket.sql,operation+' · '+fingerprint(sql),40,elapsed,0);
                    }
                });
                return start.apply(this,args);
            };
        }
        return addCommand.call(this,command);
    };
}

function observePool(pool,name='application') {
    const raw=pool.pool;
    if(name==='application'||name==='sessions')webPools.set(name,raw);
    const held=new Map();
    let maxHoldMs=0,rejected=0;
    const remove=raw._removeConnection;
    const get=raw.getConnection;
    const release=raw.releaseConnection;
    const returned=connection=>{
        if(!held.has(connection))return;
        maxHoldMs=Math.max(maxHoldMs,performance.now()-held.get(connection));
        held.delete(connection);
    };
    raw.releaseConnection=function(connection){
        returned(connection);
        return release.call(this,connection);
    };
    raw._removeConnection=function(connection){
        returned(connection);
        return remove.call(this,connection);
    };
    raw.getConnection=function(callback) {
        const at=performance.now();
        return get.call(this,(error,connection)=>{
            const elapsed=performance.now()-at;
            if(!error){
                const bucket=mark();
                collect(bucket.sqlWait,elapsed,0);
                if(!bucket.poolWait.has(name))bucket.poolWait.set(name,histogram());
                collect(bucket.poolWait.get(name),elapsed,0);
                if(sqlTiming.hasSubscribers)sqlTiming.publish({stage:'acquire',elapsed,pool:name});
            }
            if(error && (error.message==='Queue limit reached.' || error.message==='No connections available.')){
                rejected++;
                error.code='ER_AVIZO_POOL_BUSY';
            }
            if(connection){
                wrap(connection);
                held.set(connection,performance.now());
            }
            callback(error,connection);
        });
    };
    poolReaders.set(name,()=>{
        const source=pool.pool;
        if(!source?._allConnections || !source?._freeConnections || !source?._connectionQueue) return null;
        const open=source._allConnections.length;
        const idle=source._freeConnections.length;
        const longestMs=Math.max(0,...[...held.values()].map(at=>performance.now()-at));
        return {name,limit:source.config.connectionLimit,queueLimit:source.config.queueLimit,open,idle,busy:open-idle,
            queued:source._connectionQueue.length,rejected,longestMs,maxHoldMs:Math.max(maxHoldMs,longestMs)};
    });
}

function underPressure() {
    for(const pool of webPools.values()){
        if(pool.config.queueLimit && pool._connectionQueue.length>=Math.ceil(pool.config.queueLimit*.75))return true;
    }
    return false;
}

function poolStatus() { return [...poolReaders.values()].map(read=>read()).filter(Boolean); }
function trackTransaction() {
    const start=performance.now();
    const entry={start};
    transactions.add(entry);
    return ()=>transactions.delete(entry);
}

function queue(name, read) { queueReaders.set(name,read); }

function task(name, work) {
    return async (...args)=>{
        if(!taskStates.has(name)) taskStates.set(name,{name,running:0,ok:0,failed:0});
        const state=taskStates.get(name);
        const start=performance.now();
        state.running++;
        try {
            const result=await work(...args);
            state.ok++;
            return result;
        } catch(error) {
            state.failed++;
            throw error;
        } finally {
            state.running--;
            state.lastAt=new Date().toISOString();
            state.lastMs=performance.now()-start;
        }
    };
}

function summarize(stat) {
    function percentile(fraction){
        const target=Math.ceil(stat.count*fraction);
        let offset=0;
        const index=stat.bins.findIndex(value=>(offset+=value)>=target);
        return target?(thresholds[index] ?? stat.max):0;
    }
    return {count:stat.count,average:stat.count?stat.sum/stat.count:0,p50:percentile(.5),p95:percentile(.95),
        p99:percentile(.99),max:stat.max,errors:stat.errors};
}

function merge(target,source) {
    for(const key of ['count','sum','errors']) target[key]+=source[key];
    target.max=Math.max(target.max,source.max);
    source.bins.forEach((count,index)=>target.bins[index]+=count);
}

function report(period) {
    const selected=Object.hasOwn(hours,period)?period:'1h';
    const from=Date.now()-hours[selected]*3600000;
    const step=bucketMs*Math.max(1,Math.ceil(hours[selected]*12/48));
    const httpTotal=histogram(), sqlWait=histogram(), sqlRun=histogram(), routes=new Map(), sql=new Map(), series=new Map();
    let closed=0;
    const poolWait=new Map();
    for(const [start,bucket] of buckets) {
        if(start+bucketMs<=from) continue;
        merge(httpTotal,bucket.http);
        merge(sqlWait,bucket.sqlWait);
        merge(sqlRun,bucket.sqlRun);
        for(const [name,wait] of bucket.poolWait){
            if(!poolWait.has(name))poolWait.set(name,histogram());
            merge(poolWait.get(name),wait);
        }
        closed+=bucket.closed;
        for(const [group,items] of [[routes,bucket.routes],[sql,bucket.sql]]) {
            for(const [key,value] of items) {
                if(!group.has(key)) group.set(key,histogram());
                merge(group.get(key),value);
            }
        }
        const time=Math.floor(start/step)*step;
        if(!series.has(time))series.set(time,{http:histogram()});
        const point=series.get(time);
        merge(point.http,bucket.http);
        point.resource=bucket.resources.at(-1) || point.resource;
    }
    const history=[...series].map(([start,point])=>({start:new Date(start).toISOString(),...summarize(point.http),...point.resource}));
    const ranked=items=>[...items].filter(([key])=>key!=='other').map(([label,stat])=>({label,...summarize(stat)}))
        .sort((a,b)=>b.p95-a.p95||b.average-a.average).slice(0,15);
    const pools=poolStatus().map(pool=>({...pool,wait:summarize(poolWait.get(pool.name)||histogram())}));
    return {pid:process.pid,transactions:transactions.size, selected, periods:Object.keys(hours), http:summarize(httpTotal), routes:ranked(routes), sql:ranked(sql), history,
        resources:{...resources,...(resources.rss?{}:{rss:process.memoryUsage().rss,heap:process.memoryUsage().heapUsed})},
        pool:pools.find(pool=>pool.name==='application'),pools,sqlWait:summarize(sqlWait),sqlRun:summarize(sqlRun),httpActive,closed,cache:cacheStats(),
        queues:[...queueReaders].map(([name,read])=>({name,size:read()})).filter(row=>Number.isSafeInteger(row.size)),
        tasks:[...taskStates.values()], uptime:process.uptime() };
}

function taskRunning(names) { return names.some(name=>taskStates.get(name)?.running>0); }

module.exports = {start,http,observePool,task,queue,report,poolStatus,trackTransaction,underPressure,taskRunning};

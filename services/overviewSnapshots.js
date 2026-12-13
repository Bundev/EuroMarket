const logError=require('./logError');
const {createCache}=require('./publicCache');
const runReport=require('./overviewAdmission');
const snapshots=createCache('overview analytics',{limit:12,ttl:60000});

async function read(key,load) {
    const state=await snapshots.get(key,async()=>({value:await runReport(load),at:Date.now(),pending:null,retryAfter:0}));
    const now=Date.now();
    if(now-state.at>18000 && now>=state.retryAfter && !state.pending) {
        state.pending=runReport(load).then(value=>{
            state.value=value;
            state.at=Date.now();
        },error=>{
            state.retryAfter=Date.now()+5000;
            logError('OVERVIEW_REFRESH_FAILED',error);
        }).finally(()=>{state.pending=null;});
    }
    return {value:state.value,at:state.at};
}

function invalidate() { snapshots.invalidate(); }
module.exports={read,invalidate};

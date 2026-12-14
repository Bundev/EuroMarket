const {isIP}=require('node:net');
const i18n=require('./i18n');
const {safeSearchText}=require('./catalogSearchText');

function publicOrigin(origin,mock=false){
    let url;
    try{url=new URL(origin);}catch{return null;}
    if(url.origin!==origin||url.protocol!=='https:'||url.port)return null;
    const host=url.hostname.replace(/^\[|\]$/g,'');
    if(isIP(host)||!host.includes('.')||host.endsWith('.'))return null;
    if(/\.(?:localhost|local|internal|test|example|invalid|onion|lan)$/i.test(host)&&!mock)return null;
    return url;
}

function path(input,origin){
    if(typeof input!=='string'||input.length>1080||!input.trim()||/[\\\x00-\x20\x7f]|%0[0-9a-f]|%2f|%5c/i.test(input))return null;
    try{
        const url=new URL(input,origin);
        if(url.origin!==origin||url.username||url.password||url.search||url.hash)return null;
        const value=url.pathname;
        const base=value.replace(/^\/([a-z]{2})(?=\/)/,(_,code)=>i18n.valid(code)?'':'/'+code);
        return i18n.publicPath(base)&&!/^\/(?:search|listings\/\d+)(?:\/|$)/.test(base)?value:null;
    }catch{return null;}
}

function realAllowed(origin){
    return process.env.NODE_ENV==='production'&&process.env.SEO_EXTERNAL_LIVE==='1'&&process.env.SEO_NOINDEX!=='1'&&Boolean(publicOrigin(origin));
}

async function request(url,{transport=fetch,discardResult=false,...options}={}){
    const response=await transport(url,{...options,redirect:'error',signal:AbortSignal.timeout(7000)});
    const retry=response.headers?.get('retry-after');
    const after=retry&&(/^\d+$/.test(retry)?Number(retry):Math.ceil((Date.parse(retry)-Date.now())/1000));
    if(!response.ok){
        await response.body?.cancel();
        throw Object.assign(new Error('Search engine request failed'),{engineStatus:response.status,retryAfter:after||0});
    }
    if(discardResult){await response.body?.cancel();return null;}
    const stream=response.body?.getReader();
    if(!stream)return null;
    const bytes=[];
    let size=0;
    try{
        for(;;){
            const chunk=await stream.read();
            if(chunk.done)break;
            size+=chunk.value.byteLength;
            if(size>1024*1024)throw Object.assign(new Error('Search engine result too large'),{permanent:true});
            bytes.push(Buffer.from(chunk.value));
        }
    }finally{await stream.cancel().catch(()=>{});stream.releaseLock();}
    return size?JSON.parse(Buffer.concat(bytes).toString('utf8')):null;
}

function phrase(value){
    if(typeof value!=='string'||value.length>100)return null;
    return safeSearchText(value);
}
function metric(value){
    const number=typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN;
    return Number.isFinite(number)&&number>=0?number:null;
}
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?value:null;
module.exports={publicOrigin,realAllowed,path,request,phrase,metric,date};

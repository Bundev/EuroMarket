const fs=require('node:fs/promises');
const {sign}=require('node:crypto');
const {createCache}=require('./publicCache');
const metrics=createCache('search console',{limit:4,ttl:300000});
const tokens=createCache('search console credentials',{limit:2,ttl:45*60000});
const api='https://www.googleapis.com/webmasters/v3/sites/';
const oauth='https://oauth2.googleapis.com/token';

function configuration(origin) {
    const file=process.env.SEO_GSC_SERVICE_ACCOUNT_FILE;
    const property=process.env.SEO_GSC_PROPERTY;
    const domain='sc-domain:'+new URL(origin).hostname;
    if(!file || !property || ![origin+'/',domain].includes(property) || !origin.startsWith('https://'))return null;
    return {file,property,canSubmit:process.env.SEO_GSC_ALLOW_SUBMIT==='1'};
}

async function call(url,options) {
    const response=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(7000)});
    if(!response.ok) {
        await response.body?.cancel();
        throw Object.assign(new Error('Search Console request failed'),{status:response.status});
    }
    const body=await response.text();
    return body ? JSON.parse(body) : null;
}
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
async function credential(config,writing) {
    const scope='https://www.googleapis.com/auth/webmasters'+(writing?'':'.readonly');
    return tokens.get(scope,async()=>{
        const account=JSON.parse(await fs.readFile(config.file,'utf8'));
        if(account.type!=='service_account' || typeof account.client_email!=='string' || typeof account.private_key!=='string')
            throw new Error('Expected service account credentials');
        const now=Math.floor(Date.now()/1000);
        const claims=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iss:account.client_email,scope,aud:oauth,iat:now,exp:now+3600});
        const assertion=claims+'.'+sign('RSA-SHA256',Buffer.from(claims),account.private_key).toString('base64url');
        const result=await call(oauth,{method:'POST',body:new URLSearchParams({
            grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion
        })});
        if(!result.access_token)throw new Error('Missing Search Console token');
        return result.access_token;
    });
}
async function report(origin) {
    const config=configuration(origin);
    if(!config)return {state:'disconnected'};
    try {
        return await metrics.get(config.property,async()=>{
            const headers={Authorization:'Bearer '+await credential(config,false),'Content-Type':'application/json'};
            const day=offset=>new Date(Date.now()-offset*86400000).toISOString().slice(0,10);
            const start=day(30),end=day(3);
            const site=api+encodeURIComponent(config.property);
            await call(site,{headers});
            const query=async dimensions=>(await call(site+'/searchAnalytics/query',{method:'POST',headers,
                body:JSON.stringify({startDate:start,endDate:end,dimensions,rowLimit:dimensions.length?20:1})})).rows || [];
            const total=await query([]);
            const queries=await query(['query']);
            const pages=await query(['page']);
            return {state:'connected',canSubmit:config.canSubmit,start,end,total:total[0],queries,pages};
        });
    } catch { return {state:'unavailable'}; }
}

async function submit(origin) {
    const config=configuration(origin);
    if(!config?.canSubmit)return false;
    await call(api+encodeURIComponent(config.property)+'/sitemaps/'+encodeURIComponent(origin+'/sitemap.xml'),
        {method:'PUT',headers:{Authorization:'Bearer '+await credential(config,true)}});
    return true;
}

module.exports={configured:origin=>Boolean(configuration(origin)),report,submit};

const fs=require('node:fs/promises');
const {sign,createHash}=require('node:crypto');
const {createCache}=require('./publicCache');
const http=require('./searchEngineHttp');
const tokens=createCache('search console credentials',{limit:4,ttl:45*60000});
const api='https://www.googleapis.com/webmasters/v3/sites/';
const oauth='https://oauth2.googleapis.com/token';
const scopeFor=write=>'https://www.googleapis.com/auth/webmasters'+(write?'':'.readonly');
const permissions=['siteOwner','siteFullUser','siteRestrictedUser'];

function authorizationUrl(config,redirect,state,verifier){
    const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search=new URLSearchParams({client_id:config.clientId,redirect_uri:redirect,response_type:'code',
        scope:scopeFor(config.canSubmit),access_type:'offline',prompt:'consent',state,
        code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}).toString();
    return url.href;
}

async function exchange(config,redirect,code,verifier,transport){
    const result=await http.request(oauth,{method:'POST',body:new URLSearchParams({
        grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect,
        client_id:config.clientId,client_secret:config.clientSecret
    }),transport});
    if(typeof result?.refresh_token!=='string'||!result.refresh_token||result.refresh_token.length>2048||
        (result.scope&&!String(result.scope).split(' ').includes(scopeFor(config.canSubmit))))
        throw new Error('Google authorization incomplete');
    return {clientId:config.clientId,clientSecret:config.clientSecret,canSubmit:config.canSubmit,refreshToken:result.refresh_token};
}

function configuration(origin,fixture){
    if(fixture)return fixture;
    const file=process.env.SEO_GSC_SERVICE_ACCOUNT_FILE;
    const property=process.env.SEO_GSC_PROPERTY;
    const host=http.publicOrigin(origin);
    if(!file||!host||![origin+'/', 'sc-domain:'+host.hostname].includes(property))return null;
    return {file,property,canSubmit:process.env.SEO_GSC_ALLOW_SUBMIT==='1'};
}

const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
async function credential(config,writing,transport){
    if(config.token&&transport)return config.token;
    if(config.refreshToken){
        const result=await http.request(oauth,{method:'POST',body:new URLSearchParams({
            grant_type:'refresh_token',client_id:config.clientId,client_secret:config.clientSecret,refresh_token:config.refreshToken
        }),transport});
        if(typeof result?.access_token!=='string'||!result.access_token)throw new Error('Missing Google access token');
        return result.access_token;
    }
    const scope=scopeFor(writing);
    return tokens.get(config.file+':'+scope,async()=>{
        const account=JSON.parse(await fs.readFile(config.file,'utf8'));
        if(account.type!=='service_account'||typeof account.client_email!=='string'||typeof account.private_key!=='string')
            throw new Error('Expected service account credentials');
        const now=Math.floor(Date.now()/1000);
        const claims=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iss:account.client_email,scope,aud:oauth,iat:now,exp:now+3600});
        const assertion=claims+'.'+sign('RSA-SHA256',Buffer.from(claims),account.private_key).toString('base64url');
        const result=await http.request(oauth,{method:'POST',body:new URLSearchParams({
            grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion
        }),transport});
        if(typeof result?.access_token!=='string')throw new Error('Missing Search Console token');
        return result.access_token;
    });
}

async function execute(origin,operation,target,fixture){
    const config=configuration(origin,fixture?.config);
    if(!config||(operation==='sitemap'&&!config.canSubmit))throw Object.assign(new Error('Google Search Console unavailable'),{engineStatus:403});
    const transport=fixture?.transport;
    const headers={Authorization:'Bearer '+await credential(config,operation==='sitemap',transport),'Content-Type':'application/json'};
    const call=(url,options)=>http.request(url,{...options,headers,transport});
    const site=api+encodeURIComponent(config.property);
    const sitemap=site+'/sitemaps/'+encodeURIComponent(origin+'/sitemap.xml');
    if(operation==='sitemap'){
        const property=await call(site);
        if(!['siteOwner','siteFullUser'].includes(property?.permissionLevel))
            throw Object.assign(new Error('Google Sitemap write access denied'),{engineStatus:403});
        await call(sitemap,{method:'PUT'});
        return null;
    }
    if(operation==='inspect'){
        const response=await call('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect',{method:'POST',
            body:JSON.stringify({inspectionUrl:origin+target,siteUrl:config.property})});
        const result=response?.inspectionResult?.indexStatusResult;
        if(!result)throw new Error('Missing inspection result');
        const field=name=>typeof result[name]==='string'?result[name].slice(0,100):null;
        return {verdict:field('verdict'),coverage:field('coverageState'),robots:field('robotsTxtState'),
            indexing:field('indexingState'),fetch:field('pageFetchState'),lastCrawl:field('lastCrawlTime'),
            canonical:http.path(result.googleCanonical,origin),declaredCanonical:http.path(result.userCanonical,origin)};
    }
    const property=await call(site);
    if(!permissions.includes(property?.permissionLevel))
        throw Object.assign(new Error('Unverified Search Console property'),{engineStatus:403});
    if(operation==='verify')return true;
    const localDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const day=offset=>new Date(Date.parse(localDay)-offset*86400000).toISOString().slice(0,10);
    const start=day(30),end=day(3),pastStart=day(58),pastEnd=day(31);
    const query=async(dimensions,startDate=start,endDate=end)=>{
        const result=await call(site+'/searchAnalytics/query',{method:'POST',
            body:JSON.stringify({startDate,endDate,dimensions,rowLimit:dimensions[0]==='date'?60:dimensions.length?50:1,dataState:'final',type:'web'})});
        const dimension=dimensions[0];
        return (Array.isArray(result?.rows)?result.rows:[]).slice(0,60).flatMap(row=>{
            const raw=row.keys?.[0];
            const key=dimension==='page'?http.path(raw,origin):dimension==='query'?http.phrase(raw):dimension==='date'?http.date(raw):
                dimension==='country'||dimension==='device'?(/^[a-zA-Z]{2,15}$/.test(raw||'')?raw:null):'';
            return dimension&&!key?[]:[{key,impressions:http.metric(row.impressions),clicks:http.metric(row.clicks),
                ctr:http.metric(row.ctr),position:http.metric(row.position)}];
        });
    };
    const total=(await query([]))[0]||null;
    const previous=(await query([],pastStart,pastEnd))[0]||null;
    const queries=await query(['query']),pages=await query(['page']),countries=await query(['country']),
        devices=await query(['device']),trend=await query(['date']);
    const response=await call(site+'/sitemaps');
    const maps=(Array.isArray(response?.sitemap)?response.sitemap:[]).filter(row=>row.path===origin+'/sitemap.xml')
        .map(row=>({errors:http.metric(row.errors),warnings:http.metric(row.warnings),pending:Boolean(row.isPending),
            lastDownloaded:typeof row.lastDownloaded==='string'?row.lastDownloaded.slice(0,32):null}));
    return {start,end,pastStart,pastEnd,total,previous,queries,pages,countries,devices,trend,maps};
}
module.exports={configuration,configured:origin=>Boolean(configuration(origin)),execute,authorizationUrl,exchange};

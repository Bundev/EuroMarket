const http=require('./searchEngineHttp');
const base='https://ssl.bing.com/webmaster/api.svc/json/';
const configuration=()=>/^[A-Za-z0-9_-]{8,128}$/.test(process.env.SEO_BING_API_KEY||'')?{key:process.env.SEO_BING_API_KEY}:null;
const array=value=>Array.isArray(value)?value:[];
function date(value){
    const direct=http.date(typeof value==='string'?value.slice(0,10):value);
    if(direct)return direct;
    const epoch=typeof value==='string'&&/^\/Date\((-?\d{1,14})(?:[+-]\d{4})?\)\/$/.exec(value)?.[1];
    return epoch?new Date(Number(epoch)).toISOString().slice(0,10):null;
}
async function execute(origin,operation,fixture){
    const config=fixture?.config||configuration();
    if(!config)throw Object.assign(new Error('Bing Webmaster unavailable'),{engineStatus:403});
    const siteUrl=origin+'/';
    const call=async(method,parameters={},body=null)=>{
        const url=base+method+'?'+new URLSearchParams({apikey:config.key,...parameters});
        const options=body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {};
        const reply=await http.request(url,{...options,transport:fixture?.transport});
        if(reply?.ErrorCode||reply?.d?.ErrorCode)throw Object.assign(new Error('Bing Webmaster request rejected'),{permanent:true});
        return reply?.d??reply;
    };
    const sites=array(await call('GetUserSites'));
    const property=sites.find(item=>[origin,siteUrl].includes(item.Url));
    if(!property || property.IsVerified!==true)throw Object.assign(new Error('Bing Webmaster site unverified'),{engineStatus:403});
    if(operation==='verify')return true;
    if(operation==='sitemap'){await call('SubmitFeed',{}, {siteUrl,feedUrl:origin+'/sitemap.xml'});return null;}
    const metrics=row=>{
        const clicks=http.metric(row.Clicks),impressions=http.metric(row.Impressions);
        return {clicks,impressions,ctr:clicks!==null&&impressions?clicks/impressions:null,position:http.metric(row.AvgImpressionPosition)};
    };
    const response=await call('GetRankAndTrafficStats',{siteUrl});
    const trend=array(response).flatMap(row=>{
        const key=date(row.Date);
        return key?[{key,...metrics(row)}]:[];
    }).sort((a,b)=>a.key.localeCompare(b.key)).slice(-56);
    const sum=rows=>rows.length?metrics({
        Clicks:rows.reduce((n,row)=>n+(row.clicks||0),0),Impressions:rows.reduce((n,row)=>n+(row.impressions||0),0)
    }):null;
    const current=trend.slice(-28),previous=trend.slice(-56,-28);
    const queries=array(await call('GetQueryStats',{siteUrl})).slice(0,50).flatMap(row=>{
        const key=http.phrase(row.Query);
        return key?[{key,...metrics(row)}]:[];
    });
    const pages=array(await call('GetPageStats',{siteUrl})).slice(0,50).flatMap(row=>{
        const key=http.path(row.Query,origin);
        return key?[{key,...metrics(row)}]:[];
    });
    const crawl=array(await call('GetCrawlStats',{siteUrl})).slice(-30).flatMap(row=>{
        const key=date(row.Date);
        return key?[{key,indexed:http.metric(row.InIndex),crawled:http.metric(row.CrawledPages),errors:http.metric(row.CrawlErrors)}]:[];
    });
    const issues=array(await call('GetCrawlIssues',{siteUrl})).slice(0,50).flatMap(row=>{
        const key=http.path(row.Url,origin);
        return key?[{key,status:http.metric(row.HttpCode),flags:http.metric(row.Issues)}]:[];
    });
    return {start:current[0]?.key,end:current.at(-1)?.key,pastStart:previous[0]?.key,pastEnd:previous.at(-1)?.key,
        total:sum(current),previous:sum(previous),trend:current,queries,pages,crawl,issues};
}
module.exports={configuration,execute};

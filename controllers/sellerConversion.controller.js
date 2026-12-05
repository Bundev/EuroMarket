const model=require('../models/sellerConversion.model');
const {parsePeriod}=require('../models/siteVisitReport.model');
const {periodParams}=require('./catalogAnalytics.controller');
const {localizeCategories}=require('../models/translations.model');
const {languages}=require('../services/i18n');
const {send}=require('../services/analyticsExport');

const labels={visitors:'sellerConvVisitors',registered:'overviewRegistrations',clicked:'sellerConvClicked',authenticated:'sellerConvAuthenticated',
    started:'sellerConvStarted',filled:'sellerConvFilled',drafts:'sellerConvDraft',photos:'sellerConvPhotos',
    submitted:'sellerConvSubmitted',published:'sellerConvPublished',second:'sellerConvSecond',
    returned7:'sellerConvReturn7',returned30:'sellerConvReturn30',messaged:'sellerConvMessage',dealt:'sellerConvDeal'};
const steps={start:'sellerConvStarted',category:'category',location:'listingLocation',content:'sellerConvFilled',price:'price',
    attributes:'characteristics',photos:'sellerConvPhotos',preview:'preview',submit:'sellerConvSubmitted'};
const outcomes={incomplete:'sellerConvIncomplete',saved:'sellerConvDraft',invalid:'sellerConvInvalid',waiting:'awaitingModeration',rejected:'sellerConvRejected'};
const groups={traffic:'visitSources',country:'sellerConvVisitorCountry',device:'visitDevices',locale:'visitLanguages',
    listing_country:'sellerConvListingCountry',listing_city:'sellerConvListingCity',listing_category:'sellerConvListingCategory'};
const cards=['visitors','registered','started','drafts','submitted','published'];
const retention=['second','returned7','returned30','messaged','dealt'];

async function present(period,scope,locals) {
    const data=await model.report(period,scope);
    if(!data)return null;
    const categories=await localizeCategories(data.categories,locals.contentLocale.language);
    const names=entries=>new Map(entries.map(entry=>[String(entry.id),entry.name]));
    const translatedCountry=entry=>locals.countryName(entry.code,entry.name);
    const country=new Map(data.countries.map(entry=>[entry.code,translatedCountry(entry)]));
    const countryId=new Map(data.countries.map(entry=>[String(entry.id),translatedCountry(entry)]));
    const category=names(categories), city=names(data.cities);
    const tr=locals.tr;
    const name=(key,id)=>{
        if(key==='traffic')return tr(model.sources[id]||'registrationUnknown');
        if(key==='device')return tr(model.devices[id]||'visitUnknownDevice');
        const map={country,locale:new Map(Object.entries(languages)),listing_country:countryId,listing_city:city,listing_category:category};
        return map[key]?.get(id)||tr('registrationUnknown');
    };
    const params=new URLSearchParams([...periodParams(period),...model.parameters(scope)]);
    return {...data,labels,steps,outcomes,cards,retention,groups,category,city,country,name,funnel:model.funnel,
        countries:data.countries,categories,sources:model.sources,devices:model.devices,
        exportUrl:(_report,format)=>'/admin/seller-conversion/'+format+'?'+params};
}

async function exportReport(req,res) {
    const {format}=req.params;
    if(!['csv','xlsx'].includes(format))return res.sendStatus(404);
    const period=parsePeriod(req.query);
    if(!period)return res.status(400).send(res.locals.tr('analyticsInvalidPeriod'));
    const tr=res.locals.tr;
    const data=await present(period,model.filters(req.query),res.locals);
    if(!data)return res.status(503).send(tr('sellerConvMigration'));
    const {metrics:m}=data;
    const percentage=value=>value==null?'':new Intl.NumberFormat(res.locals.contentLocale.language,{style:'percent',maximumFractionDigits:2}).format(value);
    const rows=[[tr('sellerConvTitle')],[tr('analyticsPeriod'),period.start,period.last],[tr('sellerConvWindow'),data.scope.window],[],
        [tr('status'),tr('analyticsPeriod'),tr('analyticsPrevious')]];
    for(const key of [...cards,...retention]){
        rows.push([tr(labels[key]),m[key],data.previous?.[key]??null]);
    }
    rows.push([tr('sellerConvRate'),percentage(m.rate),percentage(data.previous?.rate)],
        [tr('sellerConvTime'),m.average==null?null:Math.round(m.average/60),data.previous?.average==null?null:Math.round(data.previous.average/60)],
        [tr('sellerConvOpen'),m.visitors-m.mature],[]);
    rows.push([tr('sellerConvFunnel'),tr('sellerConvVisitors'),tr('sellerConvTransition'),tr('sellerConvBypass'),tr('sellerConvLoss')]);
    for(const [i,key] of model.funnel.entries())rows.push([tr(labels[key]),m[key],i&&m[model.funnel[i-1]]?percentage(m['transition_'+i]/m[model.funnel[i-1]]):null,
        i?m['bypass_'+i]:null,i?m['loss_'+i]:null]);
    rows.push([], [tr('sellerConvDrop'),...Object.values(outcomes).map(key=>tr(key))]);
    for(const [stage,label] of Object.entries(steps))rows.push([tr(label),...Object.keys(outcomes).map(key=>m['drop_'+stage+'_'+key])]);
    for(const [key,label] of Object.entries(groups)){
        const acquisition=!key.startsWith('listing_');
        rows.push([],[tr(label),...(acquisition?[tr('sellerConvVisitors')]:[]),tr('sellerConvPublished'),...(acquisition?[tr('sellerConvRate')]:[])]);
        for(const row of data.segments[key])rows.push([data.name(key,row.id),...(acquisition?[row.visitors]:[]),row.sellers,...(acquisition?[percentage(row.visitors?row.sellers/row.visitors:null)]:[])]);
    }
    rows.push([],['UTC',tr(labels.visitors),tr(labels.published)]);
    for(const point of data.series)rows.push([point.day,point.visitors,point.published]);
    return send(res,format,'euromarket-seller-conversion-'+period.start+'-'+period.last,'Seller conversion',rows);
}

module.exports={present,exportReport};

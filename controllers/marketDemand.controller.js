const report=require('../services/marketDemandReport');
const {parsePeriod}=require('../models/siteVisitReport.model');
const {send}=require('../services/analyticsExport');

const columns=['catalogStatsSearches','catalogStatsNoResultsShare','catalogStatsActive','catalogStatsSellers','marketDemandIndex','marketSupplyIndex',
    'marketDemandChange','marketSupplyChange','catalogStatsChangePercent','marketSellerPriority'];
const values=row=>[row.searches,row.missRate==null?null:row.missRate*100,row.listings,row.sellers,row.demandIndex,row.supplyIndex,
    row.demandShift,row.supplyShift,row.growth==null?null:row.growth*100,row.priority];
const groupLabel={category:'category',country:'country',city:'city'};
const sorts={priority:'marketSellerPriority',searches:'catalogStatsSearches',listings:'catalogStatsActive',sellers:'catalogStatsSellers',growth:'catalogStatsChangePercent',misses:'catalogStatsNoResults'};

function requestParams(period,scope){
    return new URLSearchParams([...require('./catalogAnalytics.controller').periodParams(period),...report.params(scope)]);
}

async function page(req,res){
    const period=parsePeriod(req.query);
    if(!period)return res.status(400).send(res.locals.tr('analyticsInvalidPeriod'));
    const scope=report.filters(req.query),data=await report.present(period,scope,res.locals);
    const query=requestParams(period,data?.scope||scope);
    return res.render('admin/market-demand',{data,period,scope:data?.scope||scope,columns,values,groupLabel,sorts,
        exportUrl:format=>'/admin/catalog-analytics/market/'+format+'?'+query,
        pageUrl:value=>'/admin/catalog-analytics/market?'+requestParams(period,{...data.scope,page:value}),
        periodParams:require('./catalogAnalytics.controller').periodParams(period)});
}
async function exportMarket(period,req,res,format){
    const data=await report.present(period,report.filters(req.query),res.locals,true);
    const tr=res.locals.tr;
    if(!data)return res.status(503).send(tr('marketDemandMigration'));
    if(data.rows.length>5000)return res.status(413).send(tr('catalogZeroExportLimit'));
    const tracked=data.trackedDays===data.coverage.days?data.tracked:null;
    const rows=[[tr('analyticsPeriod'),period.start,data.coverage.closedUntil||''],[tr('marketDemandCoverage'),data.coverage.days],
        [tr('catalogStatsSearches'),data.total?.searches],[tr('catalogStatsActive'),data.totalStock?.listings],
        [tr('catalogStatsSellers'),data.totalStock?.sellers],[tr('catalogStatsNew'),tracked?.published],
        [tr('marketVerifiedSales'),tracked?.sold],[tr('marketDaysToSale'),tracked?.sale_samples?tracked.sale_seconds/tracked.sale_samples/86400:null],
        [tr('marketSearchToView'),tracked?.tracked_searches>=20?100*tracked.after_search/tracked.tracked_searches:null],
        [tr('marketViewToContact'),tracked?.tracked_views>=20?100*tracked.after_view/tracked.tracked_views:null],[],
        [tr(groupLabel[data.scope.group]),...columns.map(key=>tr(key)),tr('marketDemandAdvice')]];
    for(const row of data.rows)rows.push([row.label,...values(row),row.advice?tr(row.advice):'']);
    rows.push([],[tr('currency'),tr('marketPriceBand'),tr('catalogStatsActive')]);
    for(const item of data.prices)rows.push([item.currency,['<100','100–499.99','500–999.99','1000–4999.99','≥5000'][item.band],Number(item.listings)]);
    return send(res,format,'avizo-demand-'+period.start+'-'+period.last,'Market',rows);
}
module.exports={page,exportMarket};

const visits=require('../services/siteVisits');
const model=require('../models/siteVisitReport.model');
const analyticsExport=require('../services/analyticsExport');

async function online(req,res) {
    res.set('Cache-Control','private, no-store');
    if(!await visits.enabled())return res.status(503).json({available:false});
    return res.json({available:true,...await model.online()});
}
function rows(data,tr) {
    const output=[
        [tr('visitReportSection'),tr('visitReportMetric'),tr('visitReportValue')],
        [tr('visitOverview'),tr('visitMethodNote'),''],
        [tr('visitOverview'),tr('visitVisits'),data.current.visits],
        [tr('visitOverview'),tr('visitVisitors'),data.current.visitors],
        [tr('visitOverview'),tr('visitPageViews'),data.current.page_views],
        [tr('visitOverview'),tr('visitNew'),data.current.new_visitors],
        [tr('visitOverview'),tr('visitReturning'),data.current.returning_visitors],
        [tr('visitOverview'),tr('visitAverageDuration'),data.current.avg_duration],
        [tr('visitOverview'),tr('visitAveragePages'),data.current.avg_pages],
        [],[tr('visitChart'),tr('visitVisits'),tr('visitVisitors'),tr('visitPageViews')]
    ];
    output.push(...data.points.map(item=>[item.bucket,item.visits,item.visitors,item.page_views]));
    output.push([], [tr('visitPopularPages'),tr('visitPageViews'),tr('visitVisitors')]);
    output.push(...data.top.pages.map(item=>[item.path,item.views,item.visitors]));
    for(const [key,label] of [['country','visitGeography'],['device','visitDevices'],['source','visitSources']]){
        output.push([],[tr(label),tr('visitVisits')]);
        output.push(...data[key].map(item=>[item.label,item.visits]));
    }
    return output;
}
async function exportReport(req,res) {
    const period=model.parsePeriod(req.query);
    if(!period)return res.status(400).send(res.locals.tr('analyticsInvalidPeriod'));
    const data=await model.report(period);
    if(!data)return res.status(503).send(res.locals.tr('visitMigrationNeeded'));
    const format=req.path.endsWith('.xlsx')?'xlsx':'csv';
    const output=rows(data,res.locals.tr);
    const name='euromarket-visits-'+period.start+'-'+period.last;
    return analyticsExport.send(res,format,name,'Visits',output);
}
module.exports={online,exportReport};

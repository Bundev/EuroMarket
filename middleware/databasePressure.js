const {underPressure}=require('../services/performanceMetrics');
const {busy}=require('./httpErrors');

module.exports=function databasePressure(req,res,next){
    if(underPressure()){
        return busy(req,res);
    }
    next();
};

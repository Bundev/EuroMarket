const router=require('express').Router();
const csrf=require('../middleware/contactCsrf');
const visits=require('../services/siteVisits');

router.post('/api/site-presence',csrf,async(req,res,next)=>{
    try {
        res.set('Cache-Control','no-store');
        if(req.get('Origin')) {
            try {if(new URL(req.get('Origin')).host!==req.get('Host'))return res.sendStatus(403);}
            catch {return res.sendStatus(403);}
        }
        if(process.env.NODE_ENV==='test' && process.env.ANALYTICS_TEST_TRACKING!=='1')return res.sendStatus(204);
        await visits.heartbeat(req);
        return res.sendStatus(204);
    } catch(error){next(error);}
});
router.post('/api/seller-conversion',csrf,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const analytics=require('../services/sellerConversion');
    if(typeof req.body?.step!=='string'||!analytics.steps.includes(req.body.step))return res.sendStatus(400);
    try {await analytics.record(req,req.body.step);}
    catch(error){require('../services/logError')('SELLER_CONVERSION_STEP',error);}
    return res.sendStatus(204);
});
module.exports=router;

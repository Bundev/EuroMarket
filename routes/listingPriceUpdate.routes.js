const router=require('express').Router();
const auth=require('../middleware/auth');
const csrf=require('../middleware/contactCsrf');
const parse=require('../middleware/uploadListingTable');
const {createPhoneLimiter}=require('../middleware/phoneRateLimit');
const prices=require('../services/listingPriceUpdate');
const page=require('../controllers/listingPriceUpdate.controller');
const base='/my-listings/prices';
const previewLimiter=createPhoneLimiter({limit:5,keyFor:req=>String(req.session.user.id)});

router.use(base,auth);
router.get(base,page.handle(page.page));
router.get(base+'/export',page.handle(page.download));
router.get(base+'/:id',page.handle(page.page));
router.get(base+'/:id/status',page.handle(page.status));
router.get(base+'/:id/report.csv',page.handle(page.report));
router.post(base,csrf,previewLimiter,(req,res,next)=>{
    if(!prices.available())return res.sendStatus(404);
    next();
},parse,page.handle(page.upload));
router.post(base+'/selected',csrf,page.handle(async(req,res)=>{
    const selected=[req.body?.ids||[]].flat().map(prices.cleanId).filter(Boolean);
    if(!selected.length)return res.status(400).send(res.locals.tr('priceUpdateSelect'));
    res.redirect(303,base+'?ids='+encodeURIComponent([...new Set(selected)].join(',')));
}));
router.post(base+'/:id/confirm',csrf,page.handle(page.queue));
router.post(base+'/:id/undo',csrf,previewLimiter,page.handle(page.undo));
module.exports=router;

const router=require('express').Router();
const auth=require('../middleware/auth');
const csrf=require('../middleware/contactCsrf');
const {createPhoneLimiter}=require('../middleware/phoneRateLimit');
const page=require('../controllers/listingPhotoBatch.controller');
const base='/my-listings/photos';

router.use(base,auth);
router.get(base,page.handle(page.page));
router.get(base+'/export',page.handle(page.download));
router.get(base+'/:id',page.handle(page.page));
router.get(base+'/:id/status',page.handle(page.status));
router.get(base+'/:id/report.csv',page.handle(page.report));
router.get(base+'/:id/photo/:photoId',page.handle(page.photo));
router.post(base,csrf,createPhoneLimiter({limit:5,keyFor:req=>String(req.session.user.id)}),page.handle(page.upload));
router.post(base+'/selected',csrf,page.handle(async(req,res)=>{
    const ids=page.idsFrom([req.body.ids||[]].flat().join(','));
    if(!ids.length||ids.length>100)return res.status(400).send(res.locals.tr('priceUpdateSelect'));
    res.redirect(303,base+'?ids='+encodeURIComponent([...new Set(ids)].join(',')));
}));
router.post(base+'/:id/preview',csrf,page.handle(page.preview));
router.post(base+'/:id/confirm',csrf,page.handle(page.confirm));
module.exports=router;

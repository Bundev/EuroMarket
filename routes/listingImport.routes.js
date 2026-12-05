const router=require('express').Router();
const parse=require('../middleware/uploadListingTable');
const auth=require('../middleware/auth');
const csrf=require('../middleware/contactCsrf');
const controller=require('../controllers/listingImport.controller');
const importer=require('../services/listingImport');
const { createPhoneLimiter }=require('../middleware/phoneRateLimit');
const base='/my-listings/import';

router.use(base,auth);
router.get(base,controller.handle(controller.page));
router.get(base+'/template.csv',controller.handle(controller.template));
router.get(base+'/:id',controller.handle(controller.page));
router.get(base+'/:id/status',controller.handle(controller.status));
router.get(base+'/:id/report.csv',controller.handle(controller.report));
router.get(base+'/:id/photo/:photoId',controller.handle(controller.photo));
router.post(base+'/:id/photos',csrf,createPhoneLimiter({limit:3,keyFor:req=>String(req.session.user.id)}),controller.handle(controller.photos));
router.post(base,csrf,createPhoneLimiter({limit:5,keyFor:req=>String(req.session.user.id)}),(req,res,next)=>{
    if(!importer.usable())return res.sendStatus(404);
    next();
},parse,controller.handle(controller.upload));
router.post(base+'/:id/verify',csrf,controller.handle(controller.verify));
router.post(base+'/:id/queue',csrf,controller.handle(controller.queue));
module.exports=router;

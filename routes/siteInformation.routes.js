const router = require('express').Router();
const db = require('../config/db');
const csrf = require('../middleware/contactCsrf');
const admin = require('../middleware/admin');
const {createPhoneLimiter} = require('../middleware/phoneRateLimit');
const {pages} = require('../services/siteInfoPages');
const controller = require('../controllers/siteInformation.controller');
const model = require('../models/siteCommercial.model');
const ads = require('../services/siteAds');

for (const page of pages) router.get(page.path,(req,res)=>controller.publicPage(req,res,page));
const limit=createPhoneLimiter({limit:5,keyFor:req=>req.ip});
for (const kind of ['advertising','partners']) router.post('/'+kind,csrf,limit,controller.sendApplication(kind));
router.post('/advertising/impression',csrf,async (req,res)=>{
    await ads.measure(req,'impression');
    res.sendStatus(204);
});
router.get('/advertising/click/:token',async (req,res)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    const destination=await ads.measure(req,'click');
    if (!destination) return res.sendStatus(404);
    return res.redirect(303,destination);
});
const publicUse="AND (EXISTS(SELECT 1 FROM site_information_revisions r WHERE r.state='published' AND JSON_EXTRACT(r.content,'$.image')=i.id) "+
    "OR EXISTS(SELECT 1 FROM site_ad_campaigns a JOIN site_ad_placements p ON p.code=a.placement AND p.enabled=1 "+
    "JOIN site_commercial_requests r ON r.id=a.request_id AND r.kind='advertising' AND r.status='approved' "+
    "WHERE a.image_id=i.id AND a.status IN ('active','scheduled') AND UTC_TIMESTAMP()>=a.starts_at AND UTC_TIMESTAMP()<a.ends_at))";
function image(staff=false) {
    return async (req,res)=>{
        if (!/^[1-9]\d{0,9}$/.test(req.params.id)) return res.sendStatus(404);
        const result=await model.whenInstalled(async()=>{
            const [[row]]=await db.execute('SELECT i.bytes FROM site_public_images i WHERE i.id=? '+(staff?'':publicUse),[req.params.id]);
            return row;
        },null);
        if (!result) return res.sendStatus(404);
        res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}).type('image/webp').send(result.bytes);
    };
}
router.get('/site-info/image/:id',image());
router.get('/admin/site-info/image/:id',admin.withoutCounters,image(true));
module.exports = router;

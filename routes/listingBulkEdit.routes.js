const router = require('express').Router();
const auth = require('../middleware/auth');
const csrf = require('../middleware/contactCsrf');
const upload = require('../middleware/uploadListing');
const { createPhoneLimiter } = require('../middleware/phoneRateLimit');
const controller = require('../controllers/listingBulkEdit.controller');
const handle = fn => (req,res,next) => Promise.resolve(fn(req,res)).catch(error => {
    if ([400,403,404,409].includes(error.status)) return res.status(error.status).send(res.locals.tr(error.message));
    next(error);
});
const base = '/my-listings/bulk-edit';
router.get(base, auth, handle(controller.page));
router.post(base + '/selected', auth, csrf, handle(controller.selectedPost));
router.post(base, auth, csrf, createPhoneLimiter({limit:3,keyFor:req=>String(req.session.user.id)}),
    upload.array('images',10,100), handle(controller.update));
module.exports = router;

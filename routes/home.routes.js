const express = require('express');
const router = express.Router();
const homeController = require('../controllers/home.controller');
const slider = require('../services/homeSlider');
const csrf = require('../middleware/contactCsrf');
const {createPhoneLimiter} = require('../middleware/phoneRateLimit');

router.get('/', homeController.index);
router.get('/home-slider/image/:id',slider.image);
router.post('/api/home-slider/measure',csrf,createPhoneLimiter({limit:200,windowMs:60000,keyFor:req=>req.ip}),slider.measure);
router.get('/recommendations', homeController.feed);
router.get('/privacy', (req,res)=>res.render('pages/privacy'));

module.exports = router;

const express = require('express');
const router = express.Router();

const homeController = require('../controllers/home.controller');

router.get('/', homeController.index);
router.get('/recommendations', homeController.feed);
router.get('/privacy', (req,res)=>res.render('pages/privacy'));

module.exports = router;

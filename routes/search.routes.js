
const express = require('express');
const router = express.Router();

const searchController = require('../controllers/search.controller');
const { createPhoneLimiter } = require('../middleware/phoneRateLimit');

router.get('/search', searchController.searchPage);
router.get('/api/search/suggestions', createPhoneLimiter({ limit: 45, windowMs: 60_000 }), searchController.suggestions);
router.get('/category/:slug', searchController.searchPage);

router.get(['/market/:market','/market/:market/city/:city','/market/:market/category/:slug',
    '/market/:market/city/:city/category/:slug'], searchController.searchPage);

module.exports = router;

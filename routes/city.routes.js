const logError = require('../services/logError');
const { translate } = require('../services/i18n');

const express = require('express');
const router = express.Router();

const cityModel = require('../models/city.model');

router.get('/api/cities', async (req, res) => {
    const tr = res.locals?.tr ?? (key => translate('ru', key));
    try {
        const countryId = Number(req.query.country_id);

        if (!Number.isSafeInteger(countryId) || countryId <= 0) {
            return res.status(400).json({
                error: tr('invalidCountry')
            });
        }

        const cities = await cityModel.getCitiesByCountry(countryId);

        res.json(cities);

    } catch (error) {
        logError('Ошибка получения городов:', error);
        res.status(500).json({
            error: tr('serverErrorShort')
        });
    }
});

module.exports = router;

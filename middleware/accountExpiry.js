const { expireDue } = require('../models/accountRestriction.model');

module.exports = async function accountExpiry(req, res, next) {
    try {
        await expireDue();
        next();
    } catch (error) {
        next(error);
    }
};

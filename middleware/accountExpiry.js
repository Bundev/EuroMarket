const { expireDue } = require('../models/accountRestriction.model');

let pending;

module.exports = async function accountExpiry(req, res, next) {
    if (req.internalSeoAudit) return next();
    try {
        pending ||= expireDue().finally(()=>{pending=null;});
        await pending;
        next();
    } catch (error) {
        next(error);
    }
};

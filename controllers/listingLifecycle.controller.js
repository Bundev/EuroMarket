const lifecycle = require('../models/listingLifecycle.model');
const { flash } = require('../middleware/toasts');
const { translate } = require('../services/i18n');

async function change(req, res) {
    const tr = res.locals?.tr ?? ((key, params) => translate('ru', key, params));
    const { action, ids, request_key: key } = req.body || {};
    const selected = Array.isArray(ids) ? ids : ids === undefined ? [] : [ids];
    if (!['renew', 'bump', 'archive', 'restore'].includes(action) || !selected.length || selected.length > 50 ||
        (action === 'bump' && selected.length !== 1) ||
        selected.some(id => typeof id !== 'string' || !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 4294967295) ||
        typeof key !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)) {
        return res.status(400).send(tr('bulkListingsSelection'));
    }
    const idsToUpdate = [...new Set(selected.map(Number))].sort((a,b) => a-b);
    const result = await lifecycle.apply(req.session.user.id, action, idsToUpdate, key);
    if (result.verificationRequired) return res.status(403).send(tr('emailVerificationRequired'));
    if (result.forbidden) return res.sendStatus(403);
    if (result.conflict) return res.status(409).send(tr('reloadAndRetry'));
    const skipped = Object.values(result.skipped).reduce((sum, count) => sum + count, 0);
    const reasons = Object.entries(result.skipped)
        .map(([reason, count]) => (res.locals?.uiText?.(reason) ?? reason) + ' (' + count + ')').join(', ');
    const deadline = result.deadline ? ' ' + tr('listingsNewDeadline', { deadline: result.deadline }) : '';
    const review = action === 'restore' && result.done ? ' ' + tr('restoredListingsInReview') : '';
    const summary = tr('listingsOperationSummary', { done: result.done, skipped });
    flash(req, skipped ? 'warning' : 'success', summary +
        (reasons ? ' ' + reasons + '.' : '') + deadline + review);
    res.redirect(303, '/my-listings');
}

module.exports = { change };

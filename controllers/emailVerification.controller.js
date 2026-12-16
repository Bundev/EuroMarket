const db = require('../config/db');
const verification = require('../services/emailVerification');
const access = require('../services/emailAccess');
const mail = require('../services/siteMail');
const reminders = require('../services/emailReminders');
const { safeReturn } = require('../services/i18n');
const { flash } = require('../middleware/toasts');

const context = res => ({ brand: res.locals.siteBranding, language: res.locals.contentLocale.language, origin: res.locals.publicOrigin });
const profilePath = '/profile/email';
const adminPath = '/admin/system/email';

async function render(req, res, error) {
    res.set('Cache-Control', 'no-store');
    const info = await verification.status(req.session.user.id);
    if (!info) return res.status(503).send(res.locals.tr('emailFeatureUnavailable'));
    if (error?.retryAfter) res.set('Retry-After', String(error.retryAfter));
    const security=require('../services/accountSecurity');
    const factorRequired=await security.enabled()&&await security.factorEnabled(db,req.session.user.id);
    return res.status(error?.status || 200).render('pages/email-verification', { info, emailError: error?.key,factorRequired });
}

async function perform(req, res, action) {
    try {
        const id = req.session.user.id;
        if (action === 'confirm') {
            await verification.confirm({ id, ip: req.ip, code: req.body?.code });
            flash(req, 'success', res.locals.tr('emailVerified'));
            return res.redirect(303, '/profile');
        }
        const security=require('../services/accountSecurity');
        const verifyFactor=action==='change'&&await security.enabled()?async connection=>{
            const current=await security.lockUser(connection,id);
            if(!current||current.security_epoch!==req.session.securityEpoch||
                await security.factorEnabled(connection,id)&&!await security.consumeFactor(connection,id,req.body?.factor))
                throw verification.fault('securityCheckFailed',403);
        }:null;
        await verification.issue({ id, ip: req.ip, purpose: action, nextEmail: req.body?.email, verifyFactor,
            password: req.body?.password, context: context(res), mock: req.app.locals.testEmailSend });
        flash(req, 'success', res.locals.tr('emailCodeSent'));
        return res.redirect(303, profilePath);
    } catch (error) {
        if (!error.key) throw error;
        return render(req, res, error);
    }
}

async function dismissReminder(req, res) {
    await reminders.dismiss(req.session.user.id);
    res.redirect(303, safeReturn(req.body?.return_to));
}

async function adminPage(req, res, reminderError = false) {
    if (reminderError) res.locals.adminCounts ??= await require('../models/admin.model').counters();
    const installed = Boolean(await access.rollout());
    const [errors] = installed ? await db.query(
        'SELECT operation,reason,created_at FROM email_delivery_errors ORDER BY id DESC LIMIT 30') : [[]];
    const reminderSettings = installed ? await reminders.settings() : null;
    res.status(reminderError ? 400 : 200).render('admin/email-settings', {
        config: mail.settings(), errors, installed, smtpCheck: req.session.smtpCheck, reminderSettings, reminderError
    });
}

async function saveReminders(req, res) {
    if (!await reminders.settings()) return res.status(503).send(res.locals.tr('emailReminderMigration'));
    if (!await reminders.configure(res.locals.admin, req.body || {})) return adminPage(req, res, true);
    flash(req, 'success', res.locals.tr('saved'));
    res.redirect(303, adminPath);
}

async function audit(admin, action, targetId, result) {
    await db.execute(
        "INSERT INTO admin_logs(admin_id,admin_name,action_key,action,target_id,reason,before_state,after_state) VALUES (?,?,UUID(),?,?,'','{}',?)",
        [admin.id, admin.name, action, targetId, JSON.stringify({ result })]
    );
}

async function adminOperation(req, res) {
    const admin = res.locals.admin;
    const operation = req.params.operation;
    if (!['connection', 'test'].includes(operation)) return res.sendStatus(404);
    if (!await access.rollout()) return res.status(503).send(res.locals.tr('emailFeatureUnavailable'));
    let result;
    try {
        await verification.budget([['smtp-admin-' + operation, admin.id, 5], ['smtp-ip-' + operation, req.ip, 15]]);
        if (operation === 'connection') {
            await mail.verify(req.app.locals.testEmailVerify);
            req.session.smtpCheck = true;
        } else {
            const [[row]] = await db.execute("SELECT email FROM users WHERE id=? AND role='admin' AND status='active'", [admin.id]);
            const details = context(res);
            await mail.send({ ...mail.render({ ...details, to: row?.email }), brandName: details.brand.name }, req.app.locals.testEmailSend);
        }
        result = 'ok';
    } catch (error) {
        if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
        if (error.key) return res.status(error.status).send(res.locals.tr(error.key));
        result = await mail.recordError(operation, error);
        if (operation === 'connection') req.session.smtpCheck = false;
    }
    await audit(admin, 'email_smtp_' + operation, admin.id, result);
    flash(req, result === 'ok' ? 'success' : 'error', res.locals.tr(result === 'ok' ? 'emailSmtpSuccess' : 'emailDeliveryFailed'));
    res.redirect(303, adminPath);
}

async function adminResend(req, res) {
    const id = /^[1-9]\d{0,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
    if (!id || id > 4294967295) return res.sendStatus(404);
    try {
        await verification.budget([['resend-admin', res.locals.admin.id, 12]]);
        await verification.issue({ id, ip: req.ip, context: context(res), preferRecipientLanguage: true, mock: req.app.locals.testEmailSend });
        await audit(res.locals.admin, 'email_admin_resend', id, 'ok');
        flash(req, 'success', res.locals.tr('emailCodeSent'));
    } catch (error) {
        if (!error.key) throw error;
        if (error.key === 'emailDeliveryFailed') await audit(res.locals.admin, 'email_admin_resend', id, 'delivery_failed');
        if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
        flash(req, 'error', res.locals.tr(error.key));
    }
    res.redirect(303, '/admin/users?search=' + id);
}

function registration(req, res, id) {
    const options = { id, ip: req.ip, context: context(res), mock: req.app.locals.testEmailSend };
    setImmediate(() => verification.issue(options).catch(error => {
        if (!error.key) require('../services/logError')('EMAIL_VERIFICATION', error);
    }));
}

module.exports = { render, perform, dismissReminder, adminPage, saveReminders, adminOperation, adminResend, registration };

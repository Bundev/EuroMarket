const logError = require('../services/logError');

const { getAuthSecurity, normalizedEmail } = require('../services/authSecurity');
const { flash, browserRequest } = require('../middleware/toasts');
const {
    createUser,
    findByEmail,
    verifyPassword
} = require('../models/user.model');
const { translate } = require('../services/i18n');
function registered(req, res) {
    const tr = res.locals?.tr ?? (key => translate('ru', key));
    if (!browserRequest(req)) return res.status(201).send(tr('authRegistrationAccepted') + ' <a href="/login">' + tr('login') + '</a>');
    flash(req, 'success', translate('ru', 'authRegistrationAccepted'));
    return res.redirect(303, '/login');
}

// Страница регистрации
async function registerPage(req, res) {
    res.set('Cache-Control', 'no-store');
    const referralProgram = !req.session?.user && !req.session?.restrictedUserId &&
        (await require('../models/referral.model').settings())?.enabled;
    const referralCode = referralProgram ? require('../services/registrationSources').code(req.query.ref) : '';
    res.render('pages/register', { referralProgram, referralCode });
}

// Регистрация пользователя
async function register(req, res) {
    try {
        const { name, email, password, profile_website:website } = req.body || {};
        if(website){
            require('../services/antiFraud').observe('mass_activity',{ip:req.ip,key:'registration-form:'+Math.floor(Date.now()/60000)});
            return registered(req,res);
        }

        if (
            typeof name !== 'string' ||
            typeof email !== 'string' ||
            typeof password !== 'string' ||
            !name.trim() ||
            name.trim().length > 100 ||
            email.length > 255 ||
            !require('../services/siteMail').address(email.trim()) ||
            password.length < 8 ||
            Buffer.byteLength(password, 'utf8') > 72
        ) {
            return res.status(400).send(res.locals.tr?.('authRegisterInvalid') || 'Некорректные данные регистрации');
        }

        const trackRegistration = await require('../services/registrationAttribution').registrationHook(req);
        const reminders = require('../services/emailReminders');
        const onCreate = await reminders.settings() ? async (connection, id) => {
            if (trackRegistration) await trackRegistration(connection, id);
            await reminders.register(connection, id);
        } : trackRegistration;
        const userId=await createUser({ name, email, password, onCreate });
        require('../services/antiFraud').observe('register',{account:userId,key:userId,ip:req.ip});
        require('../services/sellerConversion').observe(req,userId);
        require('../services/seoGa4').record(req,'sign_up');
        require('../services/seoOrganicConversions').observe(req,'registration');
        require('./emailVerification.controller').registration(req, res, userId);

        registered(req, res);
    } catch (error) {
        if (
            error.message === 'EMAIL_EXISTS' ||
            error.code === 'ER_DUP_ENTRY'
        ) {
            return registered(req, res);
        }
        getAuthSecurity().respond(res, error);
    }
}

// Страница входа
async function loginPage(req, res) {
    res.set('Cache-Control', 'no-store');
    res.render('pages/login',{accountSecurityEnabled:await require('../services/accountSecurity').enabled()});
}

// Вход пользователя
async function login(req, res) {
    try {
        const { email, password } = req.body || {};

        if (
            typeof email !== 'string' ||
            typeof password !== 'string' ||
            !email.trim() ||
            email.length > 255 ||
            !password ||
            Buffer.byteLength(password, 'utf8') > 72
        ) {
            await getAuthSecurity().finish(req, null);
            return res.status(401).send(res.locals.tr?.('authInvalid') || 'Неверный email или пароль');
        }

        const user = await findByEmail(normalizedEmail(email));

        const dummyHash =
            '$2b$12$C6UzMDM.H6dfI/f/IKcEeO6QJpZy1nVbWcv16O3MHuvb6jVWeIt4G';

        const validPassword = await verifyPassword(
            password,
            user ? user.password_hash : dummyHash
        );

        if (!user || !validPassword) {
            await getAuthSecurity().finish(req, false);
            require('../services/antiFraud').observe('login_failed',{account:user?.id,ip:req.ip,login:email});
            return res.status(401).send(res.locals.tr?.('authInvalid') || 'Неверный email или пароль');
        }
        await getAuthSecurity().finish(req, true);
        return await require('./accountSecurity.controller').afterPassword(req,res,user);
    } catch (error) {
        getAuthSecurity().respond(res, error);
    }
}

// Выход пользователя
async function logout(req, res) {
    await require('../services/accountSecurity').retire(req);
    const selectedCountry = req.session.selectedCountry;
    // regenerate destroys the authenticated SID, then creates a clean guest session.
    req.session.regenerate((error) => {
        if (error) {
            logError('Ошибка выхода:', error);
            return res.status(500).send((res.locals?.tr?.('serverErrorShort') ?? translate('ru', 'serverErrorShort')));
        }

        req.session.selectedCountry = selectedCountry;
        flash(req, 'success', 'Вы вышли из аккаунта.');
        req.session.save(error => {
            if (error) return res.status(500).send((res.locals.tr?.('logoutNoticeSaveFailed') ?? 'Не удалось сохранить сообщение о выходе.'));
            res.redirect('/');
        });
    });
}

module.exports = {
    registerPage,
    register,
    loginPage,
    login,
    logout
};

const branding = require('../services/siteBranding');
const i18n = require('../services/i18n');
const market = require('../services/marketSettings');
const adminPath = path => /^\/admin(?:\/|\?|$)/i.test(path);
const formats = Object.fromEntries(i18n.keys.map(language=>[language,{
    number:new Intl.NumberFormat(language),date:new Intl.DateTimeFormat(language),plural:new Intl.PluralRules(language)
}]));
const currencyFormats = new Map();
function formatMoney(language, amount, currency) {
    const key = language + ':' + currency;
    if(!currencyFormats.has(key)) {
        if(currencyFormats.size>=64) currencyFormats.delete(currencyFormats.keys().next().value);
        currencyFormats.set(key,new Intl.NumberFormat(language,{style:'currency',currency}));
    }
    return currencyFormats.get(key).format(Number(amount));
}
const cookieName = admin => admin ? 'em_admin_locale' : 'em_locale';
function remember(req,res,language,admin = false) {
    res.cookie(cookieName(admin),language,{ httpOnly:true,sameSite:'lax',secure:req.secure,maxAge:180*86400*1000 });
}

async function route(req,res,next) {
    const settings = req.marketSettings = await market.publicLanguages();
    const match = /^\/([a-z]{2})(?=\/|\?|$)/.exec(req.url);
    if (match && i18n.valid(match[1]) && ['GET','HEAD'].includes(req.method)) {
        let target = req.url.slice(match[0].length);
        if (!target.startsWith('/')) target = '/' + target;
        if (i18n.publicPath(target.split('?')[0])) {
            if (!settings.public.includes(match[1])) return res.redirect(302,i18n.prefix(settings.publicDefault,target));
            req.url = target;
            req.explicitLocale = match[1];
            req.session.locale = match[1];
            req.session.localeOverride = true;
            if (!req.session.user && !req.internalSeoAudit) remember(req,res,match[1]);
        }
    }
    next();
}

const clientKeys = ['moveEditorPhotoLeft', 'moveEditorPhotoRight', 'makeEditorPhotoCover', 'editorPhotoAlreadyCover', 'removeEditorPhoto', 'editorSaveConnection', 'editorSaveUnconfirmed',
    'carrierSaveUnconfirmed', 'deliveryRemoveUnavailable', 'deliveryReviewCountryCosts', 'closeMenu', 'openMenu', 'unreadMessagesLabel', 'messages',
    'toastDone', 'toastError', 'toastWarning', 'toastInformation', 'notificationSignIn', 'notificationRefreshFailed',
    'chatSent','chatRetry','inCompare','compareAction','clearComparePrompt','selectCountryFirst','serviceDeliveryPrompt','carrierCountryPrompt','carrierCountryNotice','deliveryAmountMissing','previousCarrier','followSeller','unfollowSeller','followFailed','draftSavedLocal','draftSavingLocal','draftSaveError','cityLoading','savedCityUnavailable','cityReload','deliveryAskSeller','optionalCity','showItemInPhotos','readStatus','sending','saved','couldNotSendMessage','failedFavorite','retryConnection','compareLimit',
    'photoCover', 'numberedListingPhoto', 'newPhoto', 'listingPhotos', 'listingPhoto', 'imageTooLarge', 'invalidImageFormat', 'photoLimit', 'chooseCity', 'untitled', 'noPrice', 'savingListing', 'savingFailed', 'send',
    'compare', 'compareSelection', 'followRetry', 'reloadAndRetry', 'delivery', 'free', 'negotiable',
    'adminCarrierSaveFailed', 'categoryMatches', 'disputePhotoLimit', 'openDisputeFailed', 'submitDisputeFailed', 'favoritesEmptyPage', 'cityInputPrompt', 'noCitiesAvailable', 'removePhotoAfterSave', 'categoryChangeDiscard', 'staleDraftVersion', 'draftChangedOtherTab', 'saveListingFirst', 'loadingAction', 'uploadListingSaveFailed',
    'uploadCompletionFailed', 'noNotifications', 'readOne', 'loadingSellerContact', 'sellerPhoneUnavailable', 'phoneRequestLimit', 'phoneLoadFailed', 'signInToAccount', 'dismissToast',
    'choose', 'categoriesNotFound', 'sending', 'cityChooseCountry', 'cityLoadingLegacy', 'legacyPhotoLimit', 'legacyPhotoFormats', 'legacyPhotoSize', 'legacyEditorPhotoLimits', 'legacyEditorMaxPhotos', 'photosStoredOnSubmit', 'editorStepWord', 'counterOf', 'characterUnit', 'photoCounterOfTen',
    'pendingPhotoRemoval', 'duplicatesSkipped', 'listingConnectionLost', 'cityLoadError'];

const toastKeys=['favoriteAdded','favoriteRemoved','messageSent','followed','unfollowed','notificationsEnabled','notificationsDisabled','followSettingsFailed'];
const clientText=Object.fromEntries(i18n.keys.map(language=>[language,{
    toastTranslations:Object.fromEntries(toastKeys.flatMap(key=>{
        const label=i18n.translate(language,key);
        return [[key,label],[i18n.translate('ru',key),label]];
    })),
    clientTranslations:Object.fromEntries(clientKeys.map(key=>[i18n.translate('ru',key),i18n.translate(language,key)]))
}]));
for(const text of Object.values(clientText)) text.clientTranslationsJSON=JSON.stringify(text.clientTranslations);

function bind(req,res,preferred) {
    const settings = req.marketSettings || market.legacy;
    const admin = adminPath(req.path);
    const choices = admin ? settings.admin : settings.public;
    const fallback = admin ? settings.adminDefault : settings.publicDefault;
    const stored = new RegExp('(?:^|;\\s*)'+cookieName(admin)+'=([a-z]{2})(?=;|$)').exec(req.get('Cookie') || '')?.[1];
    const preference = admin ? [req.session.adminLocale,stored] :
        [req.explicitLocale,req.session.localeOverride && req.session.locale,preferred,req.session.locale,stored];
    const selected = preference.find(Boolean);
    const language = preference.find(value=>choices.includes(value)) ||
        (!selected && !settings.configured && i18n.accept(req.get('Accept-Language'),choices)) || fallback;
    if (!admin && choices.includes(preferred) && !req.session.localeOverride) req.session.locale = preferred;
    // Pre-CSRF and throttled authentication requests reuse the last brand without querying the database.
    res.locals.siteBranding ??= branding.cached();
    res.locals.brandImage = slot => branding.imageUrl(res.locals.siteBranding, slot);
    const brandParams = { siteName: res.locals.siteBranding.name };
    Object.assign(res.locals, {
        contentLocale:i18n.locale(language), explicitLocale:req.explicitLocale,
        publicLanguages:settings.public, publicDefault:settings.publicDefault,
        languageChoices:Object.fromEntries(choices.map(code=>[code,i18n.languages[code]])),
        tr:(key,params) => i18n.translate(language,key,{ ...params, ...brandParams }),
        ...clientText[language],
        uiText:value => i18n.localText(language,value,brandParams),
        countryName:(code,fallback) => i18n.countryName(language,code,fallback),
        listingModerationReason:value => i18n.listingModerationReason(language,value),
        adminAuditReason:(action,value) => i18n.adminAuditReason(language,action,value),
        localPath:path => req.explicitLocale || language !== 'ru' ? i18n.prefix(language,path) : path,
        localeReturn:i18n.safeReturn(req.url),
        number:value => formats[language].number.format(value),
        date:value => formats[language].date.format(new Date(value)),
        plural:(value,forms) => forms[formats[language].plural.select(value)] || forms.other,
        money:(amount,currency) => formatMoney(language,amount,currency)
    });
    res.vary('Accept-Language');
    res.vary('Cookie');
    res.set('Content-Language',language);
}

module.exports = { route, bind, remember, adminPath };

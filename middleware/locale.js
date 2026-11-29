const i18n = require('../services/i18n');
const cookieName = 'em_locale';
function remember(req,res,language) {
    res.cookie(cookieName,language,{ httpOnly:true,sameSite:'lax',secure:req.secure,maxAge:180*86400*1000 });
}

function route(req,res,next) {
    const match = /^\/([a-z]{2})(?=\/|\?|$)/.exec(req.url);
    if (match && i18n.valid(match[1]) && ['GET','HEAD'].includes(req.method)) {
        let target = req.url.slice(match[0].length);
        if (!target.startsWith('/')) target = '/' + target;
        if (i18n.publicPath(target.split('?')[0])) {
            req.url = target;
            req.explicitLocale = match[1];
            req.session.locale = match[1];
            req.session.localeOverride = true;
            if (!req.session.user) remember(req,res,match[1]);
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

function bind(req,res,preferred) {
    const stored = /(?:^|;\s*)em_locale=([a-z]{2})(?=;|$)/.exec(req.get('Cookie') || '')?.[1];
    const language = req.explicitLocale || (req.session.localeOverride && i18n.valid(req.session.locale) && req.session.locale) ||
        (i18n.valid(preferred) && preferred) || (i18n.valid(req.session.locale) && req.session.locale) ||
        (i18n.valid(stored) && stored) ||
        i18n.accept(req.get('Accept-Language')) || 'ru';
    if (i18n.valid(preferred) && !req.session.localeOverride) req.session.locale = preferred;
    Object.assign(res.locals, {
        contentLocale:i18n.locale(language), explicitLocale:req.explicitLocale, languageChoices:i18n.languages,
        tr:(key,params) => i18n.translate(language,key,params),
        toastTranslations:Object.fromEntries(['favoriteAdded','favoriteRemoved','messageSent','followed','unfollowed','notificationsEnabled','notificationsDisabled','followSettingsFailed'].flatMap(key => {
            const label = i18n.translate(language,key);
            return [[key,label],[i18n.translate('ru',key),label]];
        })),
        clientTranslations:Object.fromEntries(clientKeys.map(key =>
            [i18n.translate('ru',key),i18n.translate(language,key)])),
        uiText:value => i18n.localText(language,value),
        countryName:(code,fallback) => i18n.countryName(language,code,fallback),
        listingModerationReason:value => i18n.listingModerationReason(language,value),
        adminAuditReason:(action,value) => i18n.adminAuditReason(language,action,value),
        localPath:path => req.explicitLocale || language !== 'ru' ? i18n.prefix(language,path) : path,
        localeReturn:i18n.safeReturn(req.url),
        number:value => new Intl.NumberFormat(language).format(value),
        date:value => new Intl.DateTimeFormat(language).format(new Date(value)),
        plural:(value,forms) => forms[new Intl.PluralRules(language).select(value)] || forms.other,
        money:(amount,currency) => new Intl.NumberFormat(language,{ style:'currency',currency }).format(Number(amount))
    });
    res.vary('Accept-Language');
    res.vary('Cookie');
    res.set('Content-Language',language);
}

module.exports = { route, bind, remember };

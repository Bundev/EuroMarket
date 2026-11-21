# EuroMarket — пакет локализации №6

**Статус INCOMPLETE.** Закрыты все 82 задачи исходной очереди переводов и 33 дополнительных записи после проверки EJS-вывода. В исходной очереди осталось 347 открытых контекстов. Текущий строгий аудит содержит 331 спорное совпадение и возвращает код 1. Сопоставление исходных и текущих ID сохранено отдельно.

В словаре 879 ключей (+111). Дополнительно локализованы шесть динамических подписей тостов и ошибок получения уведомлений. Обычный аудит, регрессии аудитора и десять интеграционных наборов прошли. Chrome проверил 21 маршрут и автосохранение черновика на восьми языках. [Функциональная проверка](I18N_FUNCTIONAL_CHECK.md) · [Chrome](I18N_VISUAL_CHECK.md)

Исходный замер: 768 ключей, 465 спорных совпадений строгого режима и 70 технических совпадений. В исходной очереди 82 записи на перевод и 380 на проверку контекста. Рабочее дерево уже содержало изменения предыдущих этапов.

| ID | Исходный файл | Текст | Ключ |
|---|---|---|---|
| `7acfb9b067b8984e6f005a92` | models/deal.model.js | Объявление недоступно для покупки. | `purchaseUnavailable` |
| `6161713bd3ba4a0820386619` | models/deal.model.js | Объявление недоступно для покупки. | `purchaseUnavailable` |
| `c31f309d42b532ba0fca3124` | models/deal.model.js | Этот запрос на покупку уже отправлен. | `purchaseAlreadyRequested` |
| `92cfa8abafd5f7af9bb69b4e` | models/deal.model.js | Объявление недоступно для покупки. | `purchaseUnavailable` |
| `3c250faa5e9f7716b690b819` | models/deal.model.js | У вас уже есть открытый запрос по этому объявлению. | `purchaseRequestStillOpen` |
| `73e711c70955f0dee51c83b1` | models/deal.model.js | Объявление уже зарезервировано. | `listingAlreadyReserved` |
| `f09dbcb96c2a58b9d7c1fa60` | models/deal.model.js | Договорённость больше недоступна. | `agreementUnavailable` |
| `be289cda17f6abaf88ac6ae5` | models/deal.model.js | Подтверждение и отмена недоступны до закрытия спора. | `dealBlockedByDispute` |
| `15dab1155b02c16fc1ef2210` | models/deal.model.js | Другая сторона уже подтвердила передачу товара. | `otherAlreadyConfirmed` |
| `3b493aa0f25de7b33882fa5f` | models/deal.model.js | Сделка приостановлена. Проверьте состояние объявления и аккаунтов. | `dealPausedCheckAccounts` |
| `2c82a6972e3bf2208ce94e62` | models/deal.model.js | Объявление уже зарезервировано. | `listingAlreadyReserved` |
| `8569c14cc9ecc465207466f5` | models/deal.model.js | Вы уже подтвердили передачу товара. | `handoverAlreadyConfirmed` |
| `a394c4b66bae5fcdb936d698` | models/deal.model.js | Это действие недоступно для вашей роли или текущего статуса сделки. | `dealActionUnavailable` |
| `febe307531eda01b7f8053a8` | models/dispute.model.js | По этой сделке уже открыт спор. | `dealAlreadyDisputed` |
| `4a2d4014a8401aaadda0e7e7` | models/dispute.model.js | Спор уже закрыт. | `disputeAlreadyClosed` |
| `85f80d5cdf7cb31e8cc9be4e` | models/dispute.model.js | Спор изменился. Обновите страницу перед принятием решения. | `disputeChangedBeforeDecision` |
| `69019c3245de0a5c1c382d8d` | models/negotiation.model.js | Переговоры не найдены. | `negotiationNotFound` |
| `ba14f772d2c550afc6912300` | models/negotiation.model.js | Объявление недоступно для торга. | `listingOffersUnavailable` |
| `384a0b5f48354c25e9b1c9d0` | models/negotiation.model.js | Объявление недоступно для торга. | `listingOffersUnavailable` |
| `6bebceb506eca9382a6354c6` | models/negotiation.model.js | Объявление недоступно для торга. | `listingOffersUnavailable` |
| `27f8fc63e0169372e60e2650` | models/negotiation.model.js | Объявление зарезервировано. | `listingReserved` |
| `e2cdb90b0f31535479a81f3a` | models/negotiation.model.js | Объявление недоступно для торга. | `listingOffersUnavailable` |
| `5859111547e2cab71b4926b6` | models/negotiation.model.js | Обновите страницу объявления. | `reloadListing` |
| `dfe0ca07a58a6e4d139a222d` | models/negotiation.model.js | По этому объявлению уже идут переговоры. | `negotiationAlreadyOpen` |
| `47865b44e604f5f0415d76bd` | models/negotiation.model.js | Новое предложение можно отправить через 24 часа после отказа. | `offerRetryAfterRejection` |
| `07eaad03e40b6eb3bc7a6ab8` | models/negotiation.model.js | Предложение изменилось или больше недоступно. Обновите страницу. | `offerChangedOrUnavailable` |
| `d9b356e5954785f24aba28f0` | models/negotiation.model.js | Лимит встречных цен достигнут. Примите или отклоните предложение. | `counterofferLimit` |
| `1f51ae77424c32039d81e787` | models/negotiation.model.js | Переговоры не найдены. | `negotiationNotFound` |
| `1bc5298c731b130495836c08` | services/breadcrumbs.js | Сделки | `accountDeals` |
| `c1013e0b081550f194b1dc54` | services/breadcrumbs.js | Журнал действий | `adminActionLog` |
| `b576804eab410fb1b024625e` | services/breadcrumbs.js | Редактирование профиля | `editProfileTitle` |
| `e6df0ee3ffd3944681ac9ff1` | services/breadcrumbs.js | Статистика | `accountStats` |
| `b7ebc20083073d9139c7c0de` | services/breadcrumbs.js | Новый поиск | `newSavedSearch` |
| `e8cb600bf3d142a0dfeda5bf` | services/breadcrumbs.js | Диалог | `conversation` |
| `eb819ba58f06d1e29de593f3` | services/breadcrumbs.js | Сделка | `deal` |
| `370e4753ac3899479a037017` | services/breadcrumbs.js | Переговоры | `negotiations` |
| `c0bfc096679566a1ece6fabc` | services/breadcrumbs.js | На продавцов | `reportsAboutSellers` |
| `7147e6d7e6a7e0bd56ac3698` | services/breadcrumbs.js | На отзывы | `reportsAboutReviews` |
| `8d86ad76b880163915e4cb83` | services/breadcrumbs.js | Отзыв | `singleReview` |
| `e2cee1e564b922d64d86c11e` | services/breadcrumbs.js | Карточка пользователя | `userRecord` |

## Ответы контроллеров

| Файлы | Текст | Ключ | ID |
|---|---|---|---|
| controllers/adminCategory.controller.js | Проверьте название, код, родителя, описание и значок категории. | `categorySettingsInvalid` | f1c141a4de747e204b2f5d3e |
| controllers/auth.controller.js | Не удалось сохранить сообщение о выходе. | `logoutNoticeSaveFailed` | ae0a9e96742e4790647e2603 |
| controllers/deal.controller.js | Обновите страницу и повторите запрос на покупку. | `purchaseRetry` | 1670041ae89b9c7ef675b5a2 |
| controllers/deliveryCarrier.controller.js | Проверьте название, код, статус и страны перевозчика. | `carrierFieldsInvalid` | 3442bb5b0298d5a613c7bd03 |
| controllers/dispute.controller.js | Выберите причину спора. | `disputeReasonRequired` | 6cae3eda62fd300116d3c197 |
| controllers/follow.controller.js | Повторите действие. | `retryAction` | cc63dd87b34a189dcd85abd6 |
| controllers/listing.controller.js | Публикация ограничена. Обновите страницу и проверьте статус объявления. | `publicationStatusConflict` | 374d878bb3cb0caa01a8de75 |
| controllers/listingLifecycle.controller.js | Выберите от 1 до 50 объявлений и допустимое действие. | `bulkListingsSelection` | a290911666e81ee22ab94a12 |
| controllers/listingModeration.controller.js | Проверьте фильтры очереди. | `invalidModerationFilters` | 4c71daaa374a3e3c560b175f |
| controllers/listingModeration.controller.js | Проверьте версию объявления и укажите причину отклонения. | `moderationCheckVersionAndReason` | e3c55fc87b916c0102983402 |
| controllers/listingModeration.controller.js | Фотография отсутствует или повреждена. Попросите продавца заменить её. | `moderationBadPhoto` | c6ecbeaf80fdeab127e0578f |
| controllers/listingModeration.controller.js | Проверка фотографий занята. Повторите попытку. | `photoCheckBusy` | 7a8a70c1456ec679ed2ac853 |
| controllers/message.controller.js | Войдите в аккаунт. | `signInRequired` | 40c302b2c6c066b4a9a43053 |
| controllers/message.controller.js | Аккаунт недоступен. | `accountUnavailable` | 48c7afc286fd11af522a163b |
| controllers/recentlyViewed.controller.js | Некорректный номер объявления. | `invalidListingNumber` | bd37f7fe496c1d113a354142 |
| controllers/recentlyViewed.controller.js | Выберите настройку истории. | `chooseHistorySetting` | e04fa92707ec94aa8e3c40f0 |
| controllers/review.controller.js, controllers/seller.controller.js | Продавец не найден. | `sellerNotFound` | f7f70dd6356cfbadd4c275f2, 33bec3631b04adb92f5f3681 |
| controllers/review.controller.js | Отзыв не найден. | `reviewNotFound` | f68b5758a7f05bb13d0dad4c |
| controllers/savedSearch.controller.js | Проверьте сортировку и валюту. | `savedSearchSortCurrency` | e9f2365c030d89ade9823ba7 |
| controllers/savedSearch.controller.js | Введите название поиска до 100 символов. | `savedSearchNameLength` | bf2ba3b8c6ce86fed49c30f2 |
| controllers/savedSearch.controller.js | Поиск с такими условиями уже существует. | `savedSearchDuplicate` | b494163051c6efe6645fa856 |
| controllers/savedSearch.controller.js | Можно сохранить до 30 поисков. | `savedSearchLimit` | ed0e348c30c13e5d73ed3e50 |
| controllers/savedSearch.controller.js | Проверьте название и настройку уведомлений. | `savedSearchSettingsInvalid` | 859d3f893517374132df199a |
| controllers/search.controller.js | Некорректная страна. | `searchInvalidCountry` | 093a82925509abf2d6c11cb6 |
| controllers/sellerTrust.controller.js | Введите шесть цифр из SMS. | `smsSixDigits` | 3ad40a8741a80dcf78826ec2 |
| controllers/sellerTrust.controller.js | Подтверждение по SMS сейчас недоступно. | `smsVerificationUnavailable` | 2a45014d13ed658287103c6d |
| controllers/sellerTrust.controller.js | Проверьте данные жалобы. | `sellerReportInvalid` | 58fb61ae3a1807b3dec00764 |
| controllers/sellerTrust.controller.js | Укажите решение и его причину. | `decisionAndReasonRequired` | 2cf9f12896804cc8cb324a28 |

## Завершение исходной очереди перевода

| ID | Файл | Ключ |
|---|---|---|
| `c2cf0adc055315135f6b1459` | views/pages/search.ejs | `searchResultsFor` |
| `5e72ef8813b6d7e960fd95d8` | controllers/deal.controller.js | `listingNotFoundSentence` |
| `1bc333d7eb9daba12a6c01f3` | controllers/deliveryCarrier.controller.js | `carrierLogoInvalid` |
| `db8a8b69c47868bde4687283` | controllers/listingLifecycle.controller.js | `reloadAndRetry` |
| `38588d464d611617b13e1840` | controllers/review.controller.js | `reviewInputInvalid` |
| `99d9a08d463d6220812ca420` | controllers/review.controller.js | `reviewReportReasonLimit` |
| `e2f3ac4cea9696947b883fe8` | controllers/review.controller.js | `reviewModerationInputInvalid` |
| `13b0b4f4ebfd5cdb64effc20` | controllers/sellerTrust.controller.js | `tooManyAttemptsTryLater` |
| `d78e4415c13cda05bf2de463` | routes/admin.routes.js | `dataChangedReviewAgain` |
| `957401bf6198869f4781f9bb` | routes/deal.routes.js | `dealChangedRetry` |
| `f9b4b4169b83fc6bfc73c5e2` | routes/dispute.routes.js | `disputeChangedRetry` |
| `2805727131c475f4a5c4c138` | routes/dispute.routes.js | `dealNotFound` |
| `f16d746a3624604febb1c27b` | routes/review.routes.js | `dataChangedRetry` |

## Дополнительные пропуски в шаблонах

| ID | Место | Текст | Ключ |
|---|---|---|---|
| `fec1866a9ffc490f9aa0e7fe` | views/admin/panel.ejs:66 | Снять ограничение публикации | `liftPublicationRestriction` |
| `01f9831aed503361ad56f2ce` | views/admin/panel.ejs:66 | Снять с публикации и ограничить | `unpublishAndRestrict` |
| `0727c3310418bdcfa68fb33d` | views/admin/review-reports.ejs:16 | Закрыта | `reportClosed` |
| `4a74325ef8360515c7cd5fc4` | views/admin/review-reports.ejs:16 | Открыта | `reportOpened` |
| `a2b0ef40391bbedb1e31bea5` | views/admin/translations.ejs:13 | ID объявления | `listingIdentifier` |
| `9ee7da5ecbc9028954439097` | views/admin/user.ejs:23 | Заблокировать | `blockAccount` |
| `9d885cfacfd263fe855727d6` | views/admin/user.ejs:23 | Разблокировать | `unblockAccount` |
| `0176ac2966c011eb62940cb3` | views/pages/compare.ejs:17 | Выбранные объявления недоступны | `comparisonSelectionUnavailable` |
| `10a810b41d70e91ef0cf3b10` | views/pages/compare.ejs:17 | Список сравнения пуст | `comparisonIsEmpty` |
| `e1be7f6c77ef1fb357592778` | views/pages/deal-show.ejs:60 | Открыть новый спор | `openNewDispute` |
| `b751dc2d96b0ef4254e8cec3` | views/pages/deal-show.ejs:60 | Открыть спор | `openDispute` |
| `3c5d812f8f74af6d6a1735eb` | views/pages/following-feed.ejs:43 | В выбранной стране пока нет активных объявлений от ваших подписок. | `noFollowedListingsInCountry` |
| `a2994c6bf87a65db0e2691c6` | views/pages/following-feed.ejs:44 | У продавцов, на которых вы подписаны, пока нет активных объявлений. | `noFollowedActiveListings` |
| `1e48ede2d0760ff12b24b93b` | views/pages/my-listings.ejs:162 | Срок не задан | `expirationNotSet` |
| `75660e3e38d89c05d578102b` | views/pages/my-purchases.ejs:38 | Дата сделки | `dealDate` |
| `2cad1599a9d89c8135c557d9` | views/pages/my-purchases.ejs:38 | Дата запроса | `requestDate` |
| `15a7297fa4a3f9e72a9e975f` | views/pages/my-purchases.ejs:45 | Вы подтвердили передачу. | `youConfirmedHandover` |
| `44d3ae31b224f31d2072d566` | views/pages/my-purchases.ejs:45 | Подтверждайте сделку только после передачи товара. | `confirmOnlyAfterHandover` |
| `a1f5200957d2a83e82178362` | views/pages/offer.ejs:14 | Цена объявления | `listingPrice` |
| `8543d88eb1f6349b3233a31b` | views/pages/offer.ejs:14 | Цена на момент предложения | `priceWhenOffered` |
| `d0623cf910808af348d6a889` | views/pages/offer.ejs:15 | Согласованная цена | `agreedPrice` |
| `c10e35c78e7cace2d4b86425` | views/pages/offer.ejs:15 | Последнее предложение | `lastOffer` |
| `d0d1ff6a8cec91d3953521bd` | views/pages/saved-searches.ejs:33 | Все объявления | `allListings` |
| `1ba7bb59c7abd7904c3a3b43` | views/pages/search.ejs:205 | Сохранить условия | `saveSearchCriteria` |
| `7ccf9b9d680ae82e62766f32` | views/partials/attribute-fields.ejs:35 | Оставить прежнее | `keepPreviousValue` |
| `05bcac8b201adfc19ebe97e8` | views/partials/attribute-fields.ejs:35 | Не указано | `notSpecifiedValue` |
| `d098d999c19910cf0fe474ea` | views/partials/listing-editor.ejs:13 | Сохраните черновик и отправьте его на проверку, когда будете готовы. | `saveAndSubmitDraftHint` |
| `7b5b1ed766b707cbcfffc037` | views/partials/listing-editor.ejs:149 | Сохраните изменения перед отправкой объявления на проверку. | `saveBeforeModerationHint` |
| `4f66ff02ec83d57a56b65d00` | views/partials/listing-editor.ejs:149 | После сохранения черновика вы сможете отправить объявление на проверку. | `submitAfterSavingDraftHint` |
| `9a1b2d98af6a86fe910c8525` | views/partials/review-form.ejs:9 | Редактировать отзыв | `editReview` |
| `4ab01daa1ca6e4bdb42147f5` | views/partials/review-form.ejs:9 | Оставить отзыв | `writeReview` |
| `361fba143d3340bed516e4df` | views/partials/seller-metrics.ejs:1 | Сводка продавца | `sellerSummary` |
| `5e081dc8c591eff69226830d` | views/partials/seller-metrics.ejs:1 | Статистика объявления | `singleListingStats` |

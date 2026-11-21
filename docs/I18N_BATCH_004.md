# EuroMarket — пакет локализации №4

Из исходной очереди устранены все 86 уникальных вероятных пропусков. В итоговом замере 703 ключа и 0 совпадений высокой вероятности. Формула аудитора для семи дополнительных языков показывает 100%, но это не подтверждает полную локализацию: в строгом аудите остаётся 586 спорных совпадений.

Дата: 21 ноября 2026. Исходный аудит: 594 ключа на 8 языках, покрытие дополнительных языков 87,4%, 86 вероятных пропусков, 628 спорных фрагментов и 70 технических совпадений. Цель — закончить локализацию.

| № | ID | Исходные места | Текст | Ключ | Статус |
|---:|---|---|---|---|---|
| 1 | `3b15d1db260e0497749bb7a6` | views/admin/moderation.ejs:27 (ejs) | Фото объявления | `moderationImage` | Подключено, проверено |
| 2 | `a53ea8152b64b10ce18ab243` | views/admin/translation-nav.ejs:2 (ejs) | Категории | `categories` | Подключено, проверено |
| 3 | `2f156745b1be8633ba5c0174` | views/admin/translation-terms.ejs:12 (ejs) | Язык | `language` | Подключено, проверено |
| 4 | `490db05f673efcf80dbcfe52` | views/admin/translation-terms.ejs:33 (ejs) | Перевод | `translation` | Подключено, проверено |
| 5 | `da7bce1d301c81c850b66813` | views/admin/user.ejs:14 (ejs) | Причина блокировки: | `blockReasonLabel` | Подключено, проверено |
| 6 | `1a71e0b5bb4b13882925f356` | views/pages/listing-show.ejs:53 (ejs) | Фото | `photo` | Подключено, проверено |
| 7 | `158c286b2a1780478aab7491` | views/pages/search.ejs:242 (ejs) | Страница | `page` | Подключено, проверено |
| 8 | `36a47c03a35c77cdf6f1499f` | views/pages/seller-reviews.ejs:8 (ejs) | ← Профиль продавца | `backToSellerProfile` | Подключено, проверено |
| 9 | `8e0940a4e2fd119ac8f725e9` | views/partials/verified-phone.ejs:1 (ejs) | Телефон подтверждён | `verifiedPhoneLabel` | Подключено, проверено |
| 10 | `494fae143d54283dbac65661` | views/partials/verified-phone.ejs:1 (ejs) | ✓ Телефон подтверждён | `verifiedPhoneBadge` | Подключено, проверено |
| 11 | `53ddd98bbd3d25faa2a9c875` | public/js/category-picker.js:83 (js) | Выбрать | `choose` | Подключено, проверено |
| 12 | `c6199aaf3d9feff15bbc8c56` | public/js/category-picker.js:96 (js) | Категории не найдены. | `categoriesNotFound` | Подключено, проверено |
| 13 | `86295ea90b54a7d613790db0` | public/js/dispute-upload.js:14 (js) | Отправка… | `sending` | Подключено, проверено |
| 14 | `36c3dcc291592ec6f9435f92` | public/js/listing-create-location.js:39 (js) | Сначала выберите страну | `cityChooseCountry` | Подключено, проверено |
| 15 | `1becc6118960672e64df8a9a` | public/js/listing-create-location.js:44 (js) | Загрузка городов... | `cityLoadingLegacy` | Подключено, проверено |
| 16 | `4868c8fec9539f392ebda058` | public/js/listing-create-photos.js:28 (js) | Можно выбрать максимум 10 фотографий | `legacyPhotoLimit` | Подключено, проверено |
| 17 | `80127aa028694d2e19658d83` | public/js/listing-create-photos.js:34 (js) | Разрешены только JPG, PNG и WebP | `legacyPhotoFormats` | Подключено, проверено |
| 18 | `0ecd1e729ee46cdb206e5af7` | public/js/listing-create-photos.js:39 (js) | Размер фотографии не должен превышать 5 МБ | `legacyPhotoSize` | Подключено, проверено |
| 19 | `4041609127210eaf16df5a7c` | public/js/listing-edit-photos.js:39 (js) | Разрешены JPG, PNG, WebP до 5 МБ | `legacyEditorPhotoLimits` | Подключено, проверено |
| 20 | `83f1ea4a23ac429322441938` | public/js/listing-edit-photos.js:108 (js) | Достигнут лимит: 10 фото | `legacyEditorMaxPhotos` | Подключено, проверено |
| 21 | `1390beb0a649d0d718b3d12c` | public/js/listing-editor.js:55 (js) | · фото будут сохранены при отправке | `photosStoredOnSubmit` | Подключено, проверено |
| 22 | `8cf4efac47ff3f525073aecc` | public/js/listing-editor.js:91 (js) | Этап | `editorStepWord` | Подключено, проверено |
| 23 | `439269d77d28555a0bfb1116` | public/js/listing-editor.js:91 (js) | из | `counterOf` | Подключено, проверено |
| 24 | `f8ddea9effe0619e5cae2f17` | public/js/listing-editor.js:123 (js) | симв. | `characterUnit` | Подключено, проверено |
| 25 | `022b617ddf7c50d4e3235c27` | public/js/listing-editor.js:268 (js) | из 10 фотографий | `photoCounterOfTen` | Подключено, проверено |
| 26 | `0a614fdb7eb7fcd45afd1915` | public/js/listing-editor.js:272 (js) | Будут удалены после сохранения: | `pendingPhotoRemoval` | Подключено, проверено |
| 27 | `1e1b86a526dcfe9345d92b3e` | public/js/listing-editor.js:293 (js) | Повторные файлы пропущены: | `duplicatesSkipped` | Подключено, проверено |
| 28 | `73baee207b9e1794763ca0c8` | public/js/listing-editor.js:467 (js) | Соединение прервалось. Проверьте, сохранилось ли объявление, прежде чем отправить форму снова. | `listingConnectionLost` | Подключено, проверено |
| 29 | `b9357c6962497ccd4034c117` | controllers/savedSearch.controller.js:35 (flash) | Войдите, чтобы сохранить поиск. | `savedSearchSignIn` | Подключено, проверено |
| 30 | `60910c4dbb855c4c388d3b91` | controllers/savedSearch.controller.js:47 (flash) | Этот поиск уже сохранён. | `searchAlreadySaved` | Подключено, проверено |
| 31 | `b284dfca3915d7e1f7360333` | controllers/savedSearch.controller.js:47 (flash) | Поиск сохранён. | `searchSavedToast` | Подключено, проверено |
| 32 | `324497ceece314362c8ddd80` | controllers/savedSearch.controller.js:93 (flash) | Поиск удалён. | `searchDeletedToast` | Подключено, проверено |
| 33 | `82cd4c70dfc29aa47e55a413` | controllers/savedSearch.controller.js:93 (flash) | Настройки поиска сохранены. | `searchSettingsSaved` | Подключено, проверено |
| 34 | `5fc9d737237a7cec2a1feeda` | controllers/search.controller.js:24 (server) | Запрос слишком длинный. | `queryTooLong` | Подключено, проверено |
| 35 | `b0c1017e00ad38a6e630a2eb` | controllers/sellerTrust.controller.js:19 (server) | Не удалось подтвердить телефон. Проверьте номер и код или запросите новый код. | `phoneVerificationFailed` | Подключено, проверено |
| 36 | `d76208c3326f65390283b3a8` | controllers/sellerTrust.controller.js:20 (flash) | Код отправлен по SMS. | `smsSent` | Подключено, проверено |
| 37 | `65c2971b1cba0781150fbf49` | controllers/sellerTrust.controller.js:32 (server) | Жалоба уже подана. Повторная жалоба доступна через сутки после отправки и после закрытия предыдущей. | `sellerReportDuplicate` | Подключено, проверено |
| 38 | `a36a6760cdf451ef49ac2a37` | controllers/sellerTrust.controller.js:33 (flash) | Жалоба отправлена модератору. | `sellerReportSent` | Подключено, проверено |
| 39 | `d89834c04c85ac265ccab925` | controllers/sellerTrust.controller.js:55 (flash) | Решение по жалобе сохранено. | `reportDecisionSaved` | Подключено, проверено |
| 40 | `5676cf149dd876f48d556430` | controllers/translation.controller.js:76 (flash) | Перевод сохранён. | `translationSaved` | Подключено, проверено |
| 41 | `69c12ae821bf8c5786049ade` | routes/marketplaceTools.routes.js:49 (flash) | Настройка уведомлений о цене сохранена. | `priceNotificationSaved` | Подключено, проверено |
| 42 | `321189d9966ddd4379cea85b` | routes/negotiation.routes.js:45 (flash) | Предложение отправлено. | `offerSent` | Подключено, проверено |
| 43 | `1bdf800ea7a565cf57609f91` | routes/negotiation.routes.js:57 (flash) | Ответ сохранён. | `replySaved` | Подключено, проверено |
| 44 | `84fad7a9ebc03b9566e85d6a` | views/admin/disputes.ejs:36 (ejs), views/pages/dispute-show.ejs:12 (ejs) | Спор № | `disputeNumberPrefix` | Подключено, проверено |
| 45 | `7bdb55f17a3cb718f342d12e` | views/admin/disputes.ejs:36 (ejs) | · сделка № | `linkedDealPrefix` | Подключено, проверено |
| 46 | `acf0bf590a96327afa690e70` | views/admin/review-report-queue.ejs:14 (ejs) | Жалобы на отзыв № | `reportsForReviewNumber` | Подключено, проверено |
| 47 | `9440c92a29b0d4d44a4f90e8` | views/admin/reviews.ejs:29 (ejs) | Отзыв № | `reviewNumber` | Подключено, проверено |
| 48 | `8667c07c5b0a5155ffe8ccd5` | views/admin/reviews.ejs:34 (ejs), views/pages/deal-show.ejs:17 (ejs) | Сделка № | `dealNumberPrefix` | Подключено, проверено |
| 49 | `9456755d2f15a45d5c36fbe4` | views/admin/reviews.ejs:39 (ejs), views/partials/review-form.ejs:17 (ejs) | из 5 | `outOfFive` | Подключено, проверено |
| 50 | `92bb964e59b8e40eedf2e5ab` | views/admin/user.ejs:13 (ejs) | Объявлений: | `listingCountLabel` | Подключено, проверено |
| 51 | `5688606e4e4791ff8078e85d` | views/pages/compare.ejs:10 (ejs) | из 4 | `outOfFour` | Подключено, проверено |
| 52 | `efe427388ecee83e60da6fa7` | views/pages/compare.ejs:61 (ejs) | Убрать из сравнения: | `compareRemoveLabel` | Подключено, проверено |
| 53 | `eefbc43bd1869505d260f329` | views/pages/dispute-show.ejs:9 (ejs) | ← К сделке № | `backToDealPrefix` | Подключено, проверено |
| 54 | `e031dd45acd70ba1d1bbe077` | views/pages/following-feed.ejs:17 (ejs) | · объявлений: | `feedListingsCount` | Подключено, проверено |
| 55 | `2ed783f0a0d4c049cfd7c634` | views/pages/listing-show.ejs:101 (ejs) | Публикация ограничена модератором: | `moderationPublicationRestriction` | Подключено, проверено |
| 56 | `8718aaf456c7cf2b4a1021da` | views/pages/listing-show.ejs:291 (ejs) | Ваша цена, | `yourOfferAmount` | Подключено, проверено |
| 57 | `ac4af4145614c50b48ed143b` | views/pages/my-listings.ejs:191 (ejs) | Публикация ограничена: | `listingRestrictionLabel` | Подключено, проверено |
| 58 | `41a9b0bbe029c52a7d81fb11` | views/pages/my-listings.ejs:276 (ejs) | Создано: | `listingCreatedAt` | Подключено, проверено |
| 59 | `1840f1c56258af407c705668` | views/pages/offer.ejs:31 (ejs) | Встречная цена, | `counterofferAmount` | Подключено, проверено |
| 60 | `beb4b37142200828c82aa677` | views/pages/offer.ejs:55 (ejs) | Переговоры и согласованная цена действуют 7 дней с последнего ответа. После отказа новое предложение доступно через 24 часа. | `negotiationTimeLimits` | Подключено, проверено |
| 61 | `c950a6831e36096830f3b3d3` | views/pages/profile.ejs:80 (ejs) | Отключение останавливает сохранение новых просмотров. Сохранённую историю можно очистить на странице | `stopBrowsingHistory` | Подключено, проверено |
| 62 | `77005da4844dc620dfd4f800` | views/pages/profile.ejs:80 (ejs) | «Недавно просмотренные» | `recentlyViewedHistoryLink` | Подключено, проверено |
| 63 | `4a7bc150044e1fc24ca4feb4` | views/pages/recommendations.ejs:17 (ejs) | · Объявлений: | `recommendationListingsCount` | Подключено, проверено |
| 64 | `daea5d486c328242abb01ec4` | views/pages/search.ejs:43 (ejs) | Убрать фильтр: | `removeFilterLabel` | Подключено, проверено |
| 65 | `cf25c13a0cec82a44f396948` | views/pages/seller-stats.ejs:12 (ejs) | В избранном учитываются текущие добавления. Просмотры и диалоги показаны за всё время. | `sellerStatsScope` | Подключено, проверено |
| 66 | `1eea8863d17a2305fa390245` | views/partials/delivery-editor.ejs:6 (ejs) | Укажите доступные способы. Перевозчики в списке приведены для выбора. Уточните у службы, подходит ли она для вашей отправки. Не указывайте частный адрес самовывоза в публичных условиях. | `deliveryEditorPrivacyHelp` | Подключено, проверено |
| 67 | `56e3e1e190e03b15f2b6b0bc` | views/partials/search-listing-card.ejs:79 (ejs) | Убрать из истории: | `removeHistoryItemLabel` | Подключено, проверено |

## Контрольные точки

| Точка | Исправлено | Осталось в пакете | Вероятные пропуски проекта | Проверки |
|---:|---:|---:|---:|---|
| 25 | 25 | 42 | 61 | Аудит словарей и ID, компиляция EJS, синтаксис JS. |
| 50 | 50 | 17 | 36 | Аудит словарей и ID, компиляция EJS, синтаксис JS. |
| 67 | 67 | 0 | 19 | Аудит словарей и ID, компиляция EJS, синтаксис JS. |

## Параметризованные выводы и уведомления

| № | ID | Исходное место | Текст аудитора | Ключ |
|---:|---|---|---|---|
| 68 | `cfe09c47d37706486106b55f` | views/admin/categories.ejs:29 | · объявлений в разделе и подкатегориях | `categoryTreeCount` |
| 69 | `9d2f60b857c5d1f49648b370` | views/admin/user.ejs:11 | Роль: · Статус: | `roleAndStatus` |
| 70 | `475ec4a06721d74072bf61c8` | views/admin/panel.ejs:57 | № · Статус: · | `numberAndStatus` |
| 71 | `339adab03037869c31a52cfe` | views/admin/panel.ejs:70 | Жалоба № · | `reportNumber` |
| 72 | `86f31a8dc05414f995905282` | views/admin/panel.ejs:92 | До: После: | `auditBefore / auditAfter` |
| 73 | `395a0eea911fdc9bea5a32d0` | views/admin/review-report-queue.ejs:15 | Открыто: · | `reportsOpenCount` |
| 74 | `5ef89ecc947a13b19eea4751` | views/admin/review-reports.ejs:11 | Открыть отзыв № для модерации | `openReviewForModeration` |
| 75 | `81bd8bb7b230be1b847cc6b5` | views/pages/listing-show.ejs:89 | Объявление ещё не опубликовано. Статус: | `listingNotYetPublished` |
| 76 | `5ca6e7f6310a653869449c44` | views/pages/search.ejs:23 | Недоступные объявления скрыты ( ). Они появятся здесь, если снова будут опубликованы. | `hiddenFavoritesCount` |
| 77 | `78b8e38783f1bd6c2bdfe79a` | views/pages/search.ejs:52 | Изменение условий поиска « » | `editingSavedSearchHeading` |
| 78 | `171ceac5cb222816bde98161` | views/partials/account-pagination.ejs:4 | Страница из | `paginationPageOf` |
| 79 | `267f49552b4cc5e7b4bb309a` | views/partials/attribute-fields.ejs:43 | Прежнее значение: « ». Выберите подходящий вариант, чтобы его обновить. | `attributePreviousValue` |
| 80 | `8b6f449d7b7421dbcd5adf14` | views/partials/listing-editor.ejs:24 | Этап : | `editorStepLabel` |
| 81 | `cd0a075fb9581e3d3eb8e9e0` | views/partials/review-form.ejs:2 | Ваша оценка: из 5. Отзыв ожидает проверки. Отзыв отклонён. | `yourReviewRating / reviewPendingText / reviewRejected` |
| 82 | `bfa3da80e5787ffc9433e55a` | views/partials/seller-rating.ejs:9 | / 5 · отзывов: Нет оценок (0) | `sellerRatingSummary / noSellerRatings` |
| 83 | `171f2636f323e4396b1b86de` | controllers/listingLifecycle.controller.js:20 | Объявления отправлены на проверку. | `restoredListingsInReview` |
| 84 | `b5d8b85651fd425ab5e594e7` | controllers/listingModeration.controller.js:57 | Проверка пройдена | `moderationReviewPassed` |
| 85 | `47cafb5dd5ba2ee084bff7c9` | controllers/sellerTrust.controller.js:20 | Телефон подтверждён. | `phoneConfirmedToast` |
| 86 | `5eb2b398f058152faf31452f` | routes/negotiation.routes.js:65 | Запрос на покупку отправлен продавцу. | `buyRequestSent` |


## Сверка спорных фрагментов

Сохранены все 628 исходных записей с ID, исходным и текущим местоположением и контекстом. Из них 28 проверены как уже локализованные в месте вывода, 45 сопоставлены с подготовленными переводами справочника, 136 требуют перевода, 419 требуют подтверждения контекста. Статус справочника означает наличие подготовленного seed, а не проверку рабочей базы. Строки, которые перестали находиться, не исключены автоматически.

Дополнительно локализованы подписи действий, статусы и события сделок и споров в шаблонах, которые используют `dealView` и `disputeView`. Роли, даты и системные состояния в остальных разделах нужно проверять по местам вывода.

## Проверки

- На отдельной `euromarket_test` прошли 10 из 10 интеграционных наборов. Проверены отправка форм, динамические сообщения и получение и отметка уведомлений на восьми языках.
- Chrome: 21 маршрут на восьми языках по свежим HTML-снимкам тестовой сборки. 840 замеров при 320, 390, 768, 1024 и 1440 px. Горизонтального переполнения и необработанных исключений JavaScript не обнаружено. Отправка форм проверялась интеграционными запросами.
- Обычный аудит проходит. У строгого аудита код 1. Критерий полной локализации не достигнут.
- Рабочую базу, данные справочников в production и .env не изменяли. Миграции не нужны.

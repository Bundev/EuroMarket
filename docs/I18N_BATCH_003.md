# EuroMarket — пакет локализации №3

Дата: 21 ноября 2026. Исходный аудит: 494 ключа на 8 языках, покрытие дополнительных языков 72,9%, 184 вероятных пропуска, 637 спорных фрагментов и 70 технических совпадений. Цель — 100 уникальных исправлений.

| № | ID | Исходные места | Текст | Ключ | Статус |
|---:|---|---|---|---|---|
| 1 | `764e762961eae165d996d4e4` | views/admin/category-edit.ejs:33 (ejs) | Активна | `categoryIsActive` | Подключено, проверено |
| 2 | `3ee8e4b002994898350350e4` | views/admin/category-edit.ejs:34 (ejs) | Отключена | `categoryIsDisabled` | Подключено, проверено |
| 3 | `ee5ba675d0671c813ea6b4aa` | views/admin/moderation.ejs:36 (ejs) | Подано | `moderationSubmitted` | Подключено, проверено |
| 4 | `a81ea4558210f36661ca656b` | views/admin/panel.ejs:46 (ejs) | Всего: | `adminTotal` | Подключено, проверено |
| 5 | `ca5c4f9d526494c32f5b6448` | views/admin/panel.ejs:58 (ejs) | Ограничение: | `restrictionLabel` | Подключено, проверено |
| 6 | `e381fcb09d4ac4e13e42c6c1` | views/admin/panel.ejs:87 (ejs) | Решение: | `decisionLabel` | Подключено, проверено |
| 7 | `a56bae0791034db12e363ab2` | views/admin/report-nav.ejs:4 (ejs) | открыто | `reportOpenLabel` | Подключено, проверено |
| 8 | `9e24611c678c0e5e433374ec` | views/admin/reviews.ejs:37 (ejs) | · Продавец: | `reviewSellerLabel` | Подключено, проверено |
| 9 | `41c4b5373a3761a69b060b7c` | views/admin/reviews.ejs:41 (ejs), views/pages/listing-show.ejs:95 (ejs) | Причина отклонения: | `rejectionReasonLabel` | Подключено, проверено |
| 10 | `18c05e72f06d088a24c7e1a2` | views/admin/translation-terms.ejs:30 (ejs) | Для названия или единицы | `labelOrUnit` | Подключено, проверено |
| 11 | `b75ccfc0808e8b23eb7b889f` | views/admin/translation-terms.ejs:42 (ejs) | Дополнительных записей пока нет. | `noAdditionalEntries` | Подключено, проверено |
| 12 | `3761aa07935f45858297256d` | views/admin/user.ejs:22 (ejs) | При блокировке активные объявления снимаются с публикации. Разблокировка аккаунта не публикует их автоматически. | `blockUserListingNotice` | Подключено, проверено |
| 13 | `a5318177112ce1313cb8e5a1` | views/admin/user.ejs:25 (ejs) | Собственную учётную запись здесь заблокировать нельзя. | `cannotBlockOwnAccount` | Подключено, проверено |
| 14 | `038f97dfa6bdc5e08eca6a1b` | views/pages/action-result.ejs:6 (ejs) | Результат действия — EuroMarket | `actionResultTitle` | Подключено, проверено |
| 15 | `59df88dd3c7eac4d6c64dec3` | views/pages/dispute-show.ejs:46 (ejs) | Доказательство | `disputeEvidence` | Подключено, проверено |
| 16 | `1d86e0d54e1cd4f311c8e74e` | views/pages/home.ejs:14 (ejs) | Миллионы возможностей рядом с тобой | `homeOpportunities` | Подключено, проверено |
| 17 | `29aeb08f36b2ff9b76c142c5` | views/pages/listing-show.ejs:206 (ejs) | Войти и написать | `signInToMessage` | Подключено, проверено |
| 18 | `c298366b9d96eb29361651c6` | views/pages/listing-show.ejs:224 (ejs) | Написать | `messageSeller` | Подключено, проверено |
| 19 | `e2aeb5f54004d221f455e3e5` | views/pages/listing-show.ejs:48 (ejs) | Показать фотографию | `showListingPhoto` | Подключено, проверено |
| 20 | `e44c0d9b45077958fafaf94e` | views/pages/my-listings.ejs:74 (ejs) | Вернуть в публикацию | `republishListing` | Подключено, проверено |
| 21 | `48b141c970987c98b906b08c` | views/pages/my-purchases.ejs:12 (ejs) | Покупки | `purchasesTab` | Подключено, проверено |
| 22 | `948802ae27e639af0ad8402a` | views/pages/my-purchases.ejs:13 (ejs) | Продажи | `salesTab` | Подключено, проверено |
| 23 | `6b5ad68408b4b105f3760d0f` | views/pages/seller-reviews.ejs:9 (ejs) | Отзывы о продавце | `reviewSellerHeading` | Подключено, проверено |
| 24 | `24cc51c7118adf94f294474d` | views/pages/seller-reviews.ejs:15 (ejs) | Оценка из 5 | `ratingOutOfFiveLabel` | Подключено, проверено |
| 25 | `8648ab6643832bb2dee7b882` | views/partials/category-heading.ejs:18 (ejs) | К объявлениям | `toListings` | Подключено, проверено |
| 26 | `0d43de0b796f8a0f08367db6` | views/partials/delivery-editor.ejs:33 (ejs) | Перевозчики | `carriersLabel` | Подключено, проверено |
| 27 | `85b51f31b75bf2c01bebd486` | views/partials/listing-delivery.ejs:33 (ejs) | Ориентировочно: | `estimatedDelivery` | Подключено, проверено |
| 28 | `5f9dd435ba90c141d37055dd` | views/partials/listing-editor.ejs:126 (ejs) | Снимайте при хорошем освещении. Покажите товар целиком, детали и заметные дефекты. | `photoLightingHint` | Подключено, проверено |
| 29 | `e82f15b68df4ae654018e98c` | views/partials/listing-review-actions.ejs:7 (ejs) | Обязательно при отклонении | `requiredIfRejected` | Подключено, проверено |
| 30 | `97953af545350b1c58f3a154` | views/partials/listing-strip.ejs:4 (ejs) | Смотреть все | `seeAll` | Подключено, проверено |
| 31 | `198d32ca445ebdcf3c99c854` | views/partials/listing-view-toggle.ejs:1 (ejs) | Вид объявлений | `listingViewMode` | Подключено, проверено |
| 32 | `6021d186dc848ee7ea166278` | views/partials/review-form.ejs:22 (ejs) | Отзыв публичный. Его можно отредактировать в течение 7 дней. | `publicReviewEditHint` | Подключено, проверено |
| 33 | `684a9f1508a8603d407bfe34` | views/partials/search-listing-card.ejs:14 (ejs) | Нет фото | `noPhoto` | Подключено, проверено |
| 34 | `a84fa2c9aedea255784f3f72` | views/partials/search-listing-card.ejs:79 (ejs) | Убрать из истории | `removeFromHistory` | Подключено, проверено |
| 35 | `9ede90648f6c3239833db8a8` | views/partials/toasts.ejs:1 (ejs) | Результаты действий | `actionResultsRegion` | Подключено, проверено |
| 36 | `c7e349ceeab314558da2f47e` | public/js/admin-delivery.js:51 (js) | Не удалось сохранить перевозчика. | `adminCarrierSaveFailed` | Подключено, проверено |
| 37 | `2b34c8f9ff3d2cca2f697b3b` | public/js/category-picker.js:65 (js) | Результаты поиска: | `categoryMatches` | Подключено, проверено |
| 38 | `8141e935ca742784c1a08e5b` | public/js/dispute-upload.js:9 (js) | Можно приложить до пяти фотографий, по 2 МБ каждая. | `disputePhotoLimit` | Подключено, проверено |
| 39 | `4e23ab9fb0c4f224ad72e745` | public/js/dispute-upload.js:27 (js) | Не удалось открыть спор. | `openDisputeFailed` | Подключено, проверено |
| 40 | `4679fcb3b357adcee1c479db` | public/js/dispute-upload.js:34 (js) | Не удалось отправить обращение. Обновите страницу и попробуйте снова. | `submitDisputeFailed` | Подключено, проверено |
| 41 | `010513d2a4ad331378b1b27e` | public/js/favorites.js:34 (js) | На этой странице больше нет объявлений. Перейдите на другую страницу или обновите список. | `favoritesEmptyPage` | Подключено, проверено |
| 42 | `eea28554ce85e305d7aa2ab1` | public/js/listing-create-location.js:65 (js) | Начните вводить город | `cityInputPrompt` | Подключено, проверено |
| 43 | `7b5af381d31c5fd69cf7f9c6` | public/js/listing-create-location.js:67 (js) | Города пока не добавлены | `noCitiesAvailable` | Подключено, проверено |
| 44 | `2a667fbd2b53aaf2c5407099` | public/js/listing-editor.js:200 (js) | Убрать фотографию? Она будет удалена после сохранения объявления. | `removePhotoAfterSave` | Подключено, проверено |
| 45 | `77ac6db83084ece1b2cbb39f` | public/js/listing-editor.js:321 (js) | При смене категории несовместимые характеристики будут удалены. Продолжить? | `categoryChangeDiscard` | Подключено, проверено |
| 46 | `d3ebc626af7c14b4694c0ce3` | public/js/listing-editor.js:374 (js) | Черновик относится к предыдущей версии объявления. | `staleDraftVersion` | Подключено, проверено |
| 47 | `14590aa271890f9be1bcfda0` | public/js/listing-editor.js:410 (js) | Черновик изменён в другой вкладке. | `draftChangedOtherTab` | Подключено, проверено |
| 48 | `d5ab8ede887dc7bd54bfb24e` | public/js/listing-editor.js:419 (js) | Сначала сохраните изменения объявления. | `saveListingFirst` | Подключено, проверено |
| 49 | `b1f1e6a52f93d383ed03f5c9` | public/js/listing-upload.js:10 (js) | Загрузка… | `loadingAction` | Подключено, проверено |
| 50 | `1db2b5fad56f4bae699a634f` | public/js/listing-upload.js:23 (js) | Не удалось сохранить объявление или фотографии. | `uploadListingSaveFailed` | Подключено, проверено |
| 51 | `0a9fd5e2e1192dbe5850789f` | public/js/listing-upload.js:31 (js) | Не удалось завершить загрузку. Обновите страницу и повторите попытку. | `uploadCompletionFailed` | Подключено, проверено |
| 52 | `2c2e3b21716f11ac9875c5aa` | public/js/notifications.js:38 (js) | Уведомлений пока нет. | `noNotifications` | Подключено, проверено |
| 53 | `6829a7c6886defacae53c71b` | public/js/notifications.js:56 (js) | Отметить прочитанным | `readOne` | Подключено, проверено |
| 54 | `1ba2cc428e099acf44b38b72` | public/js/seller-phone.js:7 (js) | Загрузка контакта… | `loadingSellerContact` | Подключено, проверено |
| 55 | `05aa193536b865cb7e29a1bb` | public/js/seller-phone.js:15 (js) | Продавец не опубликовал телефон или объявление больше недоступно. | `sellerPhoneUnavailable` | Подключено, проверено |
| 56 | `333d7548307b841be11b1dfd` | public/js/seller-phone.js:19 (js) | Слишком много запросов. Попробуйте позже. | `phoneRequestLimit` | Подключено, проверено |
| 57 | `90cd9f7b9fbf030149c7e08c` | public/js/seller-phone.js:31 (js) | Не удалось загрузить контакт. Обновите страницу или повторите попытку. | `phoneLoadFailed` | Подключено, проверено |
| 58 | `0975baa48f922d433b6c4cad` | public/js/toasts.js:41 (js) | Войти в аккаунт | `signInToAccount` | Подключено, проверено |
| 59 | `ce9369b385aeea56b0d6600b` | public/js/toasts.js:43 (js) | Закрыть уведомление | `dismissToast` | Подключено, проверено |
| 60 | `0c27712f1dce0ffe75c104ba` | controllers/admin.controller.js:60 (flash) | Пользователь заблокирован. | `userBlocked` | Подключено, проверено |
| 61 | `bc75ce1a0490da89d01cfebc` | controllers/admin.controller.js:60 (flash) | Пользователь разблокирован. | `userUnblocked` | Подключено, проверено |
| 62 | `05432ee44c2fe8b6f34c1d11` | controllers/admin.controller.js:66 (flash) | Ограничение публикации снято. | `publicationRestrictionRemoved` | Подключено, проверено |
| 63 | `41b8906f1d6e0b34db2776a1` | controllers/admin.controller.js:70 (flash) | Жалоба обработана. | `reportHandled` | Подключено, проверено |
| 64 | `e5c12d6a0a50080a08d0e922` | controllers/admin.controller.js:79 (server), controllers/message.controller.js:23 (server) | Объявление недоступно или принадлежит вам. | `listingReportUnavailable` | Подключено, проверено |
| 65 | `de5aad9cdd1875eb8f1c9940` | controllers/admin.controller.js:80 (flash) | Жалоба передана на рассмотрение. | `reportQueued` | Подключено, проверено |
| 66 | `8bd7a104507edbf2728ea9f9` | controllers/adminCategory.controller.js:49 (flash) | Категория сохранена. | `categorySaved` | Подключено, проверено |
| 67 | `7043ede91f2a339ad42489ef` | controllers/deal.controller.js:56 (flash) | Запрос на покупку отправлен продавцу | `buyRequestSent` | Подключено, проверено |
| 68 | `cb569dc1ab6d240608002f60` | controllers/deliveryCarrier.controller.js:52 (flash) | Перевозчик обновлён. | `carrierUpdated` | Подключено, проверено |
| 69 | `0b2c5b4f6eb76baaec681037` | controllers/deliveryCarrier.controller.js:52 (flash) | Перевозчик добавлен. | `carrierAdded` | Подключено, проверено |
| 70 | `0437431dd84fd77e5b1a2c08` | controllers/dispute.controller.js:24 (flash) | Спор открыт | `disputeOpenedToast` | Подключено, проверено |
| 71 | `09bc6b6ab3d82b4f654c9b24` | controllers/dispute.controller.js:58 (flash) | Сообщение добавлено к спору | `disputeMessageAdded` | Подключено, проверено |
| 72 | `e06abc04d33daa60695f6127` | controllers/dispute.controller.js:81 (flash) | Действие по спору сохранено | `disputeActionSaved` | Подключено, проверено |
| 73 | `d506be4d47de9c797efd0915` | controllers/follow.controller.js:72 (flash) | Уведомления о новых объявлениях включены | `followNoticesEnabled` | Подключено, проверено |
| 74 | `e2fed2d255d4bdce1589a969` | controllers/follow.controller.js:72 (flash) | Уведомления о новых объявлениях отключены | `followNoticesDisabled` | Подключено, проверено |
| 75 | `09e0d23a86707c431c073b46` | controllers/listing.controller.js:145 (server) | Город не принадлежит выбранной стране | `cityCountryMismatch` | Подключено, проверено |
| 76 | `5db563d8d6a77f741405db2c` | controllers/listing.controller.js:168 (flash) | Объявление создано. | `listingCreated` | Подключено, проверено |
| 77 | `af244a3111442bdfa6944036` | controllers/listing.controller.js:175 (server) | Не удалось сохранить объявление. | `listingSaveFailed` | Подключено, проверено |
| 78 | `4c9438eb51a66b34411934dc` | controllers/listing.controller.js:434 (server) | Страна не найдена | `countryNotFound` | Подключено, проверено |
| 79 | `4ed0d8a8111cf1471a23691f` | controllers/listing.controller.js:535 (flash) | Фотография удалена. | `listingPhotoDeleted` | Подключено, проверено |
| 80 | `3925fb1f9dec6ca25fa33b83` | controllers/listing.controller.js:568 (flash) | Фотографии добавлены. | `listingPhotosAdded` | Подключено, проверено |
| 81 | `6ce3ef4ce4e7ffcde74bc04f` | controllers/listing.controller.js:675 (flash) | Объявление отмечено как проданное. | `listingMarkedSold` | Подключено, проверено |
| 82 | `4c2b85c010bcbdf58188844f` | controllers/listingModeration.controller.js:58 (flash) | Объявление одобрено и опубликовано. | `listingApprovedPublished` | Подключено, проверено |
| 83 | `74f00bb2c877e68a0552976d` | controllers/listingModeration.controller.js:58 (flash) | Объявление отклонено. | `listingRejectedToast` | Подключено, проверено |
| 84 | `28e3253dd0c6c154d497197e` | controllers/message.controller.js:64 (server) | Собеседник больше недоступен. | `chatUserUnavailable` | Подключено, проверено |
| 85 | `deafe09aa705dc0d2a3fb6dc` | controllers/message.controller.js:66 (server) | Диалог больше недоступен. | `chatUnavailable` | Подключено, проверено |
| 86 | `ec64fe4e04820c426daf0b89` | controllers/message.controller.js:67 (server) | Обновите страницу и повторите отправку. | `retrySending` | Подключено, проверено |
| 87 | `bbf16be1aeeeedd11d4b408d` | controllers/notification.controller.js:22 (server) | Уведомление не найдено. | `notificationNotFound` | Подключено, проверено |
| 88 | `ab096aa461eba007aec08c81` | controllers/profile.controller.js:62 (flash) | Настройки профиля сохранены. Телефон и его публичность обновлены. | `profileContactSaved` | Подключено, проверено |
| 89 | `f6c12e9b2fb790af70228bc6` | controllers/profile.controller.js:74 (server) | Профиль недоступен. | `profileUnavailable` | Подключено, проверено |
| 90 | `c72f1bbdce90f413933df422` | controllers/profile.controller.js:75 (flash) | Имя сохранено. | `profileNameSaved` | Подключено, проверено |
| 91 | `aeb09a2f5877eb2fcaa31e71` | controllers/recentlyViewed.controller.js:34 (flash) | История просмотров очищена. | `viewHistoryCleared` | Подключено, проверено |
| 92 | `240763858f0f79be1f0c0315` | controllers/recentlyViewed.controller.js:42 (flash) | Объявление удалено из истории. | `viewHistoryItemRemoved` | Подключено, проверено |
| 93 | `8fbe19ff66f77fb73b8dffd0` | controllers/recentlyViewed.controller.js:51 (flash) | Настройка истории просмотров сохранена. | `viewHistorySettingSaved` | Подключено, проверено |
| 94 | `9aa390b329d9f4f17adff15e` | controllers/review.controller.js:37 (flash) | Отзыв отправлен на модерацию. | `reviewSentToModeration` | Подключено, проверено |
| 95 | `9534ee2d773292560c692c44` | controllers/review.controller.js:46 (flash) | Жалоба передана модератору. | `reportToModerator` | Подключено, проверено |
| 96 | `f6bc1833e2c5872152ba0c85` | controllers/review.controller.js:83 (flash) | Отзыв одобрен. | `reviewApproved` | Подключено, проверено |
| 97 | `c1af38dc42e44d0bac3abcab` | controllers/review.controller.js:83 (flash) | Отзыв отклонён. | `reviewRejected` | Подключено, проверено |
| 98 | `cd76bdc44e306e15cf88f68f` | controllers/review.controller.js:83 (flash) | Жалобы закрыты. | `reportsClosed` | Подключено, проверено |
| 99 | `2bf864e27129c10a307820be` | controllers/profile.controller.js:72 (server) | Введите имя длиной до 100 символов. | `profileNameLength` | Подключено, проверено |
| 100 | `875f782e4fc6a240bfc44249` | controllers/profile.controller.js:52 (server) | Введите телефон в международном формате: + и от 8 до 15 цифр. | `profilePhoneFormat` | Подключено, проверено |

## Контрольные точки

| Точка | Исправлено | Осталось в пакете | Вероятные пропуски проекта | Проверки |
|---:|---:|---:|---:|---|
| 25 | 25 | 75 | 159 | Аудит словарей и ID, компиляция EJS, синтаксис JS. |
| 50 | 50 | 50 | 134 | Аудит словарей и ID, компиляция EJS, синтаксис JS. |
| 75 | 75 | 25 | 109 | Аудит словарей и ID, компиляция EJS, синтаксис JS. |
| 100 | 100 | 0 | 86 | Аудит словарей и ID, компиляция EJS, синтаксис JS. |

## Функциональная проверка

На изолированной `euromarket_test` прошли все 10 интеграционных наборов. Расширенный набор Toast также прошёл отдельно после добавления проверок сохранённой цены и сброса фильтров. На каждом из восьми языков через HTTP проверены переключение языка, регистрация, ошибки и успешный вход, валидация и сохранение профиля, создание и редактирование черновика, применение и сброс фильтров, чтение уведомления через страницу и API и изменение счётчика. Фикстура уведомления создаётся в тестовой транзакции. Форма регистрации не содержит подтверждения пароля.

В Chrome при 390 px на восьми языках проверено настоящее локальное автосохранение черновика и восстановление после перезагрузки. Токен CSRF исключён из сохраняемых данных. Поле со старым токеном игнорируется при восстановлении.

В очереди 97 новых и 3 существующих ключа. Добавлены ещё три ключа для текста валидации объявления и обращения к исполнителю. Из 100 закрытых задач 98 относились к вероятным пропускам, две — к дополнительным проверенным сообщениям валидации профиля. Ещё 165 спорных фрагментов классифицированы и сохранены для следующих пакетов. Итог аудитора: 594 ключа, 87,4% для каждого дополнительного языка, 86 вероятных пропусков и 628 спорных фрагментов. Обычный аудит проходит; строгий вернул 1.

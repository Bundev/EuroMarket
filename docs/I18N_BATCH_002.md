# EuroMarket — пакет локализации №2

Исходный замер: 400 ключей, 284 вероятных пропуска, 643 спорных фрагмента, 70 технических совпадений. Покрытие EN, UK, DE, PL, FR, ES и IT — 58,5%.

Подтверждённые проблемы сгруппированы по уникальной исходной фразе. ID привязан к первому проверенному месту вывода. В одной группе могут быть шаблоны, использующие один и тот же перевод.

| № | ID | Исходные места | Текст | Ключ | Проверка |
|---:|---|---|---|---|---|
| 1 | `e57141fa094e101e0bef93a7` | views/pages/action-result.ejs:15 (markup) | Проверьте уведомление и повторите попытку, когда будете готовы. | `actionResultRetry` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 2 | `128e3a68ebb637efe65e2627` | views/pages/compare.ejs:18 (markup) | Добавьте до четырёх объявлений, чтобы сравнить их в одной таблице. | `compareAddFour` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 3 | `8ba6f72c9825ae5bb7734b3b` | views/pages/compare.ejs:44 (attribute) | Таблица сравнения. На узких экранах прокручивается по горизонтали | `compareScrollLabel` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 4 | `1c76a1630e0df9b2df01b835` | views/pages/conversation.ejs:14 (markup) | Объявление удалено или снято с публикации. Переписка сохранена. | `chatListingUnavailable` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 5 | `7fbe4e82cb68541092c65841` | views/pages/conversation.ejs:33 (markup) | Собеседник больше недоступен. История переписки сохранена. | `chatParticipantUnavailable` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 6 | `4c066785e73fb9d4ce2b7001` | views/pages/deal-show.ejs:47 (markup), views/pages/my-purchases.ejs:48 (markup) | Сделка приостановлена из-за ограничения объявления или аккаунта. | `dealRestrictedNotice` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 7 | `9347f0d1a30c1a342be6aa27` | views/pages/deal-show.ejs:56 (markup) | Подтверждение и отмена сделки доступны после закрытия спора. | `dealDisputeRestriction` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 8 | `17e69f8d846c3e4dc158a7bf` | views/pages/deal-show.ejs:73 (markup) | До 5 файлов JPEG, PNG или WebP, по 2 МБ каждый. | `disputeFileLimits` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 9 | `2f34e90b61a81c847bf35b90` | views/pages/deal-show.ejs:75 (markup) | Для отправки обращения включите JavaScript. | `disputeJsRequired` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 10 | `bf2d729d95cd85f8b187adf0` | views/pages/following-feed.ejs:39 (markup) | Найдите интересных продавцов в каталоге и подпишитесь на них. | `followSellersHint` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 11 | `d96bbbbfff44e224f41096e6` | views/pages/my-listings.ejs:55 (markup) | Выберите другую вкладку или измените запрос. | `listingsEmptyHint` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 12 | `0186417f75ca09dce98ac165` | views/pages/my-listings.ejs:60 (markup) | Создать объявление | `createListing` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 13 | `20800243803fb4fa2e19d12c` | views/pages/my-listings.ejs:71 (markup) | Продлить выбранные | `renewSelectedListings` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 14 | `3812e78ae8c9e825f156e1b5` | views/pages/my-listings.ejs:73 (markup) | Архивировать выбранные | `archiveSelectedListings` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 15 | `57773c8e6ff4b9da9000a119` | views/pages/my-listings.ejs:161 (markup) | Публикация | `publication` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 16 | `077095a5de26940cd6408d8c` | views/pages/my-listings.ejs:162 (markup) | Срок действия (UTC) | `expiresUtc` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 17 | `7bd39a6604ef15bdd8d8a2d1` | views/pages/my-listings.ejs:163 (markup) | Последнее поднятие (UTC) | `lastBumpUtc` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 18 | `1f9eecb6b326ac217768b3ef` | views/pages/my-listings.ejs:165 (markup) | Следующее поднятие (UTC) | `nextBumpUtc` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 19 | `cdc85bdcb86c18193ed9f43f` | views/pages/my-listings.ejs:68 (attribute) | Действия с выбранными объявлениями | `selectedListingActions` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 20 | `40f6a74c72bfec878eb33868` | views/pages/my-purchases.ejs:17 (markup) | в ожидании решения | `pendingDecision` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 21 | `ef7f8c7bfd06c28e3595ac9c` | views/pages/my-purchases.ejs:22 (markup) | Договоритесь о передаче товара с другой стороной. Оплата через EuroMarket не проводится. | `arrangeHandover` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 22 | `36b7f2a350f21cf66dc03d20` | views/pages/my-purchases.ejs:23 (markup) | В этом разделе пока нет сделок. | `noDealsInSection` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 23 | `61ad785d8593bd3ad0d4ecd1` | views/pages/my-purchases.ejs:39 (markup) | Подробнее о сделке | `dealDetailsLink` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 24 | `cc0296866b69595972e6c5bb` | views/pages/my-purchases.ejs:40 (markup) | Открыт спор | `disputeOpen` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 25 | `eb0056e6b165b08cc1ded9ed` | views/pages/my-purchases.ejs:11 (attribute) | Роль в сделке | `dealRole` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 26 | `e78302361642328d1225c579` | views/pages/notifications.ejs:23 (attribute) | Страницы уведомлений | `notificationPages` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 27 | `5398a6c03cf5344bb5586b22` | views/pages/offer.ejs:10 (markup) | К предложениям | `backToOffers` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 28 | `44e643271055bb51e5d2fce0` | views/pages/offer.ejs:18 (markup) | Срок предложения истёк, объявление изменилось или стало недоступно для торга. | `offerNoLongerValid` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 29 | `01961309fd004b445d278ae0` | views/pages/offer.ejs:33 (markup) | Отправить встречную цену | `sendCounterOffer` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 30 | `e289e8d4108c0ae38d21d1ec` | views/pages/offer.ejs:40 (markup) | Запросить покупку по согласованной цене | `requestAgreedPrice` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 31 | `df3395786313d886a368d665` | views/pages/offer.ejs:43 (markup) | Открыть сделку | `openDeal` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 32 | `9b5951f4536b0bb9d0501581` | views/pages/offer.ejs:45 (markup) | История переговоров | `negotiationHistory` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 33 | `35706dc2851337ccad16678c` | views/pages/offers.ejs:12 (markup) | Отправленные | `sentOffers` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 34 | `1b5a6b0310dcca85fd66fdff` | views/pages/offers.ejs:13 (markup) | Полученные | `receivedOffers` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 35 | `555d35ebfecbf2907aefe7b3` | views/pages/offers.ejs:15 (markup) | Здесь пока нет предложений. | `noOffersYet` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 36 | `7e23ea61af85dccee65e11ea` | views/pages/offers.ejs:22 (markup) | Следующая страница | `nextPage` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 37 | `f72387ce963502564a76cb9d` | views/pages/offers.ejs:11 (attribute) | Направление предложений | `offersDirection` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 38 | `4455620777270f5129661469` | views/pages/profile.ejs:12 (markup) | Открыть мой публичный профиль | `openMyPublicProfile` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 39 | `abd7d3b21427e38127c9160d` | views/pages/profile.ejs:41 (markup) | Контактный телефон | `contactPhone` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 40 | `3c2abbb5aaf9ec05acfb6423` | views/pages/profile.ejs:48 (markup) | Международный формат, например +380 50 123 45 67. Пустое поле удаляет номер. | `phoneFormatHint` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 41 | `9f8c344eb235e76a716573be` | views/pages/profile.ejs:52 (markup) | Разрешить показ телефона в активных объявлениях | `allowPhoneOnListings` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 42 | `119a26a237afa32022c9b026` | views/pages/profile.ejs:59 (markup) | Подтверждение телефона | `phoneVerification` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 43 | `54e811360f1b09f027e20f74` | views/pages/profile.ejs:62 (markup) | Сначала сохраните номер телефона. | `savePhoneFirst` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 44 | `d025c4366be767b60fdb6250` | views/pages/profile.ejs:64 (markup) | Код из SMS действует 10 минут. | `smsExpiryHint` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 45 | `9d8df84cb72c59f35b6eaa66` | views/pages/profile.ejs:67 (markup) | Отправить код по SMS | `sendSmsCode` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 46 | `d20a8ecb28488127f7623d47` | views/pages/profile.ejs:74 (markup) | Подтвердить телефон | `verifyPhone` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 47 | `f287d5b851ec0d50e273395e` | views/pages/profile.ejs:84 (markup) | Сохранять просмотренные объявления | `keepBrowsingHistory` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 48 | `995a92ff2341684a630e5660` | views/pages/profile.ejs:86 (markup) | Включено | `settingOn` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 49 | `72f6b41d5cd25003a75ba0b8` | views/pages/profile.ejs:87 (markup) | Выключено | `settingOff` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 50 | `a9703b226162629051c2fb65` | views/pages/profile.ejs:90 (markup) | Сохранить настройку | `saveSetting` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 51 | `90c29d6c2f7a0142c94f1b02` | views/pages/recently-viewed.ejs:21 (markup) | Удалить все просмотры? | `removeAllViews` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 52 | `1ebc40b4d910795b5d2be674` | views/pages/recently-viewed.ejs:23 (markup) | Да, очистить историю | `confirmClearHistory` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 53 | `ef28101ec944eadb29565236` | views/pages/recently-viewed.ejs:36 (markup) | К поиску объявлений | `toListingSearch` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 54 | `e56b673123f5a00dde245c26` | views/pages/register.ejs:83 (markup) | Уже есть аккаунт? | `alreadyHaveAccount` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 55 | `e4555053151fb03172226e9f` | views/pages/saved-searches.ejs:14 (markup) | Посмотреть выбранные фильтры | `viewSelectedFilters` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 56 | `ca0f8fd72b601a8e61c81804` | views/pages/saved-searches.ejs:22 (markup) | Выберите фильтры в каталоге и сохраните поиск. | `saveSearchHint` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 57 | `43b5c0c981f61b68a4f81d6a` | views/pages/saved-searches.ejs:39 (markup) | Условия устарели. Обновите их, чтобы возобновить подбор. | `searchCriteriaOutdated` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 58 | `23aff9146bbaa82f1bd4fece` | views/pages/saved-searches.ejs:41 (markup) | Изменить условия | `editSearchCriteria` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 59 | `c7bd865182a24419c39a7252` | views/pages/saved-searches.ejs:48 (markup) | Уведомлять о новых объявлениях | `notifyNewListings` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 60 | `b61fe472eae3dd38230ee85c` | views/pages/saved-searches.ejs:51 (markup) | Сохранить изменения | `saveChanges` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 61 | `75d4b8588c6599cfdcef0772` | views/pages/saved-searches.ejs:52 (markup) | Удалить поиск | `deleteSearch` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 62 | `43b79af59ea67c5f3ccb53c5` | views/pages/search.ejs:104 (markup) | Город | `city` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 63 | `bcebb0233b03bc678382cff0` | views/pages/search.ejs:158 (markup) | Выберите валюту для фильтрации или сортировки по цене. | `choosePriceCurrency` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 64 | `a9931f3fccaab65ed04c52ef` | views/pages/search.ejs:260 (markup) | Попробуйте убрать один из фильтров или указать название товара, бренд либо модель. | `searchEmptyHint` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 65 | `ed89126ec2520059e2431724` | views/pages/search.ejs:227 (attribute) | Страницы результатов поиска | `searchResultsPages` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 66 | `5c5674c56828d580e7faeedd` | views/pages/seller-profile.ejs:24 (markup) | Подписчиков: | `followerCountLabel` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 67 | `597c8894e45ceac5670045be` | views/pages/seller-profile.ejs:31 (markup) | Войти, чтобы подписаться | `signInToFollow` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 68 | `0a4d484f8fb2b54f8058d06a` | views/pages/seller-profile.ejs:39 (markup) | Пожаловаться на продавца | `reportSeller` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 69 | `044aadfff9fb5fda0b49de80` | views/pages/seller-profile.ejs:51 (markup) | Войти, чтобы пожаловаться на продавца | `signInReportSeller` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 70 | `2a8feb8516f176633d386a45` | views/pages/seller-profile.ejs:56 (markup) | Активные объявления | `activeSellerListings` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 71 | `f7473fce5650773f86e12618` | views/pages/seller-profile.ejs:79 (markup) | У продавца пока нет активных объявлений. | `sellerNoActiveListings` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 72 | `5aecb77634a0a8e6d0997deb` | views/pages/seller-reviews.ejs:21 (markup) | Пожаловаться на отзыв | `reportReview` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 73 | `8cdc24c43136cad001cc63d8` | views/pages/seller-stats.ejs:13 (markup) | По объявлениям | `statsPerListing` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 74 | `e8555740acfb60509e0271f3` | views/pages/seller-stats.ejs:14 (markup) | У вас пока нет объявлений. | `noOwnListings` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 75 | `3730c8122d66b7e3589d85c3` | views/pages/seller-stats.ejs:17 (markup) | Статистика по объявлениям | `listingStats` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 76 | `e3e35e5d211fcae614aba0dd` | views/pages/seller-stats.ejs:19 (markup) | Объявление | `listing` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 77 | `2e8ba3d1ca3e29e826871c6e` | views/pages/seller-stats.ejs:19 (markup) | Просмотры | `listingViews` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 78 | `de8f77c3aad1640ce3558afe` | views/pages/seller-stats.ejs:19 (markup) | Диалоги | `listingConversations` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 79 | `cf8b5da343efb1bea1494fa4` | views/partials/attribute-fields.ejs:45 (markup) | Как выбрать состояние | `conditionHelp` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 80 | `41bffac67ffef759bfc040c5` | views/partials/breadcrumbs.ejs:2 (attribute) | Хлебные крошки | `breadcrumbsNav` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 81 | `6e791c032b815e20e045d5e1` | views/partials/compare-button.ejs:6 (markup) | Сравнить | `compareAction` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 82 | `a009c42fd6c2213036a31237` | views/partials/delivery-editor.ejs:27 (markup) | Сумма | `amount` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 83 | `eb3cab3abe2232a770fd6a96` | views/partials/header.ejs:75 (markup) | Страна объявлений | `listingCountry` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 84 | `1872e331a863801c48324dc5` | views/partials/listing-delivery.ejs:22 (markup) | Бесплатно | `free` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 85 | `9005f540388d5c764989155f` | views/partials/listing-editor.ejs:17 (markup) | Изменения отправляются на проверку. До одобрения объявление скрыто из каталога. | `editorModerationNotice` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 86 | `4428f40b4d3db97e135f9035` | views/partials/listing-editor.ejs:32 (markup) | Включите JavaScript для сохранения и загрузки фотографий. | `editorJsRequired` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 87 | `95ea3b8e951e0a3536b236dd` | views/partials/listing-editor.ejs:63 (markup) | Назад | `back` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 88 | `597e47cb6e50685f032f04af` | views/partials/listing-editor.ejs:91 (markup) | Укажите товар, бренд или модель. | `editorTitleHint` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 89 | `9d1e791f2bfa7387d172c565` | views/partials/listing-editor.ejs:94 (markup) | Укажите состояние, комплектацию и заметные дефекты. | `editorDescriptionHint` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 90 | `69774ddfd5636bee05492253` | views/partials/listing-editor.ejs:95 (markup) | Цена | `price` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 91 | `90ade3861a5ae5979851b871` | views/partials/listing-editor.ejs:98 (markup) | Валюта зависит от страны. При смене страны проверьте сумму. | `editorCurrencyHint` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 92 | `616a13b2b8003de30d79f347` | views/partials/listing-editor.ejs:113 (markup) | До 10 фотографий JPEG, PNG или WebP, до 5 МБ каждая. | `editorPhotoLimits` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 93 | `cc0514e3e680205a69d60928` | views/partials/listing-editor.ejs:121 (markup) | Перетащите файлы сюда или добавьте их с устройства. | `editorPhotoDrop` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 94 | `94646cd2d44521698edd7c99` | views/partials/listing-editor.ejs:130 (markup) | Отменить последнее удаление | `undoPhotoRemoval` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 95 | `16eb0d21a6558603410efdf9` | views/partials/listing-editor.ejs:20 (attribute) | Этапы объявления | `editorSteps` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 96 | `0191a61a6229ea0f2178c961` | views/partials/listing-editor.ejs:133 (attribute) | Фотография объявления | `listingPhoto` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 97 | `e47721ce1f95269ecb46c6c3` | views/partials/review-form.ejs:13 (markup) | Оценка | `rating` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 98 | `fbf4348b04e3bad03b318531` | views/partials/review-form.ejs:15 (markup) | Выберите оценку | `selectRating` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 99 | `dceb1112668f36d8674fe070` | views/partials/review-form.ejs:20 (markup) | Комментарий (необязательно) | `optionalReviewComment` | Экранированный вывод EJS, компиляция и аудит пройдены. |
| 100 | `fa13659d8b64803ba615a5bd` | views/partials/review-form.ejs:23 (markup) | Сохранить отзыв | `saveReview` | Экранированный вывод EJS, компиляция и аудит пройдены. |

## Контрольные точки

| Точка | Исправлено | Осталось в пакете | Уникальных кандидатов в аудите | Проверки |
|---:|---:|---:|---:|---|
| 25 | 25 | 75 | 259 | Словари на 8 языках, компиляция EJS и сверка ID. |
| 50 | 50 | 50 | 234 | Словари на 8 языках, компиляция EJS и сверка ID. |
| 75 | 75 | 25 | 209 | Словари на 8 языках, компиляция EJS и сверка ID. |
| 100 | 100 | 0 | 184 | Словари на 8 языках, компиляция EJS и сверка ID. |

## Проверки после пакета

- На изолированной `euromarket_test` прошли все 10 интеграционных наборов. Набор кабинета также повторно прошёл с выгрузкой HTML страницы сделки. Проверки SEO, CSRF и экранирования пользовательских значений входят в интеграционные наборы.
- Обычный i18n-аудит проходит. Строгий возвращает код 1. Осталось 184 вероятных пропуска и 637 спорных фрагментов, 6 связанных спорных выводов локализованы в этом пакете.
- Chrome измерил 21 маршрут на восьми языках при 320, 390, 768, 1024 и 1440 px. В 840 замерах свежих HTML-снимков из тестовой сборки горизонтальное переполнение и необработанные исключения JavaScript не выявлены. На 390 px на каждом языке дополнительно проверены пять шагов редактора, кнопка продолжения и подсказка об ограничениях фотографий. Отправка форм и опрос уведомлений на HTML-снимках не проверялись.

Помимо файлов из таблицы, затронуты подписи сводки в `views/admin/panel.ejs` и `views/partials/seller-metrics.ejs`. Переводы загружаются из существующего `services/i18n.js`.

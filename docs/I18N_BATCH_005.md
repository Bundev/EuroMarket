# EuroMarket — пакет локализации №5

**Итоговый статус INCOMPLETE.** Строгий аудит завершился с кодом 1 при 465 спорных совпадениях. Все 10 интеграционных наборов прошли на изолированной `euromarket_test` после последней правки заголовков. Подробности сверки 628 ID, форм, справочников и Chrome собраны в [итоговом отчёте](I18N_FINAL_REPORT.md).

Исходный замер: 703 ключа, 0 вероятных пропусков, 586 спорных и 70 технических совпадений. Строгий аудит вернул 1.

| Исходный файл | Текст | Ключ | ID |
|---|---|---|---|
| views/admin/category-edit.ejs | Настройки категории | `editCategoryTitle` | 63902382df4648fef1b4f273, f62e17a643f513b47355ad1f |
| views/admin/category-edit.ejs | Новая категория | `newCategoryTitle` | 44d91606daad3019b9073136, 6f7d09e8781c53518c778f96 |
| views/admin/delivery-edit.ejs | Настройки перевозчика | `editCarrierTitle` | 05560260d2c80c7d9cc74b6f, bdde4e6ba85c5e170dab8504 |
| views/admin/delivery-edit.ejs | Новый перевозчик | `newCarrierTitle` | 041d1551c341420332b8f9aa, f132af0538d788b334857fe1 |
| views/admin/delivery.ejs | Не указаны | `countriesNotSpecified` | 5f94dd1077dfea029b034a4c |
| views/admin/disputes.ejs | Споры | `adminDisputesTitle` | b4a5e37e2ce96cbf9241c3ef |
| views/admin/translations.ejs | Перевод сохранён | `translationExists` | a3dacd2fa00616c5d014e576 |
| views/admin/translations.ejs | Перевод отсутствует | `translationMissing` | 8eec9989d098a620a375319b |
| views/admin/user.ejs | Пользователь — администрирование | `adminUserTitle` | 5bc47c1803b6da4a9ec057a0 |
| views/pages/deal-show.ejs | К продажам | `backToSales` | 98673e8161ac41602bffe5c4 |
| views/pages/deal-show.ejs | К покупкам | `backToPurchases` | 7589167273b71e465ed11dee |
| views/pages/listing-show.ejs | Отключить уведомления о цене | `disablePriceAlerts` | ff9d11c352b5c0f96be30a99 |
| views/pages/listing-show.ejs | Сообщать о снижении цены | `enablePriceDropAlerts` | 4d01a9b17c0bc696c4260541 |
| views/pages/listing-show.ejs | К поиску | `returnToSearch` | 117edfe5dec066d874f1db8b |
| views/pages/my-listings.ejs | Отправить повторно | `resubmitListing` | aa658152c51625d8e15f65bd |
| views/pages/my-purchases.ejs | Вторая сторона подтвердила передачу. | `otherPartyConfirmedHandover` | c8f1fe9b4b827c9107126d4d |
| views/pages/offer.ejs | Переговоры о цене | `priceNegotiationTitle` | e5a399bed863b47ee1380ce2 |
| views/pages/recently-viewed.ejs | В истории нет доступных объявлений. | `historyNoAvailableListings` | 88d22907294d61d3b2893feb |
| views/pages/recently-viewed.ejs | История просмотров пока пуста. | `emptyViewingHistory` | 55605094c49d0d1a3f91703e |
| views/pages/search.ejs | Поиск объявлений | `listingSearchTitle` | b2a85e86a3e710167824b40e |
| views/pages/search.ejs | Поиск в избранном | `searchWithinFavorites` | 85309830989fa9c65177a7e7 |
| views/pages/search.ejs | Поиск в категории | `searchWithinCategory` | ea3d64fcfc7e778816540400 |
| views/pages/seller-profile.ejs | Профиль продавца | `sellerProfileTitle` | 5c90b32b4e8c48ba7d65c771 |
| views/partials/listing-editor.ejs | Редактирование объявления | `editListingTitle` | 356f898ea90bc95c7c398024, 53b64e5ef31c7a28260c6c73 |
| views/partials/listing-editor.ejs | Новое объявление | `newListingTitle` | 2655def93ed7f10817c49ba5, e063e8579b0f93f3a107f3c7 |

Новых ключей: 25. Повторно использованных ключей: 0.

## Ответы контроллеров

| Файлы | Текст | Ключ | ID |
|---|---|---|---|
| controllers/admin.controller.js | Проверьте параметры запроса. | `checkRequestParameters` | 4976ca46d298a48f5eac3b00 |
| controllers/admin.controller.js | Пользователь не найден. | `adminUserNotFound` | ab463e47a7bbff01798fa683 |
| controllers/deal.controller.js | Сделка не найдена. | `dealNotFound` | 3f45a8db0de965c8bb7a50a1 |
| controllers/deal.controller.js | Выберите допустимое действие. | `selectValidAction` | 23d677852e67cf670cbc21ca |
| controllers/dispute.controller.js | Спор не найден. | `disputeNotFound` | d3a055656fe9635967c431f8, 436a04c5a5c86d32eb7189fb, ed884634af28fb59ddd2c7c7 |
| controllers/dispute.controller.js | Обновите страницу спора. | `refreshDispute` | 1b1675cf59faaa6cc6770f4d |
| controllers/favorite.controller.js | Войдите в аккаунт, чтобы сохранять объявления. | `favoriteSignIn` | cfafa1ccf377ea488afff0b2 |
| controllers/favorite.controller.js, controllers/message.controller.js | Некорректное объявление. | `invalidListing` | 37a0cf85cb390dbbe4137f81, bf74f468b420f0eaa952647b |
| controllers/favorite.controller.js | Объявление больше недоступно. | `listingNoLongerAvailable` | 0e79e4a2ffc6468604eaab37 |
| controllers/follow.controller.js | Войдите в аккаунт, чтобы управлять подписками. | `followSignIn` | ffe5d94a2d6eb43d9089821e |
| controllers/follow.controller.js | Некорректный профиль продавца. | `invalidSellerProfile` | b38bd804a588566ed557dd08 |
| controllers/follow.controller.js | Выберите настройку уведомлений. | `selectNotificationSetting` | 77e6127c3a8d3d87dbcd7863 |
| controllers/listing.controller.js | Фотография не найдена | `photoNotFound` | 7731e4f020e79ec11ade07a3 |
| controllers/listing.controller.js | Выберите фотографии | `selectPhotos` | 43a6065cc196768542db957d |
| controllers/listing.controller.js | Не удалось сохранить фотографии. | `photosNotSaved` | dcb4928dc95121a349aa78ee |
| controllers/message.controller.js | Диалог не найден. | `conversationNotFound` | 5c6f44720be50917076b2765, 3c176287cfa9170f35551901 |
| controllers/message.controller.js | Некорректная страница сообщений. | `invalidMessagePage` | 5224f9a7f5f6005b7bbee43b |
| controllers/message.controller.js | Введите сообщение длиной от 1 до 2000 символов. | `messageLength` | 29f0acb2c8821e628d58fd62 |
| controllers/message.controller.js | Некорректное сообщение. | `invalidMessage` | 445e435c30e50e2fa82d39ae |
| controllers/notification.controller.js | Обновите список уведомлений. | `reloadNotifications` | 10d2c64fa42c8f0290187892 |
| controllers/notification.controller.js | Уведомление или связанная страница больше недоступны. | `notificationTargetUnavailable` | 439df39a3a4afa322f910b7b |
| controllers/phone.controller.js | Телефон недоступен. | `phoneUnavailable` | 9ed7e144c856adcc08c9e78c, eff002e875ce80acc4d84c88 |
| controllers/savedSearch.controller.js | Поиск не найден. | `savedSearchNotFound` | 92d2017d84fde608ad6e203e, 1bfc17a4fc3eed615075d453, e813a85b15ec92c32eeb1350 |
| controllers/search.controller.js | Некорректный запрос. | `invalidSearchRequest` | 2e5dae417ad82024b9d59054 |
| controllers/sellerTrust.controller.js | Продавец недоступен. | `sellerUnavailable` | e00fa6f11ec8f476d085739a |
| controllers/listing.controller.js | Объявление не найдено | `listingNotFound` | 3d0f553c04860ba42deba6ab, 81751eca8998862e8dd5f70b, 6e3a6e674261775ba4c8fa88, 57fca3c7bc3f3fb3088c8fa5, 6f3b22ca086244de871f4b42, 4c84bb2dc49b09dec7620443, ae7bd9a1243ff7b34ec21774, dd69e5df4036928f30408ddb, 24531e0e8ca66a5b85f66071, 361ae28ce2323a552307fb2c |
| controllers/profile.controller.js | Профиль недоступен. | `profileUnavailable` | 134f7b2cc4c193145b0d724b, e9b3bcd79ae432015f7b3e14 |
| controllers/search.controller.js | Категория не найдена | `categoryNotFound` | 2a1dfeebb4d3ab76dd56ad3a |

Новых ключей: 25. Повторно использованных: 3.

## Навигация администратора

| ID | Исходная позиция | Текст |
|---|---|---|
| `44c945db6dff597a775e5440` | views/admin/nav.ejs:3 | Обзор |
| `8a011554be0b3abfc12b0410` | views/admin/nav.ejs:3 | Задачи, требующие внимания |
| `e21783d1ca58ca62761ebf83` | views/admin/nav.ejs:3 | Пользователи |
| `7dcbc58a1274a7421a902e51` | views/admin/nav.ejs:3 | Всего пользователей |
| `5532e209e5d4a612f8e321b4` | views/admin/nav.ejs:4 | Всего объявлений |
| `4caca07879b203691c19a497` | views/admin/nav.ejs:4 | Модерация |
| `81e766e1ea3e6dda31ed4a2e` | views/admin/nav.ejs:4 | На проверке |
| `2eca80a5ad652cc379146465` | views/admin/nav.ejs:5 | Жалобы |
| `22a2301a97ec6a41424fcf94` | views/admin/nav.ejs:5 | Открытые жалобы |
| `dc63d44197540b1510748ef1` | views/admin/nav.ejs:5 | Споры |
| `90ed3fd4a0c68ef2ce2c678f` | views/admin/nav.ejs:5 | Открытые споры |
| `e48c747a27bbe39dc42edea6` | views/admin/nav.ejs:6 | Отзывы |
| `7fba7f8de5a0a3cc81dee568` | views/admin/nav.ejs:6 | На проверке |
| `07a529c17285329fe195683d` | views/admin/nav.ejs:6 | Всего категорий |
| `659c4f9440b6f35c899ddeda` | views/admin/nav.ejs:6 | Всего перевозчиков |
| `86c14879d4b4837a6c700c3f` | views/admin/nav.ejs:6 | Журнал |
| `3df2d5da1563f0d5a814f4cc` | views/admin/nav.ejs:6 | Всего записей |

Новых ключей: 15.

## Независимая сверка заголовков

- `views/admin/categories.ejs` · «Категории» · `categories`
- `views/admin/panel.ejs` · «Администрирование» · `administration`
- `views/admin/translations.ejs` · «Переводы» · `translations`
- `views/pages/deal-show.ejs` · «Сделка №» · `dealNumberPrefix`
- `views/pages/dispute-show.ejs` · «Спор №» · `disputeNumberPrefix`
- `views/pages/following-feed.ejs` · «Лента подписок» · `followingFeed`
- `views/pages/following.ejs` · «Подписки» · `following`
- `views/pages/home.ejs` · «Главная» · `home`
- `views/pages/messages.ejs` · «Сообщения» · `messages`
- `views/pages/my-listings.ejs` · «Мои объявления» · `listings`
- `views/pages/my-purchases.ejs` · «Мои покупки» · `purchases`
- `views/pages/notifications.ejs` · «Уведомления» · `notifications`
- `views/pages/offers.ejs` · «Предложения цены» · `priceOffers`
- `views/pages/profile.ejs` · «Мой профиль» · `profile`
- `views/pages/recently-viewed.ejs` · «Недавно просмотренные» · `recentlyViewed`
- `views/pages/recommendations.ejs` · «Рекомендации» · `recommendations`
- `views/pages/saved-searches.ejs` · «Сохранённые поиски» · `savedSearches`
- `views/pages/seller-reviews.ejs` · «Отзывы о продавце» · `reviewSellerHeading`
- `views/pages/seller-stats.ejs` · «Статистика продавца» · `statistics`

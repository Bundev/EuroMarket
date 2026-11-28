# Локализация EuroMarket. Пакет №13

**BATCH_COMPLETE / I18N_INCOMPLETE**. Закрыты 50 выбранных ID из 121. Остался 71. Совпадения строгого аудита: 132 → 107, код 1. Обычный аудит и шесть регрессий прошли. Целевые интеграционные наборы account, auth-security и notifications прошли.

Для пакета выбраны связанные ошибки маршрутов, цены и SEO, а также уведомления. Очередь зафиксирована до изменений. Исправлено 31 записей, для 19 подтверждён действующий перевод. Добавлено 22 ключей на восьми языках. В сверке сохранены все 628 ID.

| Точка | Закрыто | Осталось | Совпадения строгого аудита | Код |
|---|---:|---:|---:|---:|
| C1 | 10 | 111 | 124 | 1 |
| C2 | 20 | 101 | 122 | 1 |
| C3 | 30 | 91 | 116 | 1 |
| C4 | 40 | 81 | 111 | 1 |
| C5 | 50 | 71 | 107 | 1 |

В очереди из 165 исходных строгих совпадений осталось 112 на проверку. Исчезнувшее совпадение e6914a86214b61921883d9af сохранило подтверждение пути перевода лимита фотографий из пакета №12. В текущем аудите 0 новых совпадений относительно исходного снимка.

| Исходный ID | Статус | Место | Ключ | Подтверждение |
|---|---|---|---|---|
| `33fb9816556779d03ee59cf4` | fixed | `controllers/auth.controller.js:12` | `authRegistrationAccepted` | Единый ответ для нового и существующего адреса. HTML-ссылка фиксирована; её подпись берётся из каталога. Код 201 сохранён. |
| `fed71f6b9bfba0f546b56fdd` | fixed | `controllers/search.controller.js:232` | `savedSearchPriceFrom` | Метка фильтра минимальной цены с параметрами. |
| `d1a07dd051a7898deef840f2` | fixed | `controllers/search.controller.js:233` | `savedSearchPriceTo` | Метка фильтра максимальной цены с параметрами. |
| `98032690f80cf73d31666981` | fixed | `controllers/seller.controller.js:34` | `localizedPageSuffix` | Локализованный SEO-шаблон профиля получает исходные параметры продавца и страницы. |
| `bf5a37730318c73b503c0321` | fixed | `controllers/seller.controller.js:36` | `sellerSeoNamed` | Локализованный SEO-шаблон профиля получает исходные параметры продавца и страницы. |
| `e2a100a671147e7790385ab4` | fixed | `controllers/seller.controller.js:36` | `sellerSeoNumber` | Локализованный SEO-шаблон профиля получает исходные параметры продавца и страницы. |
| `8c19e80856b81c441d834997` | fixed | `controllers/seller.controller.js:43` | `sellerSeoDescription` | Локализованный SEO-шаблон профиля получает исходные параметры продавца и страницы. |
| `0fe256a395500128907e49c8` | fixed | `controllers/seller.controller.js:43` | `sellerSeoDescription` | Локализованный SEO-шаблон профиля получает исходные параметры продавца и страницы. |
| `a6693203ec1ac5059e863b35` | fixed | `controllers/seller.controller.js:43` | `sellerSeoDescription` | Локализованный SEO-шаблон профиля получает исходные параметры продавца и страницы. |
| `80a4b915f4679e8f64270b93` | already_localized | `models/admin.model.js:100` | `adminUserNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `12b237600f64407206cf7157` | already_localized | `models/admin.model.js:116` | `listingNotFoundSentence` | HTTP-обработчик передаёт error.message через uiText. |
| `9612898f133604b0debc5fc9` | already_localized | `models/admin.model.js:154` | `reviewNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `728cca853a96d5eeef126a5a` | fixed | `models/admin.model.js:166` | `dealReviewPublished` | Страница и API уведомлений переводят точный текст через uiText; для сделки сохраняется суффикс. |
| `da55896553d2d0052ff2df20` | already_localized | `models/admin.model.js:116` | `listingNotFoundSentence` | HTTP-обработчик передаёт error.message через uiText. |
| `e25fbad16b9360212adc95f5` | fixed | `models/category.model.js:68` | `serviceRequiresContact` | HTTP-обработчик передаёт error.message через uiText. |
| `67144a7194ce70bbd81dacc1` | already_localized | `models/deal.model.js:97` | `dealNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `ebbb7115e68ecc33d5c73554` | already_localized | `models/deal.model.js:97` | `dealNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `381740cd279879f0f9412b5f` | already_localized | `models/deal.model.js:145` | `sellerHandoverConfirmed` | Страница и API уведомлений переводят точный текст через uiText; для сделки сохраняется суффикс. |
| `b1ce706b32dc2f7651f466f5` | already_localized | `models/deal.model.js:145` | `buyerReceiptConfirmed` | Страница и API уведомлений переводят точный текст через uiText; для сделки сохраняется суффикс. |
| `df50d4cac392c5cfdb46e2d5` | already_localized | `models/deal.model.js:152` | `dealFinishedEvent` | Страница и API уведомлений переводят точный текст через uiText; для сделки сохраняется суффикс. |
| `f8861421a469061311b97ed8` | already_localized | `models/deal.model.js:152` | `dealFinishedEvent` | Страница и API уведомлений переводят точный текст через uiText; для сделки сохраняется суффикс. |
| `2c9106768119c22521e4d658` | fixed | `views/pages/my-purchases.ejs:33` | `unavailableListing` | SQL возвращает NULL при прежнем условии недоступности. EJS подставляет перевод, реальный заголовок остаётся без изменений. |
| `62a0a0d2548fc0bcc08b8a00` | fixed | `models/deliveryCarrier.model.js:45` | `carrierNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `517468724024140f3d5252cf` | fixed | `models/deliveryCarrier.model.js:56` | `carrierDirectoryChanged` | HTTP-обработчик передаёт error.message через uiText. |
| `04fc95cb5b992832c5f388fa` | fixed | `models/deliveryCarrier.model.js:57` | `carrierUniversalCountries` | HTTP-обработчик передаёт error.message через uiText. |
| `955fa57b25050fc367fc963c` | fixed | `models/deliveryCarrier.model.js:58` | `carrierCountryRequired` | HTTP-обработчик передаёт error.message через uiText. |
| `ad1595a4e09334cfd71fcbd6` | fixed | `models/deliveryCarrier.model.js:64` | `carrierActiveCountries` | HTTP-обработчик передаёт error.message через uiText. |
| `06e103adc5d1eda8b7207bea` | fixed | `models/deliveryCarrier.model.js:86` | `carrierCodeConflict` | HTTP-обработчик передаёт error.message через uiText. |
| `9e490f540d9199457ebe0429` | already_localized | `models/dispute.model.js:96` | `dealNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `7bc828e5f9b491f8688ef195` | already_localized | `models/dispute.model.js:96` | `dealNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `0c29eeb355a767561013870a` | already_localized | `models/dispute.model.js:121` | `disputeNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `8a022c2077e526544456d277` | already_localized | `models/dispute.model.js:121` | `disputeNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `1219a140517c419a3b22b18e` | fixed | `controllers/follow.controller.js:31` | `cannotFollowOwnProfile` | JSON-ответ переводит ошибку модели, сохраняя её статус. |
| `561dd324de82c149c6389948` | fixed | `controllers/follow.controller.js:31` | `followSignIn` | JSON-ответ переводит ошибку модели, сохраняя её статус. |
| `7f29d5bf75c9c0a01e515b97` | fixed | `controllers/follow.controller.js:31` | `sellerUnavailable` | JSON-ответ переводит ошибку модели, сохраняя её статус. |
| `c6300a79ce49f79b17988e2d` | fixed | `models/listing.model.js:199` | `listingVersionConflict` | Редактор переводит ошибку модели через listingAttributes.errorText и uiText. |
| `0a54ffed895c3edef49c2802` | fixed | `models/listing.model.js:207` | `listingReviewDelivery` | Редактор переводит ошибку модели через listingAttributes.errorText и uiText. |
| `57d189fa5165e08ecac07784` | fixed | `models/listing.model.js:258` | `listingPhotoSetChanged` | Редактор переводит ошибку модели через listingAttributes.errorText и uiText. |
| `16a1c1e93a57e5bf6bcd9571` | fixed | `models/listing.model.js:261` | `listingReloadBeforePhotoRemoval` | Редактор переводит ошибку модели через listingAttributes.errorText и uiText. |
| `e6914a86214b61921883d9af` | already_localized | `models/listing.model.js:263` | `listingPhotoStorageLimit` | Путь через updateEditorPhotos и listingAttributes.errorText проверен также в пакете №12. |
| `0cb7b2a25e7c39d055528b04` | fixed | `models/listing.model.js:313` | `listingResolveOpenDeal` | HTTP-обработчик передаёт error.message через uiText. |
| `3e310d6b1abd49cf9eb4d72d` | fixed | `models/listing.model.js:316` | `purchaseClosedListingSold` | Страница и API уведомлений переводят точный текст через uiText; для сделки сохраняется суффикс. |
| `c6fa1119c4036ffb6e14f637` | already_localized | `models/listingLifecycle.model.js:6` | `unavailableListing` | listingLifecycle.controller.js переводит причины пропуска через uiText. |
| `14265798202ebecfc6989a5b` | already_localized | `models/listingModeration.model.js:8` | `accountUnavailable` | Контроллер редактирования переводит ошибку через listingAttributes.errorText. |
| `a0b0dc0b8d41aa1ed3216925` | fixed | `models/listingModeration.model.js:10` | `listingUnavailableSentence` | Контроллер редактирования переводит ошибки модели через listingAttributes.errorText и uiText. |
| `8a81a0d17d23147cda56b22e` | fixed | `models/listingModeration.model.js:14` | `listingReservedEditConflict` | Контроллер редактирования переводит ошибки модели через listingAttributes.errorText и uiText. |
| `2138e309efad71f75a296d23` | fixed | `controllers/notification.controller.js:33` | `savedSearchListingNotification` | Точный формат существующего уведомления распознаётся при чтении страницы и JSON API, включая ранее записанные строки. |
| `026ea880a25d5d1df4b3eb7d` | fixed | `controllers/notification.controller.js:35` | `followedSellerListingNotification` | Точный формат существующего уведомления распознаётся при чтении страницы и JSON API, включая ранее записанные строки. |
| `92c671158a56c94886b80c2d` | already_localized | `models/review.model.js:15` | `dealNotFound` | HTTP-обработчик передаёт error.message через uiText. |
| `44132e5a4a6b88c11bd30c55` | already_localized | `models/review.model.js:24` | `reviewNotFound` | HTTP-обработчик передаёт error.message через uiText. |

## Проверки

Изменённые файлы приложения: `controllers/auth.controller.js`, `controllers/search.controller.js`, `controllers/seller.controller.js`, `services/i18n.js`, `models/deal.model.js`, `views/pages/my-purchases.ejs`, `controllers/follow.controller.js`, `controllers/notification.controller.js`.

Прошли синтаксис изменённых JS и компиляция изменённого EJS, обычный аудит, шесть регрессий и отдельная проверка логики страницы и JSON API уведомлений на восьми языках с подставной моделью. Целевые интеграционные наборы account, auth-security и notifications прошли. Для интеграционных проверок использован отдельный экземпляр MariaDB и ограниченная учётная запись с подтверждённой базой `euromarket_test`.

Полный npm test, HTTP-прогон восьми языков и Chrome отложены. Следующий пакет начинает с remaining в файле состояния. Миграции не требуются. Рабочая БД, .env и production не затронуты.

# Локализация EuroMarket. Пакет №14

**BATCH_COMPLETE / I18N_INCOMPLETE**. Закрыты 50 выбранных ID из 71. Остался 21. Совпадения строгого аудита: 107 → 85, код 1. Обычный аудит и шесть регрессий прошли. Пять целевых интеграционных наборов прошли.

Очередь выбрана до изменений. В неё вошли связанные жалобы, ошибки перевода, загрузки и авторизации, навигация и подписи. Исправлено 25 записей, для 19 подтверждён действующий перевод, 6 технические. Добавлено 19 ключей на восьми языках. В сверке сохранены все 628 ID.

| Точка | Закрыто | Осталось | Совпадения строгого аудита | Код |
|---|---:|---:|---:|---:|
| C1 | 10 | 61 | 100 | 1 |
| C2 | 20 | 51 | 93 | 1 |
| C3 | 30 | 41 | 93 | 1 |
| C4 | 40 | 31 | 88 | 1 |
| C5 | 50 | 21 | 85 | 1 |

В очереди из 165 исторических строгих совпадений осталось 81 из ранее открытых 112. Исчезнувшее совпадение e6914a86214b61921883d9af сохранило доказательство пакета №12. В текущем аудите 0 новых совпадений относительно исходного снимка.

| Исходный ID | Статус | Место | Ключ | Подтверждение |
|---|---|---|---|---|
| `1a2213b9aca065b32a0f7d43` | already_localized | `models/review.model.js:52` | sellerNotFound | Ошибка модели передаётся через uiText(error.message) в обработчике маршрута. |
| `09c8ebb7ab4cfa29438cd3c1` | already_localized | `models/review.model.js:24` | reviewNotFound | Ошибка модели передаётся через uiText(error.message) в обработчике маршрута. |
| `170d93f688067db2b74c0a6e` | already_localized | `models/review.model.js:24` | reviewNotFound | Ошибка модели передаётся через uiText(error.message) в обработчике маршрута. |
| `b6a1eed61675117c4ba09736` | fixed | `models/sellerReport.model.js:5` | reportFraud | Подписи проходят через uiText, коды формы и хранения остаются прежними. В профиле продавца и списке жалоб. |
| `7e49e393fb61876afc5beda2` | fixed | `models/sellerReport.model.js:5` | reportHarassment | Подписи проходят через uiText, коды формы и хранения остаются прежними. В профиле продавца и списке жалоб. |
| `3785de75da4f1234ae259cf6` | fixed | `models/sellerReport.model.js:5` | reportImpersonation | Подписи проходят через uiText, коды формы и хранения остаются прежними. В профиле продавца и списке жалоб. |
| `c293ca288ab43223cb88e5bc` | fixed | `models/sellerReport.model.js:5` | disputeOther | Подписи проходят через uiText, коды формы и хранения остаются прежними. В профиле продавца и списке жалоб. |
| `6f314fef608cc59fd50e6379` | fixed | `models/sellerReport.model.js:33` | sellerReportAlreadyClosed | Ошибка модели передаётся через uiText(error.message) в обработчике маршрута. |
| `5ada04d0d378e92af6d7c399` | fixed | `models/translations.model.js:46` | translationRecordMissing | Ошибка модели передаётся через uiText(error.message) в обработчике маршрута. |
| `90426a8be1770aa1ec2dd865` | fixed | `models/translations.model.js:51` | translationPublishedOnly | Ошибка модели передаётся через uiText(error.message) в обработчике маршрута. |
| `beba7c42bfb00775a3ceeb3a` | fixed | `models/translations.model.js:52` | translationSourceChanged | Ошибка модели передаётся через uiText(error.message) в обработчике маршрута. |
| `600cc6a8957163aa29eaffcd` | fixed | `models/translationTerms.model.js:39` | searchDictionaryLimit | Ошибка модели передаётся через uiText(error.message) в обработчике маршрута. |
| `86bf3ee98d47ebc701b20cdd` | fixed | `middleware/httpSecurity.js:32` | httpsRequired | Ответ выполняется до сессии. Язык определяется из Accept-Language, статус и проверка req.secure сохранены. |
| `9b240848767118be8d6e3a02` | fixed | `middleware/uploadDispute.js:9` | disputeImageFormats | Ошибка фильтра Multer доходит до routes/dispute.routes.js и переводится через uiText. |
| `ac3cf45b498f53378cc6ad3c` | technical | `middleware/uploadDispute.js:22` |  | Ветка req.aborted завершает обработку до ответа. Исключение обозначает разрыв соединения. |
| `2c329091173e1e852ce0c6fd` | fixed | `middleware/uploadDispute.js:44` | disputeFileLimits | Ошибка Multer использует готовый ключ с тем же количеством и размером. |
| `9160c4fe46b068443be5afcc` | technical | `middleware/uploadListing.js:26` | uploadListingPhotosFailed | Фильтр передаёт причину в Multer; callback uploadListing возвращает общий локализованный ответ, без исходной строки. |
| `3984259ec749ed5eeb3f39cb` | fixed | `services/authSecurity.js:9` | authAttemptLimited | Исключение обрабатывается централизованно; тело ответа 429 переводится. Retry-After сохранён. |
| `794a484b3962c6c96e332b93` | fixed | `services/authSecurity.js:23` | authAttemptLimited | Исключение обрабатывается централизованно; тело ответа 429 переводится. Retry-After сохранён. |
| `08b590df564aaccb4ba7de9c` | fixed | `services/authSecurity.js:27` | authServiceUnavailable | Тело ответа 503 переведено без изменения обработки сбоя. |
| `add4e1cf8c2bd09ede1e2d32` | already_localized | `services/breadcrumbs.js:12` | adminUsers | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `10918757337b13207f6daff1` | already_localized | `services/breadcrumbs.js:12` | adminReports | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `d43d8962cfda4d2cc7e5711b` | already_localized | `services/breadcrumbs.js:13` | adminModeration | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `667f614703e8bab41f06f469` | already_localized | `services/breadcrumbs.js:13` | adminReviews | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `9b1647a7ece590f2ef28e58b` | already_localized | `services/breadcrumbs.js:13` | adminDisputesTitle | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `7e7120ece55ddc345e4cbcd9` | already_localized | `services/breadcrumbs.js:22` | newCategoryTitle | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `95818c292248697c188a6712` | already_localized | `services/breadcrumbs.js:22` | editCategoryTitle | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `45214d4da389c9e80a6443b9` | already_localized | `services/breadcrumbs.js:26` | newCarrierTitle | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `59607c9daabdb8316819ae4c` | already_localized | `services/breadcrumbs.js:26` | editCarrierTitle | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `2d2be93d566cb24fc45e9248` | already_localized | `services/breadcrumbs.js:31` | editListingTitle | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `a49d22febce0d972ad4e0b2e` | already_localized | `services/breadcrumbs.js:32` | newListingTitle | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `0a50f442e3d15528a43359d2` | already_localized | `services/breadcrumbs.js:12` | adminReports | forRequest формирует служебные хлебные крошки. partial breadcrumbs переводит item.name через uiText для этого пути. |
| `1f1dea02fc50f4ea5c1ed82b` | fixed | `services/carrierLogos.js:25` | carrierStaticLogoRequired | Ошибка модели передаётся через uiText(error.message) в обработчике маршрута. |
| `edcb221fdca5a07dcbc0efb3` | already_localized | `services/listingAttributes.js:159` | invalidSavedAttributes | Ошибка использует стабильный ключ, который переводится через errorText. Исходный литерал уже заменён. |
| `f076762d79b3861afec76ac9` | fixed | `services/listingImages.js:24` | imageProcessingBusy | Ошибка кодирования переводится через uiText в обработчике спора или редактора. |
| `3ac34919b28ba1def180a3ac` | fixed | `services/listingImages.js:29` | imageProcessingBusy | Ошибка кодирования переводится через uiText в обработчике спора или редактора. |
| `e9a82bbae5a1d413b7d81cb5` | fixed | `services/listingImages.js:41` | imageDamaged | Ошибка кодирования переводится через uiText в обработчике спора или редактора. |
| `0215b4c22ad3afc1188dc595` | fixed | `services/listingImages.js:61` | imageTooLargeOrAnimated | Ошибка кодирования переводится через uiText в обработчике спора или редактора. |
| `b9b6eae44e7e4dd7fe0d30ae` | technical | `services/listingImages.js:155` | moderationBadPhoto | В approve validateForReview перехватывается и возвращает общий переведённый ответ 409; детали проверки пути и файла остаются внутренними. |
| `78018b23a7dd2f8624528a6a` | technical | `services/listingImages.js:160` | moderationBadPhoto | В approve validateForReview перехватывается и возвращает общий переведённый ответ 409; детали проверки пути и файла остаются внутренними. |
| `3c51366d15caf255e0739fe6` | technical | `services/listingImages.js:167` | moderationBadPhoto | В approve validateForReview перехватывается и возвращает общий локализованный ответ 409. |
| `ebde0afc9a915466859c0d26` | technical | `services/logError.js:2` |  | Текст принадлежит карте кодов services/logError.js и используется только в серверной диагностике. |
| `240dc30c0834f591d761097c` | fixed | `config/reportReasons.js:2` | reportFraud | Подписи проходят через uiText, коды формы и хранения остаются прежними. В форме объявления и админке. |
| `57013d84d192d7ea36520582` | fixed | `config/reportReasons.js:2` | reportProhibitedItem | Подписи проходят через uiText, коды формы и хранения остаются прежними. В форме объявления и админке. |
| `69fe00f017b29bc98e9cccb5` | fixed | `config/reportReasons.js:2` | reportSpam | Подписи проходят через uiText, коды формы и хранения остаются прежними. В форме объявления и админке. |
| `d14a1d170c18b511a43144dd` | fixed | `config/reportReasons.js:3` | reportWrongCategory | Подписи проходят через uiText, коды формы и хранения остаются прежними. В форме объявления и админке. |
| `f4d15714d7a050db82a26a26` | fixed | `config/reportReasons.js:3` | disputeOther | Подписи проходят через uiText, коды формы и хранения остаются прежними. В форме объявления и админке. |
| `109b3afe4fbdee0bd657920b` | already_localized | `views/pages/listing-show.ejs:206` | signInMessageProvider / signInToMessage | Гостевая кнопка использует полную переводимую фразу в обеих ветках. |
| `25972a8246c143b5d4f86d3c` | already_localized | `views/pages/listing-show.ejs:224` | messageProvider / messageSeller | Кнопка сообщения использует полную переводимую фразу в обеих ветках. |
| `a65e396619c024500525707c` | already_localized | `views/pages/seller-reviews.ejs:15` | ratingOutOfFiveLabel | Доступное имя рейтинга формируется из целого ключа с параметром rating; литерал остался резервным. |

## Проверки

Изменённые файлы приложения: `views/pages/seller-profile.ejs`, `views/admin/seller-reports.ejs`, `services/i18n.js`, `middleware/httpSecurity.js`, `middleware/uploadDispute.js`, `services/authSecurity.js`, `views/pages/listing-show.ejs`, `views/admin/panel.ejs`.

Прошли синтаксис JS, компиляция EJS, обычный аудит, шесть регрессий и целевые проверки HTTPS, хлебных крошек и подписей жалоб на восьми языках. Пять целевых интеграционных наборов прошли. Интеграционный процесс использовал отдельный экземпляр MariaDB с проверкой фактической базы `euromarket_test` и ограниченной учётной записью.

Полный npm test, отдельная HTTP-матрица восьми языков и Chrome отложены. Продолжение начинается с remaining в состоянии пакета. Миграции не требуются. Рабочая БД, .env и production не изменялись.

Первый прогон auth-security выявил ошибку локализации в ответе без res.locals. Добавлен резервный ответ, после чего целевой набор прошёл. Ответ 429, Retry-After и резервный текст отдельно проверены на восьми языках.

# EuroMarket — пакет №10

**INCOMPLETE.** Исходно 1004 ключа, 217 открытых исторических ID и 198 спорных совпадений. Итог: 1034 ключей, 33 закрытых ID, 184 открытых ID, 164 спорных совпадения.

| ID | Исходный файл | Текст | Ключ |
|---|---|---|---|
| `7f629a4738af2a4ab418b346` | views/admin/reviews.ejs | Нет отзывов, ожидающих проверки. | `reviewsAwaitingEmpty` |
| `88ae5008ca4b46aa3f631857` | views/admin/reviews.ejs | Отзывов пока нет. | `reviewsEmpty` |
| `5965e202bf7b8263fb65aec7` | views/admin/reviews.ejs | Одобренных отзывов пока нет. | `reviewsApprovedEmpty` |
| `1101bb82f877aa47b62311e5` | views/admin/reviews.ejs | Отклонённых отзывов пока нет. | `reviewsRejectedEmpty` |
| `eb7622d360dedb45dcc801d8` | views/pages/compare.ejs | Местоположение | `listingLocation` |
| `09dcce9828214f9aa44be123` | views/pages/home.ejs | В стране « | `homeNoListingsInCountry` |
| `983be61b44130ab6019af834` | views/pages/home.ejs | » пока нет опубликованных объявлений. | `homeNoListingsInCountry` |
| `5c2c781e7abe29d5f88573af` | views/pages/home.ejs | Пока нет опубликованных объявлений. | `homeNoListingsYet` |
| `1fd804cca09f860b482f4ea1` | views/pages/home.ejs | Вам может понравиться | `recommendationHeading` |
| `2b43b4a7a8ceeac8dfff39b7` | views/pages/listing-show.ejs | Похожие объявления | `relatedListingsHeading` |
| `7a509a1b972e619d97b61623` | views/pages/login.ejs | Вход в EuroMarket | `signInBrandTitle` |
| `5d86ad199b9ce4729c2917fd` | views/pages/login.ejs | Зарегистрироваться | `registerAction` |
| `3f8945877d9dfe4247e9491d` | views/pages/my-listings.ejs | Нет фотографии | `photoUnavailableLabel` |
| `90fcf2b270bda2176fb51eef` | views/pages/register.ejs | Зарегистрироваться | `registerAction` |
| `104de3e2cb60062f9a932d37` | views/pages/seller-reviews.ejs | · изменён | `reviewEditedLabel` |
| `e1c7b60eb0cc359215066f1b` | views/partials/attribute-fields.ejs | Характеристики для поиска | `attributeFilterHeading` |
| `54acf565cca33a63282a2fd7` | views/partials/delivery-editor.ejs | (необязательно) | `optionalSuffix` |
| `2292be3158a51c79d83d5dc2` | views/partials/listing-editor.ejs | Категория и место | `editorCategoryPlace` |
| `ed73de8446a4ea6de0344189` | views/partials/listing-editor.ejs | Описание и цена | `editorDescriptionPrice` |
| `b7866d0563bf70f597319c1b` | controllers/listing.controller.js | Выбрана неверная категория или страна | `listingCategoryCountryInvalid` |
| `6d20ee0b5ab506595f7fb383` | controllers/listing.controller.js | Проверьте введённые данные | `checkEnteredListingData` |
| `ff44a5e2f697198e9ec23c34` | controllers/listing.controller.js | Выбрана неверная категория | `listingCategoryInvalid` |
| `d06a69762571940802d9c759` | controllers/listing.controller.js | Фотография не найдена. | `listingPhotoMissing` |
| `4edc76f273874314d8eec90b` | controllers/listing.controller.js | Можно хранить до 10 фотографий. | `listingPhotoStorageLimit` |
| `02f4ca1d41e1799bb02407e3` | controllers/listing.controller.js | Объявление не найдено или уже опубликовано | `listingMissingOrPublished` |
| `a8c1d1a241d46e14996fb960` | controllers/listing.controller.js | Ошибка публикации объявления | `listingPublishFailed` |
| `4eb2b47c0ebe52147178a5c3` | controllers/listing.controller.js | Объявление не найдено или уже снято с публикации | `listingMissingOrUnpublished` |
| `102f7f27a72152e25ca9f1b3` | controllers/listing.controller.js | Объявление не найдено или недоступно для продажи | `listingMissingOrNotForSale` |
| `be6fc9070e23e1dbff86137e` | middleware/uploadDispute.js | Загрузка занята. Повторите попытку позже. | `uploadBusy` |
| `79e749ffed900a38005591d8` | middleware/uploadDispute.js | Обработанная фотография слишком большая. | `uploadPhotoProcessedTooLarge` |
| `5c090f1efeb1172a5a43c190` | middleware/uploadListing.js | Загрузка занята. Повторите попытку позже. | `uploadBusy` |
| `13f3ed63305320fc91c4774e` | middleware/uploadListing.js | Не удалось загрузить фотографии. Проверьте формат и ограничения загрузки. | `uploadListingPhotosFailed` |
| `7295a84c6314ec7f9003f7df` | middleware/uploadListing.js | Не удалось начать загрузку фотографий. | `uploadListingStartFailed` |

## Интеграционные проверки

На изолированном экземпляре MariaDB с ограниченной учётной записью для `euromarket_test` команда `npm test` завершилась с кодом 0. Прошли 10 из 10 наборов. Для продолжения используйте открытые ID из файла состояния и сверки. Полная матрица Chrome остаётся открытой до завершения классификации.

# Локализация EuroMarket. Пакет №12

**BATCH_COMPLETE / I18N_INCOMPLETE.** Закрыты 50 из 50 выбранных ID. Из 171 открытой записи осталось 121. Строгий аудит: 161 → 132 совпадения, код 1. Контрольные точки 10/20/30/40/50 сохранены. Обычный аудит, шесть регрессий, целевой интеграционный набор и проверка клиентских меток на восьми языках прошли.

Очередь зафиксирована до изменений. Выбраны связанные подписи, сообщения и SEO-строки в EJS, клиентских скриптах и контроллерах. Код аудитора сохранён. В реестре 628 уникальных ID. Созданы 15 ключей. Исправлены 33 записи; 13 уже локализованы, 4 технические.

## Контрольные точки

| Точка | Закрыто | Осталось исторических ID | Строгие совпадения | Exit |
|---|---:|---:|---:|---:|
| C1 | 10 | 161 | 154 | 1 |
| C2 | 20 | 151 | 150 | 1 |
| C3 | 30 | 141 | 146 | 1 |
| C4 | 40 | 131 | 139 | 1 |
| C5 | 50 | 121 | 132 | 1 |

Отдельно сохранены 165 унаследованных и 161 исходное текущее совпадение. В предыдущей очереди 27 совпадений подтверждены правками и ещё одно подтверждено по пути перевода ошибки лимита фото. В текущем аудите новых ID относительно исходного снимка нет.

## Доказательства

| Исходный ID | Статус | Место | Подтверждение |
|---|---|---|---|
| `ff8f5123d750584b1b7e3e35` | fixed | `views/admin/reviews.ejs:31` | Локализовано в исходном месте вывода. |
| `37791ad8f0afd61566c72bb9` | already_localized | `views/pages/deal-show.ejs:3` | Заголовок и H1 используют dealNumberPrefix, русский литерал остался резервным. |
| `17901d1ad206126f6698fda0` | already_localized | `views/pages/dispute-show.ejs:3` | Заголовок и H1 используют disputeNumberPrefix, русский литерал остался резервным. |
| `2044fb67c4a0b3fa7f9413d7` | already_localized | `views/pages/listing-show.ejs:90` | Статус archived отображается через ключ listingArchived. |
| `90ff78efae79f99dd96fbeb0` | fixed | `views/pages/listing-show.ejs:206` | Локализовано в исходном месте вывода. |
| `1f05576564281762ff6c7a64` | fixed | `views/pages/listing-show.ejs:206` | Локализовано в исходном месте вывода. |
| `a31ae935640fd1a94fa4fb04` | fixed | `views/pages/listing-show.ejs:224` | Локализовано в исходном месте вывода. |
| `39cd4a90d96fb673a188da6b` | fixed | `views/pages/listing-show.ejs:224` | Локализовано в исходном месте вывода. |
| `c1a64472407ce70782773846` | fixed | `views/partials/header.ejs:6` | Локализовано в исходном месте вывода. |
| `885131eb6f8966c3fcc1c887` | fixed | `public/js/admin-delivery.js:47` | Локализовано в исходном месте вывода. |
| `41b907666525465f9cd372c3` | fixed | `public/js/delivery-editor.js:39` | Локализовано в исходном месте вывода. |
| `89b17cf083973d2dc4c228d6` | fixed | `public/js/delivery-editor.js:112` | Локализовано в исходном месте вывода. |
| `c627df4b97b57570b3b541cf` | fixed | `public/js/header.js:38` | Локализовано в исходном месте вывода. |
| `4c83cd37327ef6c1608c6db5` | technical | `public/js/listing-create-photos.js:70` | Скрипт не подключён к шаблонам или другому JS. Поиск ссылок нашёл только проверку статического ресурса в production.integration.js. Действующий редактор использует public/js/listing-editor.js. |
| `88748ebf89cafbf740a40615` | technical | `public/js/listing-edit-photos.js:32` | Скрипт не подключён к шаблонам или другому JS. Поиск ссылок нашёл только проверку статического ресурса в production.integration.js. Действующий редактор использует public/js/listing-editor.js. |
| `a99d00cd5fad9aae1dc153c0` | technical | `public/js/listing-edit-photos.js:66` | Скрипт не подключён к шаблонам или другому JS. Поиск ссылок нашёл только проверку статического ресурса в production.integration.js. Действующий редактор использует public/js/listing-editor.js. |
| `7fe6ed9104219e61777cf176` | fixed | `public/js/message-counter.js:7` | Локализовано в исходном месте вывода. |
| `36811cccaacf3c0d7e42a88f` | already_localized | `public/js/notifications.js:26` | Обе ветки ошибки проходят через ui и имеют записи notificationSignIn и notificationRefreshFailed. |
| `b4999682dd80a1e13fe91a70` | already_localized | `public/js/notifications.js:26` | Обе ветки ошибки проходят через ui и имеют записи notificationSignIn и notificationRefreshFailed. |
| `c2fcdabf6d0f12e36d1a8224` | technical | `public/js/search-location.js:24` | Исключение используется для перехода в catch. Catch выводит city.dataset.loadError, исходное сообщение не выводится. |
| `c7d8b9481d714dff07b12850` | already_localized | `public/js/toasts.js:38` | Итоговый заголовок проходит через ui, значения всех четырёх типов есть в словаре. |
| `7740bece82c84c0a45697bfd` | already_localized | `public/js/toasts.js:38` | Итоговый заголовок проходит через ui, значения всех четырёх типов есть в словаре. |
| `bc78ac9e93299769c0136dad` | already_localized | `public/js/toasts.js:38` | Итоговый заголовок проходит через ui, значения всех четырёх типов есть в словаре. |
| `cf2565a992b1b2a3d1f82f1d` | already_localized | `public/js/toasts.js:38` | Итоговый заголовок проходит через ui, значения всех четырёх типов есть в словаре. |
| `527eb13b59dadab3258ffb1e` | fixed | `controllers/dispute.controller.js:16` | Локализовано в исходном месте вывода. |
| `68cba3c45b57a4e2e0a5fd63` | fixed | `controllers/dispute.controller.js:16` | Локализовано в исходном месте вывода. |
| `7742dd2662522382c45915de` | already_localized | `controllers/home.controller.js:37` | SEO-текст берётся из словаря текущего языка, исходная строка используется как резервная. |
| `9e7b9b8bf480ca3e1ecdc985` | already_localized | `controllers/home.controller.js:38` | SEO-текст берётся из словаря текущего языка, исходная строка используется как резервная. |
| `2ad86f5dee0a61e9e032d2cf` | fixed | `controllers/listing.controller.js:154` | Локализовано в исходном месте вывода. |
| `5a73b8d1a147e67c04167c39` | fixed | `controllers/listing.controller.js:235` | Локализовано в исходном месте вывода. |
| `7ebba5b636c6e270b1d91f34` | fixed | `controllers/listing.controller.js:239` | Локализовано в исходном месте вывода. |
| `288b187d70b1dcd9cf0ea1da` | already_localized | `controllers/listingLifecycle.controller.js:20` | Сообщение формируется из шаблона с параметрами. Русский оригинал является резервным. |
| `b7d98c26f7d22ed61fe3cb36` | already_localized | `controllers/listingLifecycle.controller.js:23` | Сообщение формируется из шаблона с параметрами. Русский оригинал является резервным. |
| `d6325eb10f23dba8fafd32ee` | fixed | `controllers/review.controller.js:6` | Локализовано в исходном месте вывода. |
| `30131fd36c05edb1d84a1375` | fixed | `controllers/review.controller.js:6` | Локализовано в исходном месте вывода. |
| `71e6d36b26f4c691f2433b08` | fixed | `controllers/review.controller.js:6` | Локализовано в исходном месте вывода. |
| `d29ca6687c5e7da288b74021` | fixed | `controllers/review.controller.js:18` | Локализовано в исходном месте вывода. |
| `4784552c47f8755a9c47555d` | fixed | `controllers/review.controller.js:19` | Локализовано в исходном месте вывода. |
| `e0f0fd37077537cdd080e6b3` | fixed | `controllers/review.controller.js:22` | Локализовано в исходном месте вывода. |
| `a8e8e295558e012255440efa` | fixed | `controllers/review.controller.js:23` | Локализовано в исходном месте вывода. |
| `36efd12546e6fd1ab020a739` | fixed | `controllers/review.controller.js:23` | Локализовано в исходном месте вывода. |
| `fa8398feb3ddb332409a28a1` | fixed | `controllers/savedSearch.controller.js:38` | Локализовано в исходном месте вывода. |
| `85621efed683214f5a9cafc0` | fixed | `controllers/savedSearch.controller.js:67` | Локализовано в исходном месте вывода. |
| `ffcf3f36cd268273ab8022b4` | fixed | `controllers/search.controller.js:142` | Локализовано в исходном месте вывода. |
| `0fb534082dcf7f59efefabe5` | fixed | `controllers/search.controller.js:149` | Локализовано в исходном месте вывода. |
| `cf85bde67af2c287330f7b8b` | fixed | `controllers/search.controller.js:150` | Локализовано в исходном месте вывода. |
| `85ed892b44badb3f75a60e6b` | fixed | `controllers/search.controller.js:228` | Локализовано в исходном месте вывода. |
| `81c7462ed100f2e6b14155fc` | fixed | `controllers/search.controller.js:229` | Локализовано в исходном месте вывода. |
| `2fdca878d06f33a282f6231d` | fixed | `controllers/search.controller.js:230` | Локализовано в исходном месте вывода. |
| `d350559ba9ff318652a24315` | fixed | `controllers/search.controller.js:231` | Локализовано в исходном месте вывода. |

## Проверки и продолжение

Изменённые файлы приложения: `views/admin/reviews.ejs`, `views/pages/listing-show.ejs`, `views/partials/header.ejs`, `public/js/admin-delivery.js`, `services/i18n.js`, `public/js/delivery-editor.js`, `public/js/header.js`, `public/js/message-counter.js`, `controllers/dispute.controller.js`, `controllers/listing.controller.js`, `controllers/review.controller.js`, `controllers/savedSearch.controller.js`, `controllers/search.controller.js`, `middleware/locale.js`.

Синтаксис JS, компиляция EJS и обычный аудит проверены по контрольным точкам. Клиентский словарь и динамическая метка непрочитанных сообщений проверены с реальным middleware на всех восьми языках. Целевой `node tests/account.integration.js` прошёл на отдельном экземпляре MariaDB с фактической базой `euromarket_test` и ограниченной учётной записью.

Полный npm test, отдельный HTTP-прогон восьми языков и матрица Chrome отложены до полного закрытия локализации. Продолжайте с массива remaining в файле состояния и массива current в реестре строгого аудита. Миграции не требуются. Рабочая БД, .env и production не затронуты.

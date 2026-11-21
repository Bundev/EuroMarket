# EuroMarket — пакет локализации №8

**Статус INCOMPLETE.** Из исходных 310 записей закрыты 66, осталось 244. Строгий аудит возвращает 1 при 228 спорных совпадениях. Словарь вырос с 912 до 979 ключей. Обычный аудит и шесть регрессий аудитора проходят.

| Этап | Подтверждено накопительно | Осталось исходных ID | Текущие спорные совпадения |
|---|---:|---:|---:|
| Ошибки админки, доставки и операции с объявлениями | 41 | 269 | 252 |
| Сделки, споры, предложения цены и отзывы | 66 | 244 | 228 |

Все 628 исходных ID сохранены. В отдельной очереди из 291 исходного совпадения есть 66 подтверждённых исправлений. Два из них продолжают появляться в строгом аудите как исходные форматы записей базы. Динамические уведомления о запросе на покупку и скором истечении объявления переводятся при выдаче; тесты проверяют сохранение и экранирование названия товара. Исключения для этих строк не добавлялись.

Исходный замер: 912 ключей, 310 неопределённых записей из 628, 291 спорное совпадение строгого аудита. Код строгой проверки 1. Рабочее дерево уже содержало изменения предыдущих пакетов.

## Закрытые исходные записи

| ID | Файл | Текст | Ключ |
|---|---|---|---|
| `db106cc2570093b27e395d24` | models/admin.model.js | Повторите действие с новой страницы. | `adminRetryFromNewPage` |
| `8ddfe8f156217d41c83e088c` | models/admin.model.js | Нельзя заблокировать собственную учётную запись. | `adminCannotBlockSelf` |
| `e4f78311d27df3dce3700c1a` | models/admin.model.js | Статус пользователя уже изменён. | `adminUserStatusChanged` |
| `dc75f4c6dfbdc876fa6a8b0f` | models/admin.model.js | Объявление уже ограничено или недоступно. | `listingRestrictedOrUnavailable` |
| `e138d6a1744f138296ba786a` | models/admin.model.js | У объявления нет ограничения. | `listingNotRestricted` |
| `5fa14edd1b433f486f639739` | models/admin.model.js | Жалоба не найдена. | `reportNotFound` |
| `3560229b72c200d3b53e6ba6` | models/admin.model.js | Жалоба уже рассмотрена. | `reportAlreadyReviewed` |
| `70d90bb4437399281aceff08` | models/admin.model.js | Отзыв изменился. Обновите страницу и проверьте актуальный текст. | `reviewVersionChanged` |
| `15e6d2815de5bb01a11094f1` | models/admin.model.js | Решение по отзыву уже принято. | `reviewDecisionAlreadyMade` |
| `c21faa3c8652ef206f8500aa` | models/admin.model.js | Открытых жалоб нет. | `noOpenReports` |
| `9894f469b42866afb0e54bfe` | models/admin.model.js | Версия объявления изменилась. Откройте его повторно и проверьте содержимое. | `listingVersionChanged` |
| `ffd1fd583145ab2c9fd1964f` | models/admin.model.js | Объявление или аккаунт продавца ограничены. | `sellerOrListingRestricted` |
| `45ec89dc7aec374f2a70036c` | models/admin.model.js | Откройте актуальную версию объявления и повторите проверку. | `reopenListingForReview` |
| `e140014a1860d3a7890cfa8f` | models/adminCategory.model.js | Категория не найдена. | `adminCategoryNotFound` |
| `79502d527f432385ce000c8c` | models/adminCategory.model.js | Категория изменилась. Откройте актуальную версию. | `adminCategoryChanged` |
| `13bcdcc0b3bafa06429e3162` | models/adminCategory.model.js | Родительская категория не найдена. | `parentCategoryNotFound` |
| `925e57971bb3141ca9ed900d` | models/adminCategory.model.js | Сначала включите родительскую категорию. | `activateParentCategory` |
| `78c6160646662821da28f725` | models/adminCategory.model.js | Сначала отключите активные подкатегории. | `disableActiveSubcategories` |
| `8d0c5d6cc1027b75498bb9b2` | models/adminCategory.model.js | Нельзя вложить категорию в её собственное поддерево. | `categoryCannotContainItself` |
| `eef15cb2b236bc03d95cd9e1` | models/adminCategory.model.js | Системный раздел должен оставаться корневым. | `systemCategoryMustStayRoot` |
| `5e3db1bf61ad580e7933292e` | models/adminCategory.model.js | Перемещение изменит наследуемые характеристики или правила услуг. Создайте категорию в нужном разделе. | `categoryMoveChangesRules` |
| `35bdacc313c09dba29c9d187` | models/adminCategory.model.js | Код занят или такой раздел уже есть у выбранного родителя. | `categoryCodeConflict` |
| `72d9cb8ced424d6b4c8c2162` | models/adminCategory.model.js | Код категории уже используется. | `categoryCodeAlreadyUsed` |
| `187de2f2fc3f013ee18bb5e8` | models/listingDelivery.model.js | Проверьте условия доставки. | `deliveryConditionsInvalid` |
| `9b3fb4a9775c8c7a270abb49` | models/listingDelivery.model.js | Выберите допустимые способы доставки. | `deliveryMethodsInvalid` |
| `f0ac00533cc94e2a67d7445d` | models/listingDelivery.model.js | Проверьте способ, сроки и условия доставки. | `deliveryDetailsInvalid` |
| `0611ca36edf2ff2cb3ed90c0` | models/listingDelivery.model.js | Для доставки по стране или за границу выберите перевозчика. Для самовывоза он не нужен. | `carrierRequiredForShipping` |
| `930cda0111fdece254705074` | models/listingDelivery.model.js | Укажите неотрицательную стоимость доставки с точностью до двух знаков. | `deliveryCostInvalid` |
| `fd71278de46851add30012f7` | models/listingDelivery.model.js | Условия доставки доступны только для товаров. | `deliveryOnlyForGoods` |
| `46f4ec2a44363fb5c87581a4` | models/listingDelivery.model.js | Выберите службы с поддержкой выбранного способа доставки из страны объявления. | `carrierNotSupported` |
| `cf20f9c2bd17dbcc05b0c08c` | models/listingLifecycle.model.js | Объявление участвует в сделке | `listingInDeal` |
| `49d28bb12c8e5c8647493303` | models/listingLifecycle.model.js | Объявление не опубликовано | `listingNotPublished` |
| `ece5afd4ef69c6608f2123ac` | models/listingLifecycle.model.js | Поднятие доступно раз в 7 дней | `bumpEverySevenDays` |
| `7eeeec1b99332c8085178294` | models/listingLifecycle.model.js | Объявление уже в архиве | `listingAlreadyArchived` |
| `ec87019ebc2c1e269e5a448d` | models/listingLifecycle.model.js | Объявление перенесено в архив | `listingArchivedNotification` |
| `66919e77856bc16f32b68deb` | models/listingLifecycle.model.js | Объявление не в архиве | `listingNotArchived` |
| `0177dfeb608094616668606c` | models/listingLifecycle.model.js | Сначала продлите срок объявления | `extendListingFirst` |
| `be775b26f558c19cbd0f9b9d` | models/listingLifecycle.model.js | Объявление нельзя продлить в текущем состоянии | `cannotRenewListingStatus` |
| `6a33a8d57695e7ce91ab4632` | models/listingLifecycle.model.js | Срок уже достиг 60 дней | `listingReachedSixtyDays` |
| `1b48a3d7e6b6a20a13e40d6f` | models/listingLifecycle.model.js | Срок публикации объявления истёк | `listingExpiredNotification` |
| `0a06386792ce35d6941173f5` | models/listingLifecycle.model.js | Срок публикации скоро истечёт: | `listingExpiringSoon` |

## Сделки, споры, предложения цены и отзывы

| ID | Исходное место | Текст | Ключ |
|---|---|---|---|
| `e2e32727ca89b4a192275e73` | models/deal.model.js | Новый запрос на покупку «${listing.title}» · ${price} ${listing.currency} | `purchaseRequestNotification` |
| `4b3488d0b5ebc1f764690c4a` | models/deal.model.js | Продавец отменил сделку | `sellerCanceledDeal` |
| `07d83ee78eb94fde90c384bb` | models/deal.model.js | Покупатель отменил сделку | `buyerCanceledDeal` |
| `7fcee085c8f49501558bfff3` | models/deal.model.js | Сделка отменена. | `dealCanceledToast` |
| `c01595f6dc4dd20e2e75834b` | models/deal.model.js | Продавец отклонил запрос на покупку | `sellerDeclinedPurchase` |
| `2633fb34b8aebe17b285c443` | models/deal.model.js | Запрос отклонён. | `purchaseDeclinedToast` |
| `dad5fe4e45ed502d68e5384f` | models/deal.model.js | Продавец принял ваш запрос на покупку | `sellerAcceptedPurchase` |
| `ccb49ff3b0f7d72da52f959d` | models/deal.model.js | Продавец принял другой запрос на покупку | `sellerAcceptedDifferentPurchase` |
| `f43643f820c27c8f21c01053` | models/deal.model.js | Запрос принят. Подтвердите сделку после передачи товара. | `purchaseAcceptedToast` |
| `37b7d2fdcc7d1f391821cd34` | models/deal.model.js | Ваше подтверждение принято. Ожидаем вторую сторону. | `waitingForOtherConfirmation` |
| `a7af37ca1778e1b68212339b` | models/deal.model.js | Сделка завершена. | `dealFinishedToast` |
| `7a6d47c4e590ba830bf2c180` | models/dispute.model.js | Открыт спор по сделке | `disputeOpenedNotice` |
| `f25914047673037e74ca8cb4` | models/dispute.model.js | Администратор запросил дополнительную информацию по спору | `disputeInfoRequestedNotice` |
| `1992404effdb4bbf9686e0f1` | models/dispute.model.js | Администратор вынес решение по спору | `disputeDecidedNotice` |
| `3a62d1fd8aecc54a3dc14596` | models/dispute.model.js | Администратор отклонил спор | `disputeDismissedNotice` |
| `a41b017ecd9ec244d79cc9a7` | models/negotiation.model.js | Новое предложение цены | `newOfferNotice` |
| `9f4310d9ba4ffdf9bb08d275` | models/negotiation.model.js | Получена встречная цена | `counterofferNotice` |
| `ffd8f59d43254f057d2a2180` | models/negotiation.model.js | Предложение цены принято | `offerAcceptedNotice` |
| `e0654c11ae1e065514454fba` | models/negotiation.model.js | Предложение цены отклонено | `offerDeclinedNotice` |
| `cf5bcaecc8ce152adfcfdc52` | models/review.model.js | Отзыв доступен только после завершения сделки обеими сторонами. | `reviewRequiresCompletedDeal` |
| `d73ed379b4d80fa0f8da51f7` | models/review.model.js | Срок редактирования отзыва истёк. | `reviewEditingExpired` |
| `541c06376de8d38bdaa507ea` | models/review.model.js | Срок редактирования отзыва истёк. | `reviewEditingExpired` |
| `55cb884c02b7241375c725c0` | models/review.model.js | По этой сделке уже есть отзыв. | `dealAlreadyReviewed` |
| `521b2b98f97dd9f9fbd04941` | models/review.model.js | Нельзя пожаловаться на собственный отзыв. | `cannotReportOwnReview` |
| `0309a49080aa582558419764` | models/review.model.js | Вы уже отправили жалобу на этот отзыв. | `reviewAlreadyReported` |

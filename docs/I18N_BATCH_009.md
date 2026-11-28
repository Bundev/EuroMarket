# EuroMarket — пакет №9

На изолированной `euromarket_test` прошли 10 интеграционных наборов. После последних изменений EJS повторно прошёл связанный набор кабинета. Обычный аудит и шесть изолированных регрессий прошли. Chrome на 390 px проверил переход кнопки подписки в активное состояние на восьми языках с контролируемым ответом API. Матрица из 840 замеров в этом пакете не выполнялась. [Артефакт](i18n-batch-009-chrome.json)

**INCOMPLETE.** Исходно 979 ключей, открыты 244 исторических ID, 228 спорных совпадений. Текущий замер: 1004 ключей, 27 закрытых ID, 217 открытых ID, 198 спорных совпадений. Строгий аудит возвращает код 1.

| ID | Исходный файл | Текст | Ключ |
|---|---|---|---|
| `2259890dc15f8e4b93299f27` | views/pages/messages.ejs | Сообщений пока нет | `messagesEmptyTitle` |
| `8e709d751a54f335d39224d8` | views/pages/offer.ejs | Предложение | `offerEvent` |
| `cc15e3573d8c2885509e16c3` | views/pages/offer.ejs | Встречная цена | `counterOfferEvent` |
| `80a7706ff8d326228ee2ec3a` | views/pages/offer.ejs | Принято | `offerAcceptedEvent` |
| `12f61d498bb4ce4c3a81bb60` | views/pages/offer.ejs | Запрошена покупка | `offerPurchaseRequested` |
| `3e7137d2004163fbefb9c2df` | views/partials/attribute-fields.ejs | от | `rangeFrom` |
| `4cc099e739f9a582ce81ba36` | views/partials/attribute-fields.ejs | до | `rangeTo` |
| `7f8ec4f510d60f251cba84e2` | views/partials/follow-button.ejs | Подписаться | `followAction` |
| `e7536d376958dc0c47c9d808` | views/partials/follow-button.ejs | Вы подписаны | `followingState` |
| `c634fe00d775303b97e98999` | views/partials/follow-button.ejs | Отписаться | `unfollowAction` |
| `33ba9d9b633ae0ab73c105de` | views/partials/offer-status.ejs | В переговорах | `offerInNegotiation` |
| `98bfed5b42f6b81baeb975bb` | views/partials/offer-status.ejs | Цена согласована | `offerPriceAgreed` |
| `68665aae6534c593a41f9ff1` | views/partials/offer-status.ejs | Сделка оформлена | `offerDealCreated` |
| `27badac175760d670ea56323` | services/listingAttributes.js | Некорректное значение поля « | `invalidAttributeValue` |
| `daa399b516e8d07f63f3f592` | services/listingAttributes.js | Некорректное значение поля « | `invalidAttributeValue` |
| `5f05d9437db5df61456478b4` | services/listingAttributes.js | Заполните поле « | `requiredAttributeValue` |
| `d03207831f38b2622ecc5749` | services/listingAttributes.js | Некоторые характеристики больше недоступны для этой категории. Проверьте фильтры. | `attributesNoLongerAvailable` |
| `8ef520cb5d626b40c1128236` | services/listingAttributes.js | Проверьте диапазон поля « | `invalidAttributeRange` |
| `6b4b9625c08e5c2c43b285a8` | services/listingAttributes.js | Слишком много значений поля « | `tooManyAttributeValues` |
| `9a7e975bea28515984e340a3` | services/listingAttributes.js | от | `rangeFrom` |
| `29b680ac204fb3a2916a733c` | services/listingAttributes.js | до | `rangeTo` |
| `41fbba9332d1cea0556564a2` | services/searchFilters.js | Некорректные фильтры | `invalidSearchFilters` |
| `76f0f710cad30d1b33bda03c` | services/searchFilters.js | Введите до 100 символов и не больше восьми слов. | `searchQueryLimits` |
| `2021c2a21878864ce590596c` | services/searchFilters.js | Выберите категорию из списка. | `searchChooseCategory` |
| `a81ed93fc7984446dcc7fdb3` | services/searchFilters.js | Укажите неотрицательную цену (до 10 цифр и 2 знаков после запятой). | `searchPriceFormat` |
| `9d68d2813bf9b77def80b6fc` | services/searchFilters.js | Минимальная цена не может быть выше максимальной. | `searchPriceRangeOrder` |
| `e10ec55c927e0fb661ca6e82` | services/searchFilters.js | Выберите валюту из списка. | `searchChooseCurrency` |

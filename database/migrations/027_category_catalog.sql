ALTER TABLE categories
    ADD COLUMN IF NOT EXISTS description VARCHAR(1000) NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS sort_order INT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS system_key VARCHAR(100) NULL,
    ADD COLUMN IF NOT EXISTS version INT UNSIGNED NOT NULL DEFAULT 0,
    ADD UNIQUE INDEX IF NOT EXISTS uq_category_system_key (system_key),
    ADD INDEX IF NOT EXISTS idx_category_navigation (parent_id,is_active,sort_order,id);

CREATE TABLE IF NOT EXISTS category_aliases (
    slug VARCHAR(100) NOT NULL PRIMARY KEY,
    category_id INT UNSIGNED NOT NULL,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO categories(slug,name,icon)
SELECT seed.slug,seed.name,seed.icon FROM (
    SELECT 'vehicles' AS slug,'Транспорт' AS name,'🚗' AS icon
    UNION ALL
    SELECT 'real-estate','Недвижимость','🏠'
    UNION ALL
    SELECT 'jobs','Работа','💼'
    UNION ALL
    SELECT 'electronics','Электроника','📱'
    UNION ALL
    SELECT 'home-garden','Дом и сад','🛋️'
    UNION ALL
    SELECT 'fashion','Одежда и мода','👕'
    UNION ALL
    SELECT 'services','Услуги','🔧'
    UNION ALL
    SELECT 'kids','Детские товары','🧸'
    UNION ALL
    SELECT 'sports-hobbies','Спорт и хобби','⚽'
    UNION ALL
    SELECT 'animals','Животные','🐾'
    UNION ALL
    SELECT 'business-equipment','Бизнес и оборудование','🏭'
    UNION ALL
    SELECT 'other-goods','Другие товары','📦'
) seed LEFT JOIN category_aliases a ON a.slug=seed.slug
WHERE a.slug IS NULL
ON DUPLICATE KEY UPDATE slug=categories.slug;

-- The two legacy default labels overlap with their more specific catalogue entries.
UPDATE categories SET name='Транспорт' WHERE slug='vehicles' AND BINARY name='Автомобили' AND version=0;
UPDATE categories SET name='Одежда и мода' WHERE slug='fashion' AND BINARY name='Одежда' AND version=0;
UPDATE categories SET system_key=slug
WHERE system_key IS NULL AND slug IN ('vehicles','electronics','real-estate','services');

INSERT INTO categories(parent_id,slug,name)
SELECT root.id,seed.slug,seed.name FROM (
    SELECT 'vehicles' AS root_slug,'cars' AS slug,'Автомобили' AS name
    UNION ALL
    SELECT 'vehicles','auto-parts','Автозапчасти'
    UNION ALL
    SELECT 'vehicles','motorcycles','Мотоциклы и скутеры'
    UNION ALL
    SELECT 'real-estate','residential','Жилая недвижимость'
    UNION ALL
    SELECT 'real-estate','commercial-property','Коммерческая недвижимость'
    UNION ALL
    SELECT 'real-estate','land','Земельные участки'
    UNION ALL
    SELECT 'jobs','job-vacancies','Вакансии'
    UNION ALL
    SELECT 'jobs','job-seekers','Резюме'
    UNION ALL
    SELECT 'electronics','phones','Телефоны'
    UNION ALL
    SELECT 'electronics','computers','Компьютеры'
    UNION ALL
    SELECT 'electronics','tv-audio','ТВ и аудио'
    UNION ALL
    SELECT 'home-garden','furniture','Мебель'
    UNION ALL
    SELECT 'home-garden','garden','Сад и дача'
    UNION ALL
    SELECT 'home-garden','appliances','Бытовая техника'
    UNION ALL
    SELECT 'fashion','clothing','Одежда'
    UNION ALL
    SELECT 'fashion','footwear','Обувь'
    UNION ALL
    SELECT 'fashion','fashion-accessories','Аксессуары'
    UNION ALL
    SELECT 'services','repair-services','Ремонт'
    UNION ALL
    SELECT 'services','education-services','Обучение'
    UNION ALL
    SELECT 'services','household-services','Бытовые услуги'
    UNION ALL
    SELECT 'kids','baby-transport','Коляски и автокресла'
    UNION ALL
    SELECT 'kids','kids-clothing','Детская одежда и обувь'
    UNION ALL
    SELECT 'kids','toys','Игрушки'
    UNION ALL
    SELECT 'sports-hobbies','sporting-goods','Спортивные товары'
    UNION ALL
    SELECT 'sports-hobbies','hobbies','Хобби'
    UNION ALL
    SELECT 'animals','pet-supplies','Товары для животных'
    UNION ALL
    SELECT 'animals','aquarium-supplies','Аквариумы и оборудование'
    UNION ALL
    SELECT 'business-equipment','commercial-equipment','Торговое оборудование'
    UNION ALL
    SELECT 'business-equipment','workshop-equipment','Оборудование для мастерских'
    UNION ALL
    SELECT 'other-goods','media-books','Книги и медиа'
    UNION ALL
    SELECT 'other-goods','stationery','Канцелярия'
    UNION ALL
    SELECT 'other-goods','miscellaneous','Разное'
) seed
LEFT JOIN category_aliases root_alias ON root_alias.slug=seed.root_slug
JOIN categories root ON root.slug=seed.root_slug OR root_alias.category_id=root.id
LEFT JOIN category_aliases a ON a.slug=seed.slug
WHERE a.slug IS NULL AND NOT EXISTS (
    SELECT 1 FROM categories sibling WHERE sibling.parent_id=root.id AND sibling.name=seed.name
)
ON DUPLICATE KEY UPDATE slug=categories.slug;

INSERT INTO categories(parent_id,slug,name)
SELECT MIN(branch.id),seed.slug,seed.name FROM (
    SELECT 'vehicles' AS root_slug,'cars' AS branch_slug,'Автомобили' AS branch_name,'passenger-cars' AS slug,'Легковые автомобили' AS name
    UNION ALL
    SELECT 'vehicles','cars','Автомобили','commercial-vehicles','Коммерческие автомобили'
    UNION ALL
    SELECT 'vehicles','auto-parts','Автозапчасти','tyres-wheels','Шины и диски'
    UNION ALL
    SELECT 'vehicles','auto-parts','Автозапчасти','car-accessories','Автоаксессуары'
    UNION ALL
    SELECT 'real-estate','residential','Жилая недвижимость','apartments','Квартиры'
    UNION ALL
    SELECT 'real-estate','residential','Жилая недвижимость','houses','Дома'
    UNION ALL
    SELECT 'real-estate','residential','Жилая недвижимость','rooms','Комнаты'
    UNION ALL
    SELECT 'real-estate','commercial-property','Коммерческая недвижимость','offices','Офисы'
    UNION ALL
    SELECT 'real-estate','commercial-property','Коммерческая недвижимость','garages','Гаражи'
    UNION ALL
    SELECT 'jobs','job-vacancies','Вакансии','jobs-it','ИТ и связь'
    UNION ALL
    SELECT 'jobs','job-vacancies','Вакансии','jobs-logistics','Логистика'
    UNION ALL
    SELECT 'jobs','job-vacancies','Вакансии','jobs-sales','Продажи'
    UNION ALL
    SELECT 'electronics','phones','Телефоны','smartphones','Смартфоны'
    UNION ALL
    SELECT 'electronics','phones','Телефоны','phone-accessories','Аксессуары для телефонов'
    UNION ALL
    SELECT 'electronics','computers','Компьютеры','laptops','Ноутбуки'
    UNION ALL
    SELECT 'electronics','computers','Компьютеры','desktops','Настольные компьютеры'
    UNION ALL
    SELECT 'electronics','computers','Компьютеры','pc-components','Комплектующие'
    UNION ALL
    SELECT 'electronics','tv-audio','ТВ и аудио','televisions','Телевизоры'
    UNION ALL
    SELECT 'electronics','tv-audio','ТВ и аудио','headphones','Наушники'
    UNION ALL
    SELECT 'home-garden','furniture','Мебель','sofas','Диваны'
    UNION ALL
    SELECT 'home-garden','furniture','Мебель','tables','Столы'
    UNION ALL
    SELECT 'home-garden','furniture','Мебель','wardrobes','Шкафы'
    UNION ALL
    SELECT 'home-garden','garden','Сад и дача','garden-tools','Садовый инструмент'
    UNION ALL
    SELECT 'home-garden','garden','Сад и дача','garden-furniture','Садовая мебель'
    UNION ALL
    SELECT 'fashion','clothing','Одежда','women-clothing','Женская одежда'
    UNION ALL
    SELECT 'fashion','clothing','Одежда','men-clothing','Мужская одежда'
    UNION ALL
    SELECT 'fashion','footwear','Обувь','sneakers','Кроссовки'
    UNION ALL
    SELECT 'fashion','footwear','Обувь','boots','Ботинки'
    UNION ALL
    SELECT 'services','repair-services','Ремонт','plumbing','Сантехнические работы'
    UNION ALL
    SELECT 'services','repair-services','Ремонт','finishing','Отделочные работы'
    UNION ALL
    SELECT 'services','repair-services','Ремонт','appliance-repair','Ремонт техники'
    UNION ALL
    SELECT 'services','education-services','Обучение','tutoring','Репетиторство'
    UNION ALL
    SELECT 'services','education-services','Обучение','language-lessons','Языковые занятия'
    UNION ALL
    SELECT 'services','household-services','Бытовые услуги','cleaning','Уборка'
    UNION ALL
    SELECT 'services','household-services','Бытовые услуги','moving-services','Переезды'
    UNION ALL
    SELECT 'kids','baby-transport','Коляски и автокресла','strollers','Коляски'
    UNION ALL
    SELECT 'kids','baby-transport','Коляски и автокресла','child-car-seats','Автокресла'
    UNION ALL
    SELECT 'kids','toys','Игрушки','educational-toys','Развивающие игрушки'
    UNION ALL
    SELECT 'kids','toys','Игрушки','building-toys','Конструкторы'
    UNION ALL
    SELECT 'sports-hobbies','sporting-goods','Спортивные товары','fitness-equipment','Фитнес и тренажёры'
    UNION ALL
    SELECT 'sports-hobbies','sporting-goods','Спортивные товары','bicycles','Велосипеды'
    UNION ALL
    SELECT 'sports-hobbies','hobbies','Хобби','musical-instruments','Музыкальные инструменты'
    UNION ALL
    SELECT 'sports-hobbies','hobbies','Хобби','crafts','Рукоделие'
    UNION ALL
    SELECT 'animals','pet-supplies','Товары для животных','pet-care','Уход и гигиена'
    UNION ALL
    SELECT 'animals','pet-supplies','Товары для животных','pet-accessories','Аксессуары для животных'
    UNION ALL
    SELECT 'business-equipment','commercial-equipment','Торговое оборудование','display-cases','Витрины'
    UNION ALL
    SELECT 'business-equipment','commercial-equipment','Торговое оборудование','shop-racks','Торговые стеллажи'
    UNION ALL
    SELECT 'business-equipment','workshop-equipment','Оборудование для мастерских','machine-tools','Станки'
    UNION ALL
    SELECT 'business-equipment','workshop-equipment','Оборудование для мастерских','professional-tools','Профессиональные инструменты'
    UNION ALL
    SELECT 'other-goods','media-books','Книги и медиа','books','Книги'
    UNION ALL
    SELECT 'other-goods','media-books','Книги и медиа','music-records','Пластинки и диски'
) seed
LEFT JOIN category_aliases root_alias ON root_alias.slug=seed.root_slug
JOIN categories root ON root.slug=seed.root_slug OR root_alias.category_id=root.id
LEFT JOIN category_aliases branch_alias ON branch_alias.slug=seed.branch_slug
JOIN categories branch ON branch.parent_id=root.id AND
    (branch.slug=seed.branch_slug OR branch_alias.category_id=branch.id OR branch.name=seed.branch_name)
LEFT JOIN category_aliases a ON a.slug=seed.slug
WHERE a.slug IS NULL AND NOT EXISTS (
    SELECT 1 FROM categories sibling WHERE sibling.parent_id=branch.id AND sibling.name=seed.name
)
GROUP BY seed.slug,seed.name
ON DUPLICATE KEY UPDATE slug=categories.slug;

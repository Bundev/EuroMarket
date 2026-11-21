ALTER TABLE users ADD COLUMN IF NOT EXISTS preferred_locale CHAR(2) NULL;

CREATE TABLE IF NOT EXISTS category_translations (
    category_id INT UNSIGNED NOT NULL,
    locale CHAR(2) NOT NULL,
    name VARCHAR(150) NOT NULL,
    description VARCHAR(1000) NOT NULL DEFAULT '',
    seo_title VARCHAR(160) NOT NULL DEFAULT '',
    seo_description VARCHAR(255) NOT NULL DEFAULT '',
    PRIMARY KEY(category_id,locale),
    FOREIGN KEY(category_id) REFERENCES categories(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_translations (
    listing_id INT UNSIGNED NOT NULL,
    locale CHAR(2) NOT NULL,
    source_locale CHAR(2) NULL,
    title VARCHAR(200) NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    status ENUM('pending','ready','failed','outdated') NOT NULL,
    source_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    provider VARCHAR(32) NOT NULL DEFAULT 'manual',
    translated_at DATETIME(3) NULL,
    PRIMARY KEY(listing_id,locale),
    INDEX idx_listing_translation_queue(status,listing_id,locale),
    FOREIGN KEY(listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO category_translations(category_id,locale,name)
SELECT c.id,seed.locale,seed.name FROM (
    SELECT 'vehicles' AS slug,'en' AS locale,'Vehicles' AS name
    UNION ALL SELECT 'vehicles','uk','Транспорт'
    UNION ALL SELECT 'vehicles','de','Fahrzeuge'
    UNION ALL SELECT 'vehicles','pl','Pojazdy'
    UNION ALL SELECT 'vehicles','fr','Véhicules'
    UNION ALL SELECT 'vehicles','es','Vehículos'
    UNION ALL SELECT 'vehicles','it','Veicoli'
    UNION ALL SELECT 'real-estate','en','Real estate'
    UNION ALL SELECT 'real-estate','uk','Нерухомість'
    UNION ALL SELECT 'real-estate','de','Immobilien'
    UNION ALL SELECT 'real-estate','pl','Nieruchomości'
    UNION ALL SELECT 'real-estate','fr','Immobilier'
    UNION ALL SELECT 'real-estate','es','Inmuebles'
    UNION ALL SELECT 'real-estate','it','Immobili'
    UNION ALL SELECT 'electronics','en','Electronics'
    UNION ALL SELECT 'electronics','uk','Електроніка'
    UNION ALL SELECT 'electronics','de','Elektronik'
    UNION ALL SELECT 'electronics','pl','Elektronika'
    UNION ALL SELECT 'electronics','fr','Électronique'
    UNION ALL SELECT 'electronics','es','Electrónica'
    UNION ALL SELECT 'electronics','it','Elettronica'
    UNION ALL SELECT 'home-garden','en','Home and garden'
    UNION ALL SELECT 'home-garden','uk','Дім і сад'
    UNION ALL SELECT 'home-garden','de','Haus und Garten'
    UNION ALL SELECT 'home-garden','pl','Dom i ogród'
    UNION ALL SELECT 'home-garden','fr','Maison et jardin'
    UNION ALL SELECT 'home-garden','es','Hogar y jardín'
    UNION ALL SELECT 'home-garden','it','Casa e giardino'
    UNION ALL SELECT 'fashion','en','Fashion'
    UNION ALL SELECT 'fashion','uk','Одяг і мода'
    UNION ALL SELECT 'fashion','de','Mode'
    UNION ALL SELECT 'fashion','pl','Moda'
    UNION ALL SELECT 'fashion','fr','Mode'
    UNION ALL SELECT 'fashion','es','Moda'
    UNION ALL SELECT 'fashion','it','Moda'
    UNION ALL SELECT 'jobs','en','Jobs'
    UNION ALL SELECT 'jobs','uk','Робота'
    UNION ALL SELECT 'jobs','de','Jobs'
    UNION ALL SELECT 'jobs','pl','Praca'
    UNION ALL SELECT 'jobs','fr','Emploi'
    UNION ALL SELECT 'jobs','es','Empleo'
    UNION ALL SELECT 'jobs','it','Lavoro'
    UNION ALL SELECT 'services','en','Services'
    UNION ALL SELECT 'services','uk','Послуги'
    UNION ALL SELECT 'services','de','Dienstleistungen'
    UNION ALL SELECT 'services','pl','Usługi'
    UNION ALL SELECT 'services','fr','Services'
    UNION ALL SELECT 'services','es','Servicios'
    UNION ALL SELECT 'services','it','Servizi'
    UNION ALL SELECT 'kids','en','Children’s goods'
    UNION ALL SELECT 'kids','uk','Дитячі товари'
    UNION ALL SELECT 'kids','de','Kinderbedarf'
    UNION ALL SELECT 'kids','pl','Artykuły dla dzieci'
    UNION ALL SELECT 'kids','fr','Articles pour enfants'
    UNION ALL SELECT 'kids','es','Artículos infantiles'
    UNION ALL SELECT 'kids','it','Articoli per bambini'
    UNION ALL SELECT 'sports-hobbies','en','Sports and hobbies'
    UNION ALL SELECT 'sports-hobbies','uk','Спорт і хобі'
    UNION ALL SELECT 'sports-hobbies','de','Sport und Hobby'
    UNION ALL SELECT 'sports-hobbies','pl','Sport i hobby'
    UNION ALL SELECT 'sports-hobbies','fr','Sports et loisirs'
    UNION ALL SELECT 'sports-hobbies','es','Deportes y aficiones'
    UNION ALL SELECT 'sports-hobbies','it','Sport e hobby'
    UNION ALL SELECT 'animals','en','Animals'
    UNION ALL SELECT 'animals','uk','Тварини'
    UNION ALL SELECT 'animals','de','Tiere'
    UNION ALL SELECT 'animals','pl','Zwierzęta'
    UNION ALL SELECT 'animals','fr','Animaux'
    UNION ALL SELECT 'animals','es','Animales'
    UNION ALL SELECT 'animals','it','Animali'
    UNION ALL SELECT 'business-equipment','en','Business and equipment'
    UNION ALL SELECT 'business-equipment','uk','Бізнес і обладнання'
    UNION ALL SELECT 'business-equipment','de','Gewerbe und Ausrüstung'
    UNION ALL SELECT 'business-equipment','pl','Biznes i sprzęt'
    UNION ALL SELECT 'business-equipment','fr','Matériel professionnel'
    UNION ALL SELECT 'business-equipment','es','Negocios y equipamiento'
    UNION ALL SELECT 'business-equipment','it','Attrezzature professionali'
    UNION ALL SELECT 'other-goods','en','Other goods'
    UNION ALL SELECT 'other-goods','uk','Інші товари'
    UNION ALL SELECT 'other-goods','de','Sonstige Waren'
    UNION ALL SELECT 'other-goods','pl','Pozostałe towary'
    UNION ALL SELECT 'other-goods','fr','Autres articles'
    UNION ALL SELECT 'other-goods','es','Otros artículos'
    UNION ALL SELECT 'other-goods','it','Altri articoli'
    UNION ALL SELECT 'cars','en','Cars'
    UNION ALL SELECT 'cars','uk','Автомобілі'
    UNION ALL SELECT 'cars','de','Autos'
    UNION ALL SELECT 'cars','pl','Samochody'
    UNION ALL SELECT 'cars','fr','Voitures'
    UNION ALL SELECT 'cars','es','Coches'
    UNION ALL SELECT 'cars','it','Automobili'
    UNION ALL SELECT 'passenger-cars','en','Passenger cars'
    UNION ALL SELECT 'passenger-cars','uk','Легкові автомобілі'
    UNION ALL SELECT 'passenger-cars','de','Personenkraftwagen'
    UNION ALL SELECT 'passenger-cars','pl','Samochody osobowe'
    UNION ALL SELECT 'passenger-cars','fr','Voitures particulières'
    UNION ALL SELECT 'passenger-cars','es','Turismos'
    UNION ALL SELECT 'passenger-cars','it','Autovetture'
    UNION ALL SELECT 'phones','en','Phones'
    UNION ALL SELECT 'phones','uk','Телефони'
    UNION ALL SELECT 'phones','de','Telefone'
    UNION ALL SELECT 'phones','pl','Telefony'
    UNION ALL SELECT 'phones','fr','Téléphones'
    UNION ALL SELECT 'phones','es','Teléfonos'
    UNION ALL SELECT 'phones','it','Telefoni'
    UNION ALL SELECT 'smartphones','en','Smartphones'
    UNION ALL SELECT 'smartphones','uk','Смартфони'
    UNION ALL SELECT 'smartphones','de','Smartphones'
    UNION ALL SELECT 'smartphones','pl','Smartfony'
    UNION ALL SELECT 'smartphones','fr','Smartphones'
    UNION ALL SELECT 'smartphones','es','Teléfonos inteligentes'
    UNION ALL SELECT 'smartphones','it','Smartphone'
    UNION ALL SELECT 'apartments','en','Apartments'
    UNION ALL SELECT 'apartments','uk','Квартири'
    UNION ALL SELECT 'apartments','de','Wohnungen'
    UNION ALL SELECT 'apartments','pl','Mieszkania'
    UNION ALL SELECT 'apartments','fr','Appartements'
    UNION ALL SELECT 'apartments','es','Pisos'
    UNION ALL SELECT 'apartments','it','Appartamenti'
    UNION ALL SELECT 'bicycles','en','Bicycles'
    UNION ALL SELECT 'bicycles','uk','Велосипеди'
    UNION ALL SELECT 'bicycles','de','Fahrräder'
    UNION ALL SELECT 'bicycles','pl','Rowery'
    UNION ALL SELECT 'bicycles','fr','Vélos'
    UNION ALL SELECT 'bicycles','es','Bicicletas'
    UNION ALL SELECT 'bicycles','it','Biciclette'
    UNION ALL SELECT 'laptops','en','Laptops'
    UNION ALL SELECT 'laptops','uk','Ноутбуки'
    UNION ALL SELECT 'laptops','de','Laptops'
    UNION ALL SELECT 'laptops','pl','Laptopy'
    UNION ALL SELECT 'laptops','fr','Ordinateurs portables'
    UNION ALL SELECT 'laptops','es','Portátiles'
    UNION ALL SELECT 'laptops','it','Computer portatili'
) seed JOIN categories c ON c.slug=seed.slug OR c.system_key=seed.slug
ON DUPLICATE KEY UPDATE name=category_translations.name;

CREATE TABLE IF NOT EXISTS attribute_translations (
    locale CHAR(2) NOT NULL,
    field_key VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    part ENUM('label','value','hint','unit') NOT NULL,
    source_value VARCHAR(150) NOT NULL DEFAULT '',
    translated_text VARCHAR(300) NOT NULL,
    PRIMARY KEY(locale,field_key,part,source_value)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS search_concept_terms (
    term VARCHAR(40) NOT NULL PRIMARY KEY,
    concept VARCHAR(100) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

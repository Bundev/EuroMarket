
INSERT INTO countries (code, name, currency, language, is_active)
VALUES
('DE', 'Германия', 'EUR', 'de',1),
('PL', 'Польша', 'PLN', 'pl',1),
('FR', 'Франция', 'EUR', 'fr',0),
('ES', 'Испания', 'EUR', 'es',0),
('IT', 'Италия', 'EUR', 'it',0),
('NL', 'Нидерланды', 'EUR', 'nl',0),
('CZ', 'Чехия', 'CZK', 'cs',0),
('AT', 'Австрия', 'EUR', 'de',0),
('BE', 'Бельгия', 'EUR', 'nl',0),
('UA', 'Украина', 'UAH', 'uk',1)
ON DUPLICATE KEY UPDATE
    name = VALUES(name),
    currency = VALUES(currency),
    language = VALUES(language);

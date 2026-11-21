
INSERT INTO countries (code, name, currency, language)
VALUES
('DE', 'Германия', 'EUR', 'de'),
('PL', 'Польша', 'PLN', 'pl'),
('FR', 'Франция', 'EUR', 'fr'),
('ES', 'Испания', 'EUR', 'es'),
('IT', 'Италия', 'EUR', 'it'),
('NL', 'Нидерланды', 'EUR', 'nl'),
('CZ', 'Чехия', 'CZK', 'cs'),
('AT', 'Австрия', 'EUR', 'de'),
('BE', 'Бельгия', 'EUR', 'nl'),
('UA', 'Украина', 'UAH', 'uk')
ON DUPLICATE KEY UPDATE
    name = VALUES(name),
    currency = VALUES(currency),
    language = VALUES(language);

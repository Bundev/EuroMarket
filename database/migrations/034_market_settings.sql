CREATE TABLE IF NOT EXISTS market_locale_settings (
    id TINYINT UNSIGNED PRIMARY KEY CHECK (id=1),
    public_languages JSON NOT NULL,
    admin_languages JSON NOT NULL,
    public_default CHAR(2) NOT NULL,
    admin_default CHAR(2) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

START TRANSACTION;
UPDATE countries
SET is_active = (code IN ('UA','PL','DE'))
WHERE EXISTS (SELECT 1 FROM (SELECT id FROM countries WHERE code IN ('UA','PL','DE') LIMIT 1) AS supported)
  AND NOT EXISTS (SELECT 1 FROM market_locale_settings WHERE id=1);
INSERT IGNORE INTO market_locale_settings (id,public_languages,admin_languages,public_default,admin_default)
VALUES (1,'["uk","pl","de"]','["uk","pl","de","ru"]','uk','ru');
COMMIT;

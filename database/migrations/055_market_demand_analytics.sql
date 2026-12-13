CREATE TABLE IF NOT EXISTS catalog_market_daily (
    day DATE NOT NULL,
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    tracked_searches INT UNSIGNED NOT NULL DEFAULT 0,
    after_search INT UNSIGNED NOT NULL DEFAULT 0,
    tracked_views INT UNSIGNED NOT NULL DEFAULT 0,
    after_view INT UNSIGNED NOT NULL DEFAULT 0,
    published INT UNSIGNED NOT NULL DEFAULT 0,
    sold INT UNSIGNED NOT NULL DEFAULT 0,
    sale_samples INT UNSIGNED NOT NULL DEFAULT 0,
    sale_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY(day,country_id,city_id,category_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_market_coverage (
    day DATE PRIMARY KEY,
    calculated_at DATETIME(3) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_market_inventory (
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    listings INT UNSIGNED NOT NULL,
    sellers INT UNSIGNED NOT NULL,
    PRIMARY KEY(country_id,city_id,category_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_market_prices (
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    price_band TINYINT UNSIGNED NOT NULL,
    listings INT UNSIGNED NOT NULL,
    PRIMARY KEY(country_id,city_id,category_id,currency,price_band)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_market_state (
    id TINYINT UNSIGNED PRIMARY KEY CHECK (id=1),
    first_day DATE NOT NULL,
    inventory_at DATETIME(3) NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO catalog_market_state (id,first_day) VALUES (1,UTC_DATE());

ALTER TABLE site_page_views
    ADD COLUMN IF NOT EXISTS catalog_category_id INT UNSIGNED NULL,
    ADD COLUMN IF NOT EXISTS catalog_country_id INT UNSIGNED NULL,
    ADD COLUMN IF NOT EXISTS catalog_city_id INT UNSIGNED NULL,
    ADD COLUMN IF NOT EXISTS catalog_search_key BINARY(32) NULL,
    ADD COLUMN IF NOT EXISTS catalog_empty BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS catalog_phrase VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
    ADD UNIQUE INDEX IF NOT EXISTS uq_catalog_visit_search (visit_id,catalog_search_key);

ALTER TABLE listings ADD INDEX IF NOT EXISTS idx_catalog_listing_created (created_at);
ALTER TABLE messages ADD INDEX IF NOT EXISTS idx_catalog_message_created (created_at),
    ADD INDEX IF NOT EXISTS idx_catalog_first_message (conversation_id,sender_id,id);
ALTER TABLE deals ADD INDEX IF NOT EXISTS idx_catalog_deal_created (created_at),
    ADD INDEX IF NOT EXISTS idx_catalog_deal_completed (completed_at);

CREATE TABLE IF NOT EXISTS catalog_analytics_state (
    id TINYINT UNSIGNED PRIMARY KEY CHECK (id=1),
    first_day DATE NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_analytics_days (
    day DATE PRIMARY KEY,
    activity_at DATETIME(3) NULL,
    supply_at DATETIME(3) NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_activity_daily (
    day DATE NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    category_views INT UNSIGNED NOT NULL,
    listing_views INT UNSIGNED NOT NULL,
    searches INT UNSIGNED NOT NULL,
    empty_searches INT UNSIGNED NOT NULL,
    favorites INT UNSIGNED NOT NULL,
    conversations INT UNSIGNED NOT NULL,
    new_listings INT UNSIGNED NOT NULL,
    deals INT UNSIGNED NOT NULL,
    completed INT UNSIGNED NOT NULL,
    PRIMARY KEY (day,country_id,city_id,category_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_terms_daily (
    day DATE NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    phrase VARCHAR(100) NOT NULL,
    searches INT UNSIGNED NOT NULL,
    empty_searches INT UNSIGNED NOT NULL,
    PRIMARY KEY (day,country_id,city_id,category_id,phrase)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS catalog_supply_daily (
    day DATE NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    listings INT UNSIGNED NOT NULL,
    PRIMARY KEY (day,country_id,city_id,category_id)
) ENGINE=InnoDB;

INSERT IGNORE INTO catalog_analytics_state (id,first_day) VALUES (1,UTC_DATE());

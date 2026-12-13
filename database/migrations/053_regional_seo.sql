CREATE TABLE IF NOT EXISTS seo_region_policy (
    id TINYINT UNSIGNED PRIMARY KEY,
    min_open SMALLINT UNSIGNED NOT NULL DEFAULT 10,
    min_keep SMALLINT UNSIGNED NOT NULL DEFAULT 8,
    refreshed_at DATETIME(3) NULL,
    CHECK (id=1 AND min_open>=2 AND min_keep>=2 AND min_keep<min_open)
) ENGINE=InnoDB;

INSERT IGNORE INTO seo_region_policy (id) VALUES (1);

CREATE TABLE IF NOT EXISTS seo_region_pages (
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    listings INT UNSIGNED NOT NULL,
    sellers INT UNSIGNED NOT NULL,
    admitted BOOLEAN NOT NULL,
    duplicate_scope BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (country_id,city_id,category_id),
    KEY idx_seo_region_admitted (admitted,country_id,city_id,category_id)
) ENGINE=InnoDB;

ALTER TABLE seo_audit_urls
    ADD COLUMN IF NOT EXISTS html_edges JSON NULL;

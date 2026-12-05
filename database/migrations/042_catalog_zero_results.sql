ALTER TABLE site_page_views
    ADD COLUMN IF NOT EXISTS catalog_replay VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS catalog_empty_hint ENUM('typo','strict','price','city','supply') NULL,
    ADD COLUMN IF NOT EXISTS catalog_query_locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD INDEX IF NOT EXISTS idx_site_pages_catalog_report (viewed_at, catalog_search_key, locale);

ALTER TABLE site_page_views
    ADD COLUMN IF NOT EXISTS catalog_search_text VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL;

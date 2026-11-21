ALTER TABLE listings
    ADD FULLTEXT INDEX IF NOT EXISTS ft_listing_search (title,description);

ALTER TABLE cities
    ADD INDEX IF NOT EXISTS idx_city_suggest_country (country_id,is_active,name),
    ADD INDEX IF NOT EXISTS idx_city_suggest_name (name,is_active,country_id);

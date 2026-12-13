-- These leading columns cover the country/category aggregate and publication feed.
ALTER TABLE listings
    ADD INDEX IF NOT EXISTS idx_catalog_country_counts (country_id,status,moderation_locked,category_id,expires_at,user_id),
    ADD INDEX IF NOT EXISTS idx_catalog_published_order (published_at,id);

ALTER TABLE listing_images
    ADD INDEX IF NOT EXISTS idx_listing_cover_order (listing_id,sort_order,id);

-- Additional IndexNow change sources and consent-only organic attribution.
ALTER TABLE seo_indexnow_known ADD COLUMN IF NOT EXISTS detail_hash BINARY(32) NULL;

CREATE TABLE IF NOT EXISTS seo_organic_actions (
    visit_id BIGINT UNSIGNED NOT NULL,
    action ENUM('favorite','registration','contact','publication','completed') NOT NULL,
    attribution ENUM('direct','assisted') NOT NULL,
    first_at DATETIME(3) NOT NULL,
    PRIMARY KEY(visit_id,action,attribution),
    KEY idx_seo_organic_period(first_at),
    CONSTRAINT fk_seo_organic_actions_visit FOREIGN KEY(visit_id) REFERENCES site_visits(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TRIGGER IF NOT EXISTS seo_indexnow_image_insert AFTER INSERT ON listing_images FOR EACH ROW
    INSERT IGNORE INTO seo_indexnow_changes(listing_id,locale)
    SELECT l.id,'*' FROM seo_engine_settings s JOIN listings l ON l.id=NEW.listing_id
    WHERE s.provider='indexnow' AND s.enabled=1 AND l.status='active' AND l.moderation_locked=0;

CREATE TRIGGER IF NOT EXISTS seo_indexnow_image_update AFTER UPDATE ON listing_images FOR EACH ROW
    INSERT IGNORE INTO seo_indexnow_changes(listing_id,locale)
    SELECT l.id,'*' FROM seo_engine_settings s JOIN listings l ON l.id=NEW.listing_id
    WHERE s.provider='indexnow' AND s.enabled=1 AND l.status='active' AND l.moderation_locked=0
        AND NOT ((BINARY NEW.image_path <=> BINARY OLD.image_path) AND (NEW.sort_order <=> OLD.sort_order));

CREATE TRIGGER IF NOT EXISTS seo_indexnow_image_delete AFTER DELETE ON listing_images FOR EACH ROW
    INSERT IGNORE INTO seo_indexnow_changes(listing_id,locale)
    SELECT l.id,'*' FROM seo_engine_settings s JOIN listings l ON l.id=OLD.listing_id
    WHERE s.provider='indexnow' AND s.enabled=1 AND l.status='active' AND l.moderation_locked=0;

CREATE TRIGGER IF NOT EXISTS seo_indexnow_attribute_insert AFTER INSERT ON listing_attributes FOR EACH ROW
    INSERT IGNORE INTO seo_indexnow_changes(listing_id,locale)
    SELECT l.id,'*' FROM seo_engine_settings s JOIN listings l ON l.id=NEW.listing_id
    WHERE s.provider='indexnow' AND s.enabled=1 AND l.status='active' AND l.moderation_locked=0;

CREATE TRIGGER IF NOT EXISTS seo_indexnow_attribute_update AFTER UPDATE ON listing_attributes FOR EACH ROW
    INSERT IGNORE INTO seo_indexnow_changes(listing_id,locale)
    SELECT l.id,'*' FROM seo_engine_settings s JOIN listings l ON l.id=NEW.listing_id
    WHERE s.provider='indexnow' AND s.enabled=1 AND l.status='active' AND l.moderation_locked=0
        AND NOT ((BINARY NEW.text_value <=> BINARY OLD.text_value) AND (NEW.number_value <=> OLD.number_value));

CREATE TRIGGER IF NOT EXISTS seo_indexnow_attribute_delete AFTER DELETE ON listing_attributes FOR EACH ROW
    INSERT IGNORE INTO seo_indexnow_changes(listing_id,locale)
    SELECT l.id,'*' FROM seo_engine_settings s JOIN listings l ON l.id=OLD.listing_id
    WHERE s.provider='indexnow' AND s.enabled=1 AND l.status='active' AND l.moderation_locked=0;


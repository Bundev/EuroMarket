-- Listing protection uses one durable work item per listing and inherits the Anti-Fraud policy.
CREATE TABLE IF NOT EXISTS anti_fraud_listing_settings (
    id TINYINT UNSIGNED PRIMARY KEY,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    image_distance TINYINT UNSIGNED NOT NULL DEFAULT 6,
    allowed_domains JSON NOT NULL,
    denied_domains JSON NOT NULL,
    backfill_cursor INT UNSIGNED NOT NULL DEFAULT 0,
    backfill_done BOOLEAN NOT NULL DEFAULT FALSE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS anti_fraud_listing_queue (
    listing_id INT UNSIGNED PRIMARY KEY,
    generation BIGINT UNSIGNED NOT NULL DEFAULT 1,
    available_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    force_review BOOLEAN NOT NULL DEFAULT FALSE,
    attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    KEY idx_afl_available (available_at,listing_id),
    FOREIGN KEY(listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS anti_fraud_listing_profiles (
    listing_id INT UNSIGNED PRIMARY KEY,
    fingerprint BINARY(32) NOT NULL,
    price_group BINARY(32) NULL,
    token_set JSON NOT NULL,
    content_hash BINARY(32) NOT NULL,
    text_version BINARY(32) NOT NULL,
    text_cache JSON NOT NULL,
    review_event BIGINT UNSIGNED NULL,
    KEY idx_afl_comparables (price_group,listing_id),
    FOREIGN KEY(listing_id) REFERENCES listings(id) ON DELETE CASCADE,
    FOREIGN KEY(review_event) REFERENCES anti_fraud_events(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS anti_fraud_listing_signatures (
    signature BINARY(16) NOT NULL,
    listing_id INT UNSIGNED NOT NULL,
    image_id INT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY(signature,listing_id,image_id),
    KEY idx_afl_signature_listing (listing_id),
    FOREIGN KEY(listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS anti_fraud_image_hashes (
    image_id INT UNSIGNED PRIMARY KEY,
    path_hash BINARY(32) NOT NULL,
    exact_hash BINARY(32) NULL,
    visual_hash BINARY(8) NULL,
    FOREIGN KEY(image_id) REFERENCES listing_images(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS anti_fraud_listing_reports (
    event_id BIGINT UNSIGNED PRIMARY KEY,
    listing_id INT UNSIGNED NOT NULL,
    country_id INT UNSIGNED NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    review_version INT UNSIGNED NOT NULL,
    settings_version INT UNSIGNED NOT NULL,
    evidence JSON NOT NULL,
    signals SMALLINT UNSIGNED NOT NULL,
    KEY idx_afl_history (listing_id,event_id),
    FOREIGN KEY(event_id) REFERENCES anti_fraud_events(id) ON DELETE CASCADE,
    FOREIGN KEY(listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TRIGGER IF NOT EXISTS af_listing_insert AFTER INSERT ON listings FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT NEW.id WHERE NEW.status IN ('active','pending_review') AND NEW.moderation_locked=0
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_update AFTER UPDATE ON listings FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT NEW.id WHERE (OLD.status IN ('active','pending_review') OR NEW.status IN ('active','pending_review'))
        AND (OLD.status<>NEW.status OR OLD.moderation_locked<>NEW.moderation_locked
            OR OLD.review_version<>NEW.review_version OR NOT (OLD.expires_at <=> NEW.expires_at)
            OR NOT (BINARY OLD.title <=> BINARY NEW.title) OR NOT (BINARY OLD.description <=> BINARY NEW.description)
            OR OLD.user_id<>NEW.user_id OR OLD.category_id<>NEW.category_id OR OLD.country_id<>NEW.country_id
            OR NOT (OLD.city_id <=> NEW.city_id) OR OLD.price<>NEW.price
            OR OLD.currency<>NEW.currency OR NOT (BINARY OLD.item_condition <=> BINARY NEW.item_condition))
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_images_insert AFTER INSERT ON listing_images FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT l.id FROM listings l
    WHERE l.id=NEW.listing_id AND l.status IN ('active','pending_review') AND l.moderation_locked=0
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_images_update AFTER UPDATE ON listing_images FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT l.id FROM listings l
    WHERE l.id=NEW.listing_id AND l.status IN ('active','pending_review') AND l.moderation_locked=0 AND NOT ((BINARY OLD.image_path <=> BINARY NEW.image_path))
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_images_delete AFTER DELETE ON listing_images FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT l.id FROM listings l
    WHERE l.id=OLD.listing_id AND l.status IN ('active','pending_review') AND l.moderation_locked=0
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_attributes_insert AFTER INSERT ON listing_attributes FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT l.id FROM listings l
    WHERE l.id=NEW.listing_id AND l.status IN ('active','pending_review') AND l.moderation_locked=0
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_attributes_update AFTER UPDATE ON listing_attributes FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT l.id FROM listings l
    WHERE l.id=NEW.listing_id AND l.status IN ('active','pending_review') AND l.moderation_locked=0 AND NOT ((BINARY OLD.field_key <=> BINARY NEW.field_key) AND (BINARY OLD.text_value <=> BINARY NEW.text_value) AND (BINARY OLD.number_value <=> BINARY NEW.number_value))
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_attributes_delete AFTER DELETE ON listing_attributes FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT l.id FROM listings l
    WHERE l.id=OLD.listing_id AND l.status IN ('active','pending_review') AND l.moderation_locked=0
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_translations_insert AFTER INSERT ON listing_translations FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT l.id FROM listings l
    WHERE l.id=NEW.listing_id AND l.status IN ('active','pending_review') AND l.moderation_locked=0 AND (NEW.status='ready')
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_translations_update AFTER UPDATE ON listing_translations FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT l.id FROM listings l
    WHERE l.id=NEW.listing_id AND l.status IN ('active','pending_review') AND l.moderation_locked=0 AND (OLD.status='ready' OR NEW.status='ready') AND NOT ((BINARY OLD.locale <=> BINARY NEW.locale) AND (BINARY OLD.source_hash <=> BINARY NEW.source_hash) AND (BINARY OLD.status <=> BINARY NEW.status) AND (BINARY OLD.title <=> BINARY NEW.title) AND (BINARY OLD.description <=> BINARY NEW.description))
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

CREATE TRIGGER IF NOT EXISTS af_listing_translations_delete AFTER DELETE ON listing_translations FOR EACH ROW
    INSERT INTO anti_fraud_listing_queue(listing_id) SELECT l.id FROM listings l
    WHERE l.id=OLD.listing_id AND l.status IN ('active','pending_review') AND l.moderation_locked=0 AND (OLD.status='ready')
    ON DUPLICATE KEY UPDATE generation=generation+1,available_at=UTC_TIMESTAMP(3),attempts=0;

INSERT IGNORE INTO anti_fraud_listing_settings(id,allowed_domains,denied_domains) VALUES (1,'[]','[]');

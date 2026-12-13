ALTER TABLE listing_translations ADD COLUMN IF NOT EXISTS attributes_json JSON NULL,
    ADD COLUMN IF NOT EXISTS auto_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS next_attempt_at DATETIME(3) NULL,
    ADD COLUMN IF NOT EXISTS lease_until DATETIME(3) NULL,
    ADD COLUMN IF NOT EXISTS lease_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS error_code VARCHAR(32) NULL,
    ADD INDEX IF NOT EXISTS idx_translation_auto_due (provider,status,next_attempt_at),
    ADD INDEX IF NOT EXISTS idx_translation_lease (provider,status,lease_until),
    ADD FULLTEXT INDEX IF NOT EXISTS idx_listing_translation_text (title,description);

CREATE TABLE IF NOT EXISTS listing_translation_policy (
    id TINYINT UNSIGNED PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    provider VARCHAR(32) NOT NULL DEFAULT 'mock',
    languages JSON NOT NULL DEFAULT ('["uk","pl","de"]'),
    chars_per_day INT UNSIGNED NOT NULL DEFAULT 100000,
    requests_per_day INT UNSIGNED NOT NULL DEFAULT 100,
    chars_per_month INT UNSIGNED NOT NULL DEFAULT 1000000,
    requests_per_month INT UNSIGNED NOT NULL DEFAULT 1000,
    budget_day_micros BIGINT UNSIGNED NOT NULL DEFAULT 0,
    budget_month_micros BIGINT UNSIGNED NOT NULL DEFAULT 0,
    CHECK (id=1)
) ENGINE=InnoDB;

INSERT IGNORE INTO listing_translation_policy(id) VALUES (1);

CREATE TABLE IF NOT EXISTS listing_translation_changes (
    listing_id INT UNSIGNED PRIMARY KEY,
    changed_at DATETIME(6) NOT NULL,
    KEY idx_listing_translation_due (changed_at,listing_id),
    FOREIGN KEY(listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TRIGGER IF NOT EXISTS listing_translation_new_active AFTER INSERT ON listings
FOR EACH ROW
    INSERT INTO listing_translation_changes(listing_id,changed_at)
    SELECT NEW.id,UTC_TIMESTAMP(6) FROM listing_translation_policy
    WHERE id=1 AND enabled=1 AND NEW.status='active' AND NEW.moderation_locked=0
    ON DUPLICATE KEY UPDATE changed_at=VALUES(changed_at);

CREATE TRIGGER IF NOT EXISTS listing_translation_changed_active AFTER UPDATE ON listings
FOR EACH ROW
    INSERT INTO listing_translation_changes(listing_id,changed_at)
    SELECT NEW.id,UTC_TIMESTAMP(6) FROM listing_translation_policy
    WHERE id=1 AND enabled=1 AND NEW.status='active' AND NEW.moderation_locked=0 AND
        (OLD.status<>'active' OR OLD.moderation_locked<>0 OR
            NOT (BINARY NEW.title <=> BINARY OLD.title) OR NOT (BINARY NEW.description <=> BINARY OLD.description))
    ON DUPLICATE KEY UPDATE changed_at=VALUES(changed_at);

CREATE TABLE IF NOT EXISTS listing_translation_usage (
    period ENUM('day','month') NOT NULL,
    starts_on DATE NOT NULL,
    chars BIGINT UNSIGNED NOT NULL DEFAULT 0,
    requests INT UNSIGNED NOT NULL DEFAULT 0,
    reserved_micros BIGINT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY(period,starts_on)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS listing_translation_flags (
    listing_id INT UNSIGNED NOT NULL,
    locale CHAR(2) NOT NULL,
    reporter_id INT UNSIGNED NOT NULL,
    reason ENUM('meaning','details','language') NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY(listing_id,locale,reporter_id),
    KEY idx_translation_flags_date(created_at),
    FOREIGN KEY(listing_id) REFERENCES listings(id) ON DELETE CASCADE,
    FOREIGN KEY(reporter_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

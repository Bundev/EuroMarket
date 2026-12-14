CREATE TABLE IF NOT EXISTS seo_engine_settings (
    provider ENUM('google','bing','indexnow','ga4') PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    next_sync DATETIME(3) NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS seo_engine_jobs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    provider ENUM('google','bing','indexnow') NOT NULL,
    operation ENUM('sync','sitemap','inspect','notify') NOT NULL,
    origin VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    target_path VARCHAR(1100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
    pending_key BINARY(32) NULL UNIQUE,
    due_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    finished_at DATETIME(3) NULL,
    error_code VARCHAR(24) NULL,
    actor_id INT UNSIGNED NULL,
    KEY idx_seo_engine_due (finished_at,due_at,id),
    KEY idx_seo_engine_stats (provider,operation,finished_at,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS seo_engine_usage (
    day DATE NOT NULL,
    provider ENUM('google','bing','indexnow') NOT NULL,
    operation ENUM('sync','sitemap','inspect','notify') NOT NULL,
    requests SMALLINT UNSIGNED NOT NULL,
    PRIMARY KEY(day,provider,operation)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS seo_engine_reports (
    provider ENUM('google','bing') PRIMARY KEY,
    origin VARCHAR(255) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    report JSON NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS seo_engine_inspections (
    path_key BINARY(32) PRIMARY KEY,
    path VARCHAR(1100) NOT NULL,
    origin VARCHAR(255) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    report JSON NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS seo_indexnow_changes (
    listing_id INT UNSIGNED NOT NULL,
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    prior_title VARCHAR(200) NULL,
    prior_locales JSON NULL,
    PRIMARY KEY(listing_id,locale)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS seo_indexnow_known (
    listing_id INT UNSIGNED PRIMARY KEY,
    paths JSON NOT NULL
) ENGINE=InnoDB;

CREATE TRIGGER IF NOT EXISTS seo_indexnow_listing_insert AFTER INSERT ON listings FOR EACH ROW
    INSERT IGNORE INTO seo_indexnow_changes(listing_id,locale)
    SELECT NEW.id,'' FROM seo_engine_settings WHERE provider='indexnow' AND enabled=1 AND NEW.status='active' AND NEW.moderation_locked=0;

CREATE TRIGGER IF NOT EXISTS seo_indexnow_listing_update AFTER UPDATE ON listings FOR EACH ROW
    INSERT INTO seo_indexnow_changes(listing_id,locale,prior_title,prior_locales)
    SELECT OLD.id,'',IF(OLD.status='active' AND OLD.moderation_locked=0,OLD.title,NULL),
        (SELECT JSON_ARRAYAGG(t.locale) FROM listing_translations t WHERE t.listing_id=OLD.id AND t.status='ready'
            AND t.source_hash=CONVERT(SHA2(CONCAT(OCTET_LENGTH(OLD.title),':',OLD.title,OLD.description),256) USING ascii) COLLATE ascii_bin)
    FROM seo_engine_settings WHERE provider='indexnow' AND enabled=1 AND (NEW.status='active' OR OLD.status='active')
        AND (NEW.status<>OLD.status OR NEW.moderation_locked<>OLD.moderation_locked OR NOT (BINARY NEW.title <=> BINARY OLD.title)
            OR NOT (BINARY NEW.description <=> BINARY OLD.description) OR NOT (NEW.price <=> OLD.price)
            OR NOT (NEW.country_id <=> OLD.country_id) OR NOT (NEW.city_id <=> OLD.city_id) OR NOT (NEW.category_id <=> OLD.category_id)
            OR NOT (NEW.currency <=> OLD.currency) OR NOT (NEW.item_condition <=> OLD.item_condition)
            OR NOT (NEW.bargaining_enabled <=> OLD.bargaining_enabled) OR NOT (NEW.expires_at <=> OLD.expires_at))
    ON DUPLICATE KEY UPDATE prior_locales=IF(prior_title IS NULL,VALUES(prior_locales),prior_locales),prior_title=COALESCE(prior_title,VALUES(prior_title));

CREATE TRIGGER IF NOT EXISTS seo_indexnow_listing_delete BEFORE DELETE ON listings FOR EACH ROW
    INSERT INTO seo_indexnow_changes(listing_id,locale,prior_title,prior_locales)
    SELECT OLD.id,'',OLD.title,
        (SELECT JSON_ARRAYAGG(t.locale) FROM listing_translations t WHERE t.listing_id=OLD.id AND t.status='ready'
            AND t.source_hash=CONVERT(SHA2(CONCAT(OCTET_LENGTH(OLD.title),':',OLD.title,OLD.description),256) USING ascii) COLLATE ascii_bin)
    FROM seo_engine_settings WHERE provider='indexnow' AND enabled=1 AND OLD.status='active' AND OLD.moderation_locked=0
    ON DUPLICATE KEY UPDATE prior_locales=IF(prior_title IS NULL,VALUES(prior_locales),prior_locales),prior_title=COALESCE(prior_title,VALUES(prior_title));

CREATE TRIGGER IF NOT EXISTS seo_indexnow_translation_insert AFTER INSERT ON listing_translations FOR EACH ROW
    INSERT IGNORE INTO seo_indexnow_changes(listing_id,locale)
    SELECT NEW.listing_id,NEW.locale FROM seo_engine_settings WHERE provider='indexnow' AND enabled=1 AND NEW.status='ready';

CREATE TRIGGER IF NOT EXISTS seo_indexnow_translation_update AFTER UPDATE ON listing_translations FOR EACH ROW
    INSERT INTO seo_indexnow_changes(listing_id,locale,prior_title)
    SELECT NEW.listing_id,NEW.locale,IF(OLD.status='ready' AND l.status='active' AND l.moderation_locked=0
        AND OLD.source_hash=CONVERT(SHA2(CONCAT(OCTET_LENGTH(l.title),':',l.title,l.description),256) USING ascii) COLLATE ascii_bin,l.title,NULL)
    FROM seo_engine_settings JOIN listings l ON l.id=NEW.listing_id
    WHERE provider='indexnow' AND enabled=1 AND (NEW.status='ready' OR OLD.status='ready') AND (NEW.status<>OLD.status OR
        NOT (BINARY NEW.title <=> BINARY OLD.title) OR NOT (BINARY NEW.description <=> BINARY OLD.description)
        OR NOT (NEW.source_hash <=> OLD.source_hash) OR NOT (NEW.source_locale <=> OLD.source_locale))
    ON DUPLICATE KEY UPDATE prior_title=COALESCE(prior_title,VALUES(prior_title));

CREATE TRIGGER IF NOT EXISTS seo_indexnow_translation_delete BEFORE DELETE ON listing_translations FOR EACH ROW
    INSERT INTO seo_indexnow_changes(listing_id,locale,prior_title)
    SELECT OLD.listing_id,OLD.locale,l.title FROM seo_engine_settings JOIN listings l ON l.id=OLD.listing_id
    WHERE provider='indexnow' AND enabled=1 AND OLD.status='ready' AND l.status='active' AND l.moderation_locked=0
        AND OLD.source_hash=CONVERT(SHA2(CONCAT(OCTET_LENGTH(l.title),':',l.title,l.description),256) USING ascii) COLLATE ascii_bin
    ON DUPLICATE KEY UPDATE prior_title=COALESCE(prior_title,VALUES(prior_title));

INSERT IGNORE INTO seo_engine_settings(provider) VALUES ('google'),('bing'),('indexnow'),('ga4');

CREATE TABLE IF NOT EXISTS seo_engine_connections (
    provider ENUM('google','bing') PRIMARY KEY,
    origin VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    resource VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    mode ENUM('google_oauth','bing_key','environment','disconnected') NOT NULL,
    encrypted VARBINARY(8192) NULL,
    revision CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    verified_at DATETIME(3) NULL,
    error_code VARCHAR(24) NULL,
    pending_state BINARY(32) NULL,
    pending_until DATETIME(3) NULL
) ENGINE=InnoDB;

ALTER TABLE seo_engine_jobs MODIFY operation ENUM('sync','sitemap','inspect','notify','verify') NOT NULL;
ALTER TABLE seo_engine_usage MODIFY operation ENUM('sync','sitemap','inspect','notify','verify') NOT NULL;

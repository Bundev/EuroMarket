CREATE TABLE IF NOT EXISTS site_visitors (
    visitor_hash BINARY(32) PRIMARY KEY,
    first_seen DATETIME(3) NOT NULL,
    last_seen DATETIME(3) NOT NULL,
    KEY idx_site_visitors_last (last_seen)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS site_visits (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    visitor_hash BINARY(32) NOT NULL,
    started_at DATETIME(3) NOT NULL,
    last_seen DATETIME(3) NOT NULL,
    page_count SMALLINT UNSIGNED NOT NULL DEFAULT 1,
    authenticated BOOLEAN NOT NULL DEFAULT FALSE,
    source ENUM('direct','search','social','referral','campaign') NOT NULL DEFAULT 'direct',
    country CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NULL,
    device ENUM('mobile','desktop','tablet','unknown') NOT NULL DEFAULT 'unknown',
    browser VARCHAR(32) NOT NULL DEFAULT 'Unknown',
    os VARCHAR(32) NOT NULL DEFAULT 'Unknown',
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    KEY idx_site_visits_period (started_at,id),
    KEY idx_site_visits_visitor (visitor_hash,last_seen),
    KEY idx_site_visits_country (started_at,country),
    KEY idx_site_visits_device (started_at,device),
    KEY idx_site_visits_source (started_at,source)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS site_page_views (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    visit_id BIGINT UNSIGNED NOT NULL,
    page_path VARCHAR(240) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    page_kind ENUM('home','search','category','listing','seller') NOT NULL,
    target_id INT UNSIGNED NULL,
    catalog_country CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NULL,
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    viewed_at DATETIME(3) NOT NULL,
    KEY idx_site_pages_period (viewed_at,page_path),
    KEY idx_site_pages_kind (page_kind,target_id,viewed_at),
    KEY idx_site_pages_visit (visit_id,viewed_at),
    CONSTRAINT fk_site_page_visit FOREIGN KEY (visit_id) REFERENCES site_visits(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS site_presence (
    visitor_hash BINARY(32) PRIMARY KEY,
    visit_id BIGINT UNSIGNED NOT NULL,
    last_seen DATETIME(3) NOT NULL,
    authenticated BOOLEAN NOT NULL DEFAULT FALSE,
    KEY idx_site_presence_recent (last_seen,authenticated)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS site_daily_rollups (
    day DATE PRIMARY KEY,
    visits INT UNSIGNED NOT NULL DEFAULT 0,
    visitors INT UNSIGNED NOT NULL DEFAULT 0,
    page_views INT UNSIGNED NOT NULL DEFAULT 0,
    duration_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
    page_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
    calculated_at DATETIME(3) NOT NULL
) ENGINE=InnoDB;

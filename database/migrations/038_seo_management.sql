CREATE TABLE IF NOT EXISTS seo_global_settings (
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    site_name VARCHAR(120) NOT NULL DEFAULT 'EuroMarket',
    meta_title VARCHAR(300) NULL,
    meta_description VARCHAR(1000) NULL,
    social_name VARCHAR(120) NULL,
    og_image VARCHAR(255) NULL,
    title_template VARCHAR(300) NULL,
    title_separator VARCHAR(8) NOT NULL DEFAULT ' — ',
    google_verification VARCHAR(160) NULL,
    bing_verification VARCHAR(160) NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_page_settings (
    target_path VARCHAR(240) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    meta_title VARCHAR(300) NULL,
    meta_description VARCHAR(1000) NULL,
    h1 VARCHAR(240) NULL,
    og_title VARCHAR(300) NULL,
    og_description VARCHAR(1000) NULL,
    og_image VARCHAR(255) NULL,
    index_mode ENUM('inherit','index','noindex') NOT NULL DEFAULT 'inherit',
    seo_text TEXT NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY(target_path,locale),
    KEY idx_seo_page_locale(locale)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_listing_templates (
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    meta_title VARCHAR(300) NULL,
    meta_description VARCHAR(1000) NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_redirects (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    source_path VARCHAR(240) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    target_path VARCHAR(240) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    code SMALLINT UNSIGNED NOT NULL DEFAULT 301,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CHECK (code IN (301,302))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_change_history (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    actor_id INT UNSIGNED NOT NULL,
    kind VARCHAR(32) CHARACTER SET ascii NOT NULL,
    target_key VARCHAR(240) CHARACTER SET ascii NOT NULL,
    before_json JSON NULL,
    after_json JSON NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_seo_history_target(kind,target_key,created_at),
    FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_audit_runs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    actor_id INT UNSIGNED NOT NULL,
    url_count INT UNSIGNED NOT NULL,
    findings JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_robots_rules (
    path VARCHAR(180) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_sitemap_state (
    id TINYINT UNSIGNED PRIMARY KEY,
    refreshed_at DATETIME(3) NULL,
    url_count INT UNSIGNED NOT NULL DEFAULT 0,
    error_text VARCHAR(500) NULL,
    CHECK(id=1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO seo_sitemap_state(id) VALUES (1);

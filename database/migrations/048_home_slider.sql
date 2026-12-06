-- Requires 047_site_information_and_commercial.sql for campaign and image references.
CREATE TABLE IF NOT EXISTS home_slider_settings (
    id TINYINT UNSIGNED PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    autoplay BOOLEAN NOT NULL DEFAULT TRUE,
    interval_ms SMALLINT UNSIGNED NOT NULL DEFAULT 6000,
    arrows BOOLEAN NOT NULL DEFAULT TRUE,
    indicators BOOLEAN NOT NULL DEFAULT TRUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO home_slider_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS home_slider_slides (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    title VARCHAR(100) NOT NULL,
    subtitle VARCHAR(200) NOT NULL DEFAULT '',
    desktop_image INT UNSIGNED NULL,
    mobile_image INT UNSIGNED NULL,
    alt_text VARCHAR(160) NOT NULL DEFAULT '',
    background CHAR(7) NOT NULL,
    foreground CHAR(7) NOT NULL,
    button_label VARCHAR(55) NOT NULL DEFAULT '',
    button_url VARCHAR(500) NOT NULL DEFAULT '',
    countries JSON NOT NULL,
    languages JSON NOT NULL,
    starts_at DATETIME NULL,
    ends_at DATETIME NULL,
    position SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT FALSE,
    campaign_id INT UNSIGNED NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    CONSTRAINT chk_home_slider_period CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at>starts_at),
    KEY idx_home_slider_public (active,position,id),
    FOREIGN KEY (desktop_image) REFERENCES site_public_images(id) ON DELETE RESTRICT,
    FOREIGN KEY (mobile_image) REFERENCES site_public_images(id) ON DELETE RESTRICT,
    FOREIGN KEY (campaign_id) REFERENCES site_ad_campaigns(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS home_slider_daily (
    slide_id INT UNSIGNED NOT NULL,
    day DATE NOT NULL,
    impressions INT UNSIGNED NOT NULL DEFAULT 0,
    clicks INT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY (slide_id,day),
    FOREIGN KEY (slide_id) REFERENCES home_slider_slides(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

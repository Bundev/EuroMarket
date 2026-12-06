-- Preparation and verified backup are required before applying this DDL.
ALTER TABLE support_tickets
    MODIFY user_id INT UNSIGNED NULL,
    ADD COLUMN IF NOT EXISTS guest_key CHAR(64) NULL,
    ADD COLUMN IF NOT EXISTS contact_name VARCHAR(120) NULL,
    ADD COLUMN IF NOT EXISTS contact_email VARCHAR(254) NULL,
    ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(40) NULL,
    ADD UNIQUE KEY IF NOT EXISTS uq_support_guest_request (guest_key, request_key);
ALTER TABLE support_messages MODIFY actor_id INT UNSIGNED NULL;
ALTER TABLE support_ticket_events MODIFY actor_id INT UNSIGNED NULL;

CREATE TABLE IF NOT EXISTS site_information_revisions (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    page VARCHAR(20) NOT NULL,
    locale CHAR(2) NOT NULL,
    state ENUM('draft','published') NOT NULL,
    content JSON NOT NULL,
    admin_id INT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_site_info_revision (page,locale,state,id),
    FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_commercial_requests (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    kind ENUM('advertising','partners') NOT NULL,
    user_id INT UNSIGNED NULL,
    request_key CHAR(36) NOT NULL UNIQUE,
    contact_name VARCHAR(120) NOT NULL,
    email VARCHAR(254) NOT NULL,
    company VARCHAR(150) NOT NULL,
    details JSON NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'new',
    assigned_id INT UNSIGNED NULL,
    terms TEXT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_commercial_request (kind,status,id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (assigned_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_commercial_events (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    request_id INT UNSIGNED NOT NULL,
    admin_id INT UNSIGNED NULL,
    old_status VARCHAR(30) NOT NULL,
    new_status VARCHAR(30) NOT NULL,
    note TEXT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_commercial_history (request_id,id),
    FOREIGN KEY (request_id) REFERENCES site_commercial_requests(id) ON DELETE CASCADE,
    FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_public_images (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    bytes MEDIUMBLOB NOT NULL,
    alt_text VARCHAR(160) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_ad_placements (
    code VARCHAR(24) PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    public_price DECIMAL(12,2) NULL,
    currency CHAR(3) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO site_ad_placements(code) VALUES ('home'),('category'),('search'),('listing');

CREATE TABLE IF NOT EXISTS site_ad_campaigns (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    request_id INT UNSIGNED NOT NULL,
    placement VARCHAR(24) NOT NULL,
    image_id INT UNSIGNED NOT NULL,
    title VARCHAR(160) NOT NULL,
    destination VARCHAR(500) NOT NULL,
    country CHAR(2) NULL,
    city_id INT UNSIGNED NULL,
    category_id INT UNSIGNED NULL,
    locale CHAR(2) NULL,
    starts_at DATETIME NOT NULL,
    ends_at DATETIME NOT NULL,
    priority SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    status ENUM('draft','scheduled','active','paused','completed') NOT NULL DEFAULT 'draft',
    CONSTRAINT chk_site_ad_dates CHECK (ends_at>starts_at),
    KEY idx_site_ad_show (placement,status,starts_at,ends_at,priority),
    FOREIGN KEY (request_id) REFERENCES site_commercial_requests(id) ON DELETE RESTRICT,
    FOREIGN KEY (placement) REFERENCES site_ad_placements(code) ON DELETE RESTRICT,
    FOREIGN KEY (image_id) REFERENCES site_public_images(id) ON DELETE RESTRICT,
    FOREIGN KEY (city_id) REFERENCES cities(id) ON DELETE RESTRICT,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_ad_daily (
    campaign_id INT UNSIGNED NOT NULL,
    day DATE NOT NULL,
    country CHAR(2) NOT NULL DEFAULT '',
    category_id INT UNSIGNED NOT NULL DEFAULT 0,
    impressions INT UNSIGNED NOT NULL DEFAULT 0,
    clicks INT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY (campaign_id,day,country,category_id),
    FOREIGN KEY (campaign_id) REFERENCES site_ad_campaigns(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_ad_measurements (
    nonce CHAR(36) NOT NULL,
    event ENUM('impression','click') NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (nonce,event),
    KEY idx_site_ad_measurement_expiry (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

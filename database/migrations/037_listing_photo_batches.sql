CREATE TABLE IF NOT EXISTS listing_photo_batch_settings (
    id TINYINT UNSIGNED PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    max_zip_mib SMALLINT UNSIGNED NOT NULL DEFAULT 200,
    max_photos SMALLINT UNSIGNED NOT NULL DEFAULT 500,
    max_daily SMALLINT UNSIGNED NOT NULL DEFAULT 1000,
    max_active TINYINT UNSIGNED NOT NULL DEFAULT 1,
    CHECK (id=1 AND max_zip_mib BETWEEN 1 AND 200 AND max_photos BETWEEN 1 AND 500 AND max_daily BETWEEN 1 AND 5000 AND max_active BETWEEN 1 AND 4)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO listing_photo_batch_settings(id) VALUES (1);

CREATE TABLE IF NOT EXISTS listing_photo_batches (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    filename VARCHAR(200) NOT NULL,
    status ENUM('mapping','preview','queued','running','done') NOT NULL DEFAULT 'mapping',
    payload JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    started_at DATETIME(3) NULL,
    finished_at DATETIME(3) NULL,
    KEY idx_photo_batch_owner(user_id,created_at),
    KEY idx_photo_batch_queue(status,created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_photo_batch_events (
    batch_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    listing_id INT UNSIGNED NOT NULL,
    user_id INT UNSIGNED NOT NULL,
    added SMALLINT UNSIGNED NOT NULL,
    replaced SMALLINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY(batch_id,listing_id),
    KEY idx_photo_batch_daily(user_id,created_at),
    FOREIGN KEY (batch_id) REFERENCES listing_photo_batches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

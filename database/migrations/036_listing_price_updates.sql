CREATE TABLE IF NOT EXISTS listing_price_update_settings (
    id TINYINT UNSIGNED PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    max_rows SMALLINT UNSIGNED NOT NULL DEFAULT 500,
    max_daily SMALLINT UNSIGNED NOT NULL DEFAULT 2000,
    max_table_mib TINYINT UNSIGNED NOT NULL DEFAULT 5,
    CHECK (id=1 AND max_rows BETWEEN 1 AND 500 AND max_daily BETWEEN 1 AND 2000 AND max_table_mib BETWEEN 1 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO listing_price_update_settings(id) VALUES (1);

CREATE TABLE IF NOT EXISTS listing_price_update_jobs (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    filename VARCHAR(200) NOT NULL,
    status ENUM('preview','queued','running','done') NOT NULL DEFAULT 'preview',
    undo_of CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    payload JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    finished_at DATETIME(3) NULL,
    KEY idx_price_job_owner (user_id,created_at),
    KEY idx_price_job_queue (status,created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_price_update_events (
    job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    listing_id INT UNSIGNED NOT NULL,
    user_id INT UNSIGNED NOT NULL,
    source ENUM('bulk','rollback') NOT NULL,
    old_price DECIMAL(12,2) NOT NULL,
    new_price DECIMAL(12,2) NOT NULL,
    currency CHAR(3) NOT NULL,
    changed_at DATETIME(3) NOT NULL,
    PRIMARY KEY (job_id,listing_id),
    KEY idx_price_updates_daily (user_id,changed_at),
    FOREIGN KEY (job_id) REFERENCES listing_price_update_jobs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

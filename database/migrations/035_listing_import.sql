CREATE TABLE IF NOT EXISTS listing_import_jobs (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    filename VARCHAR(200) NOT NULL,
    status ENUM('mapping','preview','queued','running','done') NOT NULL,
    mode ENUM('draft','review') NOT NULL DEFAULT 'draft',
    payload JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    started_at DATETIME(3) NULL,
    finished_at DATETIME(3) NULL,
    KEY idx_import_owner (user_id,created_at),
    KEY idx_import_queue (status,created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_import_refs (
    user_id INT UNSIGNED NOT NULL,
    external_id VARCHAR(120) COLLATE utf8mb4_bin NOT NULL,
    listing_id INT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (user_id,external_id),
    KEY idx_import_daily (user_id,created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_import_settings (
    id TINYINT UNSIGNED PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    max_rows SMALLINT UNSIGNED NOT NULL DEFAULT 100,
    max_daily SMALLINT UNSIGNED NOT NULL DEFAULT 300,
    max_table_mib TINYINT UNSIGNED NOT NULL DEFAULT 5,
    CHECK (id=1 AND max_rows BETWEEN 1 AND 100 AND max_daily BETWEEN 1 AND 300 AND max_table_mib BETWEEN 1 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO listing_import_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS schema_migrations (
    version INT UNSIGNED NOT NULL UNIQUE,
    filename VARCHAR(190) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    checksum CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    status ENUM('baseline','running','applied','failed') NOT NULL,
    started_at DATETIME(3) NOT NULL,
    applied_at DATETIME(3) NULL,
    execution_ms BIGINT UNSIGNED NULL,
    batch_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    backup_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    error_statement INT UNSIGNED NULL,
    KEY idx_schema_migrations_batch (batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

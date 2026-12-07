ALTER TABLE users
    ADD COLUMN IF NOT EXISTS email_verified_at DATETIME(3) NULL,
    ADD INDEX IF NOT EXISTS idx_users_email_verified_at (email_verified_at);

CREATE TABLE IF NOT EXISTS email_verification_rollout (
    id TINYINT UNSIGNED PRIMARY KEY,
    legacy_max_id INT UNSIGNED NOT NULL,
    grace_until DATETIME(3) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS email_verification_codes (
    user_id INT UNSIGNED PRIMARY KEY,
    current_email VARCHAR(255) NOT NULL,
    destination VARCHAR(255) NOT NULL,
    nonce BINARY(16) NOT NULL,
    digest BINARY(32) NOT NULL,
    attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    sent_at DATETIME(3) NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    state ENUM('sending','sent','failed','used') NOT NULL,
    INDEX idx_email_verification_expiry (expires_at),
    CONSTRAINT fk_email_verification_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS email_delivery_errors (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    operation ENUM('verification','test','connection') NOT NULL,
    reason VARCHAR(24) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_email_delivery_errors_age (created_at)
) ENGINE=InnoDB;

INSERT IGNORE INTO email_verification_rollout (id, legacy_max_id, grace_until)
SELECT 1, COALESCE(MAX(id),0), UTC_TIMESTAMP(3) + INTERVAL 30 DAY FROM users;

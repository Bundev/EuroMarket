ALTER TABLE users ADD COLUMN IF NOT EXISTS security_epoch INT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS security_email BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS account_security_sessions (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    sid_hash BINARY(32) NOT NULL,
    browser VARCHAR(24) CHARACTER SET ascii NOT NULL,
    platform VARCHAR(24) CHARACTER SET ascii NOT NULL,
    device VARCHAR(12) CHARACTER SET ascii NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    last_seen DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    expires_at DATETIME(3) NOT NULL,
    KEY idx_account_session_user (user_id,last_seen,id),
    KEY idx_account_session_expiration (expires_at),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS account_password_resets (
    user_id INT UNSIGNED PRIMARY KEY,
    token_hash BINARY(32) NOT NULL UNIQUE,
    security_epoch INT UNSIGNED NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    KEY idx_account_reset_expiration (expires_at),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS account_totp (
    user_id INT UNSIGNED PRIMARY KEY,
    secret_box VARBINARY(128) NOT NULL,
    last_step BIGINT UNSIGNED NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS account_recovery_codes (
    user_id INT UNSIGNED NOT NULL,
    code_hash BINARY(32) NOT NULL,
    PRIMARY KEY(user_id,code_hash),
    FOREIGN KEY(user_id) REFERENCES account_totp(user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS account_security_history (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    kind VARCHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    dedupe BINARY(32) NOT NULL UNIQUE,
    mail_pending BOOLEAN NOT NULL DEFAULT FALSE,
    created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    KEY idx_account_history_user (user_id,id),
    KEY idx_account_history_retention (created_at,id),
    KEY idx_account_history_mail (mail_pending,id),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE email_delivery_errors MODIFY operation ENUM('verification','test','connection','password_recovery','account_security') NOT NULL;

CREATE TABLE IF NOT EXISTS account_security_settings (
    id TINYINT UNSIGNED PRIMARY KEY
) ENGINE=InnoDB;
UPDATE anti_fraud_policy SET version=version+1 WHERE id=1 AND NOT EXISTS (SELECT 1 FROM account_security_settings WHERE id=1);
INSERT IGNORE INTO account_security_settings(id) VALUES (1);

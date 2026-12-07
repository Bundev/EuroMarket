-- Requires 049_email_verification.sql.
CREATE TABLE IF NOT EXISTS email_reminder_settings (
    id TINYINT UNSIGNED PRIMARY KEY,
    notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    banner_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    first_hours SMALLINT UNSIGNED NOT NULL DEFAULT 24,
    second_hours SMALLINT UNSIGNED NOT NULL DEFAULT 72,
    third_hours SMALLINT UNSIGNED NOT NULL DEFAULT 168,
    repeat_hours SMALLINT UNSIGNED NOT NULL DEFAULT 168,
    CONSTRAINT chk_email_reminder_schedule CHECK (
        first_hours BETWEEN 1 AND 2160 AND second_hours > first_hours
        AND third_hours > second_hours AND third_hours <= 2160 AND repeat_hours BETWEEN 24 AND 2160
    )
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS email_reminder_state (
    user_id INT UNSIGNED PRIMARY KEY,
    anchor_at DATETIME(3) NOT NULL,
    stage TINYINT UNSIGNED NOT NULL DEFAULT 0,
    deliveries INT UNSIGNED NOT NULL DEFAULT 0,
    last_sent_at DATETIME(3) NULL,
    hidden_until DATETIME(3) NULL,
    KEY idx_email_reminder_anchor (stage,anchor_at,user_id),
    KEY idx_email_reminder_repeat (stage,last_sent_at,user_id),
    CONSTRAINT fk_email_reminder_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT IGNORE INTO email_reminder_state (user_id,anchor_at)
SELECT id,UTC_TIMESTAMP(3) FROM users WHERE email_verified_at IS NULL;

INSERT IGNORE INTO email_reminder_settings (id) VALUES (1);

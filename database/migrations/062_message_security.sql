CREATE TABLE IF NOT EXISTS chat_peer_controls (
    low_id INT UNSIGNED NOT NULL,
    high_id INT UNSIGNED NOT NULL,
    low_blocks BOOLEAN NOT NULL DEFAULT FALSE,
    high_blocks BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY(low_id,high_id),
    KEY idx_chat_blocked_by_high(high_id,high_blocks,low_id),
    FOREIGN KEY(low_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(high_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS chat_send_windows (
    sender_id INT UNSIGNED PRIMARY KEY,
    minute_bucket BIGINT UNSIGNED NOT NULL,
    sent SMALLINT UNSIGNED NOT NULL,
    FOREIGN KEY(sender_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS chat_message_signals (
    message_id INT UNSIGNED PRIMARY KEY,
    sender_id INT UNSIGNED NOT NULL,
    recipient_id INT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL,
    initiated BOOLEAN NOT NULL DEFAULT FALSE,
    exact_hash BINARY(32) NULL,
    similarity_hash VARBINARY(192) NULL,
    flags SMALLINT UNSIGNED NOT NULL,
    event_id BIGINT UNSIGNED NULL UNIQUE,
    evaluated_facts JSON NULL,
    KEY idx_chat_spam_sender(sender_id,created_at,message_id),
    KEY idx_chat_confirmed_template(exact_hash,created_at,message_id),
    KEY idx_chat_spam_pending(event_id,message_id),
    KEY idx_chat_spam_retention(created_at,message_id),
    FOREIGN KEY(message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY(event_id) REFERENCES anti_fraud_events(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS chat_message_reports (
    message_id INT UNSIGNED NOT NULL,
    reporter_id INT UNSIGNED NOT NULL,
    reason VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    event_id BIGINT UNSIGNED NOT NULL UNIQUE,
    PRIMARY KEY(message_id,reporter_id),
    FOREIGN KEY(message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY(reporter_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(event_id) REFERENCES anti_fraud_events(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS chat_security_settings (
    id TINYINT UNSIGNED PRIMARY KEY
) ENGINE=InnoDB;

UPDATE anti_fraud_policy SET version=version+1 WHERE id=1 AND NOT EXISTS (SELECT 1 FROM chat_security_settings WHERE id=1);
INSERT IGNORE INTO chat_security_settings(id) VALUES(1);

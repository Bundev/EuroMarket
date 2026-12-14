CREATE TABLE IF NOT EXISTS anti_fraud_policy (
    id TINYINT UNSIGNED PRIMARY KEY,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    retention_days SMALLINT UNSIGNED NOT NULL DEFAULT 30,
    medium TINYINT UNSIGNED NOT NULL DEFAULT 30,
    high TINYINT UNSIGNED NOT NULL DEFAULT 60,
    critical TINYINT UNSIGNED NOT NULL DEFAULT 80,
    overrides JSON NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS anti_fraud_events (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    dedupe BINARY(32) NOT NULL UNIQUE,
    kind VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    object_type VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    object_id INT UNSIGNED NULL,
    account_id INT UNSIGNED NULL,
    source_hash BINARY(32) NULL,
    subject_hash BINARY(32) NULL,
    title_hash BINARY(32) NULL,
    content_hash BINARY(32) NULL,
    risky_link BOOLEAN NOT NULL DEFAULT FALSE,
    created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    evaluated_at DATETIME(3) NULL,
    policy_version INT UNSIGNED NULL,
    score TINYINT UNSIGNED NULL,
    risk ENUM('low','medium','high','critical') NULL,
    reasons JSON NULL,
    KEY idx_af_pending (evaluated_at,id),
    KEY idx_af_created (created_at,id),
    KEY idx_af_subject (subject_hash,kind,created_at,id),
    KEY idx_af_source (source_hash,kind,created_at,id),
    KEY idx_af_account (account_id,kind,created_at,id),
    KEY idx_af_content (content_hash,kind,created_at,id),
    KEY idx_af_title (title_hash,kind,created_at,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS anti_fraud_cases (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    event_id BIGINT UNSIGNED NOT NULL UNIQUE,
    account_id INT UNSIGNED NULL,
    owner_id INT UNSIGNED NULL,
    status ENUM('open','confirmed','false_positive','closed') NOT NULL DEFAULT 'open',
    review_result ENUM('confirmed','false_positive') NULL,
    resolution_at DATETIME(3) NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    updated_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    KEY idx_af_case_queue (status,id),
    KEY idx_af_case_account (account_id,review_result,resolution_at),
    CONSTRAINT fk_af_case_event FOREIGN KEY(event_id) REFERENCES anti_fraud_events(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS anti_fraud_decisions (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    case_id BIGINT UNSIGNED NOT NULL,
    actor_id INT UNSIGNED NOT NULL,
    action ENUM('assign','note','confirmed','false_positive','closed','open') NOT NULL,
    owner_id INT UNSIGNED NULL,
    note VARCHAR(800) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
    KEY idx_af_case_history (case_id,id),
    CONSTRAINT fk_af_decision_case FOREIGN KEY(case_id) REFERENCES anti_fraud_cases(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT IGNORE INTO anti_fraud_policy(id) VALUES(1);

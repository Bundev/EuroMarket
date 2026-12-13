ALTER TABLE seo_audit_runs
    ADD COLUMN IF NOT EXISTS automation_state VARCHAR(16) CHARACTER SET ascii NULL,
    ADD COLUMN IF NOT EXISTS automation_options JSON NULL,
    ADD COLUMN IF NOT EXISTS automation_planned INT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS automation_checked INT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS automation_started DATETIME(3) NULL,
    ADD COLUMN IF NOT EXISTS automation_finished DATETIME(3) NULL,
    ADD COLUMN IF NOT EXISTS automation_prepared BOOLEAN NOT NULL DEFAULT FALSE,
    ADD INDEX IF NOT EXISTS idx_seo_automation_state (automation_state,id);

CREATE TABLE IF NOT EXISTS seo_audit_urls (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    run_id BIGINT UNSIGNED NOT NULL,
    url_key BINARY(32) NOT NULL,
    path VARCHAR(1100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    category_id INT UNSIGNED NULL,
    country CHAR(2) CHARACTER SET ascii NULL,
    language CHAR(2) CHARACTER SET ascii NULL,
    expected BOOLEAN NOT NULL DEFAULT FALSE,
    seen_in_map SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    status SMALLINT UNSIGNED NULL,
    checked BOOLEAN NOT NULL DEFAULT FALSE,
    skipped VARCHAR(30) CHARACTER SET ascii NULL,
    title_hash BINARY(32) NULL,
    description_hash BINARY(32) NULL,
    result JSON NULL,
    UNIQUE KEY uq_seo_audit_url (run_id,url_key),
    KEY idx_seo_audit_work (run_id,checked,id),
    KEY idx_seo_audit_title (run_id,language,title_hash),
    KEY idx_seo_audit_description (run_id,language,description_hash),
    CONSTRAINT fk_seo_audit_url_run FOREIGN KEY (run_id) REFERENCES seo_audit_runs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_audit_schedule (
    mode VARCHAR(16) CHARACTER SET ascii PRIMARY KEY,
    interval_minutes INT UNSIGNED NOT NULL,
    actor_id INT UNSIGNED NULL,
    next_at DATETIME(3) NULL,
    CONSTRAINT fk_seo_audit_schedule_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO seo_audit_schedule(mode,interval_minutes) VALUES ('quick',1440),('full',10080),('incremental',60);

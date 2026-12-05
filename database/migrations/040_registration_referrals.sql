ALTER TABLE users ADD INDEX IF NOT EXISTS idx_users_created_at (created_at,id);

CREATE TABLE IF NOT EXISTS referral_settings (
    id TINYINT UNSIGNED PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    attribution_days TINYINT UNSIGNED NOT NULL DEFAULT 30,
    referral_days TINYINT UNSIGNED NOT NULL DEFAULT 30,
    minimum_age_days TINYINT UNSIGNED NOT NULL DEFAULT 1,
    require_phone BOOLEAN NOT NULL DEFAULT FALSE,
    require_listing BOOLEAN NOT NULL DEFAULT FALSE,
    require_deal BOOLEAN NOT NULL DEFAULT FALSE,
    invitation_limit INT UNSIGNED NOT NULL DEFAULT 0,
    attribution_started_at DATETIME(3) NOT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    CHECK (id=1),
    CHECK (attribution_days BETWEEN 1 AND 90 AND referral_days BETWEEN 1 AND 90),
    CHECK (minimum_age_days BETWEEN 0 AND 90),
    CHECK (minimum_age_days>0 OR require_phone OR require_listing OR require_deal)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO referral_settings (id,attribution_started_at) VALUES (1,UTC_TIMESTAMP(3));

CREATE TABLE IF NOT EXISTS referral_program_texts (
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    description VARCHAR(600) NOT NULL DEFAULT '',
    rules VARCHAR(2400) NOT NULL DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS referral_codes (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    owner_id INT UNSIGNED NULL,
    code CHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    invitations_used INT UNSIGNED NOT NULL DEFAULT 0,
    burst_since DATETIME(3) NULL,
    burst_count INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_referral_owner (owner_id),
    CONSTRAINT fk_referral_code_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS referral_clicks (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    code_id INT UNSIGNED NOT NULL,
    visitor_hash BINARY(32) NOT NULL,
    clicked_day DATE NOT NULL,
    clicked_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_referral_click_day (code_id,visitor_hash,clicked_day),
    KEY idx_referral_click_age (clicked_day,id),
    KEY idx_referral_click_visitor (visitor_hash,clicked_day),
    CONSTRAINT fk_referral_click_code FOREIGN KEY (code_id) REFERENCES referral_codes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS referral_click_totals (
    code_id INT UNSIGNED NOT NULL,
    day DATE NOT NULL,
    clicks INT UNSIGNED NOT NULL,
    PRIMARY KEY (code_id,day),
    KEY idx_referral_click_total_day (day,code_id),
    CONSTRAINT fk_referral_click_total_code FOREIGN KEY (code_id) REFERENCES referral_codes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS registration_touches (
    visitor_hash BINARY(32) PRIMARY KEY,
    first_touch JSON NULL,
    first_at DATETIME(3) NULL,
    last_touch JSON NULL,
    last_at DATETIME(3) NULL,
    referral_click_id BIGINT UNSIGNED NULL,
    referral_at DATETIME(3) NULL,
    captured_at DATETIME(3) NOT NULL,
    KEY idx_registration_touch_age (captured_at),
    KEY idx_registration_touch_first (first_at),
    KEY idx_registration_touch_last (last_at),
    KEY idx_registration_touch_referral (referral_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS registration_attributions (
    user_id INT UNSIGNED PRIMARY KEY,
    first_source VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    first_touch JSON NULL,
    last_touch JSON NULL,
    campaign VARCHAR(80) NULL,
    visit_id BIGINT UNSIGNED NULL,
    KEY idx_registration_source (first_source,user_id),
    KEY idx_registration_campaign (campaign,user_id),
    KEY idx_registration_visit (visit_id,user_id),
    CONSTRAINT fk_registration_attribution_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS referral_invitations (
    invitee_id INT UNSIGNED PRIMARY KEY,
    inviter_id INT UNSIGNED NULL,
    code_id INT UNSIGNED NOT NULL,
    click_id BIGINT UNSIGNED NULL,
    click_day DATE NULL,
    status ENUM('registered','pending','confirmed','rejected') NOT NULL DEFAULT 'registered',
    review_flag ENUM('burst','repeat_browser') NULL,
    created_at DATETIME(3) NOT NULL,
    review_after DATETIME(3) NOT NULL,
    decided_at DATETIME(3) NULL,
    KEY idx_referral_invitation_code (code_id,created_at,invitee_id),
    KEY idx_referral_invitation_period (created_at,status),
    KEY idx_referral_invitation_review (status,review_flag,review_after),
    KEY idx_referral_invitation_click (click_day,code_id,click_id),
    KEY idx_referral_invitation_click_id (click_id),
    CONSTRAINT fk_referral_invitation_owner FOREIGN KEY (inviter_id) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT fk_referral_invitation_user FOREIGN KEY (invitee_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_referral_invitation_code FOREIGN KEY (code_id) REFERENCES referral_codes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

DELIMITER $$
CREATE TRIGGER IF NOT EXISTS trg_referral_invitation_owner_insert
BEFORE INSERT ON referral_invitations FOR EACH ROW
BEGIN
    IF NEW.inviter_id IS NULL OR NEW.inviter_id=NEW.invitee_id THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Invalid referral parties';
    END IF;
END$$

CREATE TRIGGER IF NOT EXISTS trg_referral_invitation_owner_update
BEFORE UPDATE ON referral_invitations FOR EACH ROW
BEGIN
    IF NEW.invitee_id<>OLD.invitee_id OR NEW.code_id<>OLD.code_id OR NOT (NEW.inviter_id <=> OLD.inviter_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Referral parties are immutable';
    END IF;
END$$
DELIMITER ;

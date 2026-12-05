
CREATE TABLE IF NOT EXISTS countries (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    code CHAR(2) NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    currency CHAR(3) NOT NULL,
    language VARCHAR(10) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cities (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    country_id INT UNSIGNED NOT NULL,
    name VARCHAR(150) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    INDEX idx_country (country_id),

    CONSTRAINT fk_cities_country
        FOREIGN KEY (country_id)
        REFERENCES countries(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS categories (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    parent_id INT UNSIGNED NULL,
    slug VARCHAR(100) NOT NULL UNIQUE,
    name VARCHAR(150) NOT NULL,
    icon VARCHAR(50) NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    CONSTRAINT fk_categories_parent
        FOREIGN KEY (parent_id)
        REFERENCES categories(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS users (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    phone VARCHAR(30) NULL,
    phone_public BOOLEAN NOT NULL DEFAULT FALSE,
    country_id INT UNSIGNED NULL,
    role ENUM('user', 'admin') NOT NULL DEFAULT 'user',
    status ENUM('active', 'blocked') NOT NULL DEFAULT 'active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_users_country
        FOREIGN KEY (country_id)
        REFERENCES countries(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listings (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,

    user_id INT UNSIGNED NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NULL,

    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,

    price DECIMAL(12,2) NOT NULL DEFAULT 0,
    currency CHAR(3) NOT NULL DEFAULT 'EUR',

    status ENUM(
        'draft',
        'active',
        'sold',
        'archived'
    ) NOT NULL DEFAULT 'draft',

    views INT UNSIGNED NOT NULL DEFAULT 0,

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    INDEX idx_user (user_id),
    INDEX idx_category (category_id),
    INDEX idx_country (country_id),
    INDEX idx_status_created (status, created_at),

    CONSTRAINT fk_listings_user
        FOREIGN KEY (user_id) REFERENCES users(id),

    CONSTRAINT fk_listings_category
        FOREIGN KEY (category_id) REFERENCES categories(id),

    CONSTRAINT fk_listings_country
        FOREIGN KEY (country_id) REFERENCES countries(id),

    CONSTRAINT fk_listings_city
        FOREIGN KEY (city_id) REFERENCES cities(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_images (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    listing_id INT UNSIGNED NOT NULL,
    image_path VARCHAR(255) NOT NULL,
    sort_order INT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,

    INDEX idx_listing (listing_id),

    CONSTRAINT fk_listing_images_listing
        FOREIGN KEY (listing_id) REFERENCES listings(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS favorites (
    user_id INT UNSIGNED NOT NULL,
    listing_id INT UNSIGNED NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (user_id, listing_id),
    INDEX idx_favorites_listing (listing_id),

    CONSTRAINT fk_favorites_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_favorites_listing
        FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Также создаётся автоматически хранилищем express-mysql-session.
CREATE TABLE IF NOT EXISTS sessions (
    session_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
    expires INT UNSIGNED NOT NULL,
    data MEDIUMTEXT COLLATE utf8mb4_bin NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS conversations (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    listing_id INT UNSIGNED NULL,
    buyer_id INT UNSIGNED NOT NULL,
    seller_id INT UNSIGNED NOT NULL,
    listing_title VARCHAR(200) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_conversation_buyer_listing (listing_id, buyer_id),
    INDEX idx_conversations_buyer (buyer_id, id),
    INDEX idx_conversations_seller (seller_id, id),
    CONSTRAINT fk_conversations_listing FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE SET NULL,
    CONSTRAINT fk_conversations_buyer FOREIGN KEY (buyer_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_conversations_seller FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT chk_conversation_participants CHECK (buyer_id <> seller_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS messages (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    conversation_id INT UNSIGNED NOT NULL,
    sender_id INT UNSIGNED NOT NULL,
    body VARCHAR(2000) NOT NULL,
    client_key CHAR(36) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    read_at DATETIME(3) NULL,
    UNIQUE KEY uq_message_retry (conversation_id, sender_id, client_key),
    INDEX idx_messages_history (conversation_id, id),
    INDEX idx_messages_unread (conversation_id, read_at, sender_id, id),
    CONSTRAINT fk_messages_conversation FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    CONSTRAINT fk_messages_sender FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT chk_message_body CHECK (CHAR_LENGTH(TRIM(body)) BETWEEN 1 AND 2000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notifications (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    event_key VARCHAR(100) NOT NULL,
    type ENUM('message', 'listing_status') NOT NULL,
    text VARCHAR(500) NOT NULL,
    link VARCHAR(255) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    read_at DATETIME(3) NULL,
    UNIQUE KEY uq_notifications_event (user_id, event_key),
    INDEX idx_notifications_user (user_id, id),
    INDEX idx_notifications_unread (user_id, read_at, id),
    CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

DELIMITER $$
CREATE OR REPLACE TRIGGER trg_message_notification
AFTER INSERT ON messages FOR EACH ROW
BEGIN
    INSERT INTO notifications (user_id, event_key, type, text, link)
    SELECT CASE WHEN NEW.sender_id = c.buyer_id THEN c.seller_id ELSE c.buyer_id END,
           CONCAT('message:', NEW.id), 'message',
           CONCAT('Новое сообщение по объявлению «', c.listing_title, '»'),
           CONCAT('/messages/', c.id)
    FROM conversations c
    WHERE c.id = NEW.conversation_id AND NEW.sender_id IN (c.buyer_id, c.seller_id)
    ON DUPLICATE KEY UPDATE notifications.id = notifications.id;
END$$

CREATE OR REPLACE TRIGGER trg_listing_status_notification
AFTER UPDATE ON listings FOR EACH ROW
BEGIN
    IF OLD.status <> NEW.status AND
       (@euromarket_actor_user_id IS NULL OR @euromarket_actor_user_id <> NEW.user_id) THEN
        INSERT INTO notifications (user_id, event_key, type, text, link)
        VALUES (NEW.user_id, CONCAT('listing-status:', UUID()), 'listing_status',
                CONCAT('Статус объявления «', NEW.title, '» изменён: ', NEW.status),
                CONCAT('/listings/', NEW.id));
    END IF;
END$$
DELIMITER ;

ALTER TABLE users ADD COLUMN IF NOT EXISTS block_reason VARCHAR(500) NULL;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS moderation_locked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS moderation_reason VARCHAR(500) NULL;

CREATE TABLE IF NOT EXISTS reports (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    author_id INT UNSIGNED NULL,
    listing_id INT UNSIGNED NULL,
    reason ENUM('fraud','prohibited','spam','category','other') NOT NULL,
    comment VARCHAR(1000) NOT NULL DEFAULT '',
    status ENUM('open','accepted','rejected') NOT NULL DEFAULT 'open',
    open_marker TINYINT GENERATED ALWAYS AS (IF(status = 'open', 1, NULL)) PERSISTENT,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    reviewed_at DATETIME(3) NULL,
    reviewer_id INT UNSIGNED NULL,
    review_reason VARCHAR(500) NULL,
    UNIQUE KEY uq_reports_open (author_id, listing_id, open_marker),
    INDEX idx_reports_status (status, id),
    CONSTRAINT fk_reports_author FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT fk_reports_listing FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE SET NULL,
    CONSTRAINT fk_reports_reviewer FOREIGN KEY (reviewer_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS admin_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    admin_id INT UNSIGNED NULL,
    admin_name VARCHAR(100) NOT NULL,
    action_key CHAR(36) NOT NULL UNIQUE,
    action VARCHAR(50) NOT NULL,
    target_id INT UNSIGNED NOT NULL,
    reason VARCHAR(500) NOT NULL,
    before_state TEXT NOT NULL,
    after_state TEXT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_admin_logs_admin (admin_id, id),
    CONSTRAINT fk_admin_logs_user FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

DELIMITER $$
CREATE OR REPLACE TRIGGER trg_listing_moderation_guard
BEFORE UPDATE ON listings FOR EACH ROW
BEGIN
    DECLARE seller_status VARCHAR(20);
    IF NEW.status = 'active' AND (OLD.moderation_locked = 1 OR NEW.moderation_locked = 1) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Publication restricted by moderation';
    END IF;
    IF NEW.status = 'active' THEN
        SELECT status INTO seller_status FROM users WHERE id = NEW.user_id FOR UPDATE;
        IF seller_status <> 'active' THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Seller account is not active';
        END IF;
    END IF;
END$$

CREATE OR REPLACE TRIGGER trg_listing_status_notification
AFTER UPDATE ON listings FOR EACH ROW
BEGIN
    IF (OLD.status <> NEW.status OR OLD.moderation_locked <> NEW.moderation_locked)
       AND (@euromarket_actor_user_id IS NULL OR @euromarket_actor_user_id <> NEW.user_id) THEN
        INSERT INTO notifications (user_id, event_key, type, text, link)
        VALUES (NEW.user_id, CONCAT('listing-status:', UUID()), 'listing_status',
            LEFT(CONCAT('Объявление «', NEW.title, '»: ', NEW.status,
                CASE WHEN NEW.moderation_locked = 1 THEN CONCAT('. Ограничение публикации: ', COALESCE(NEW.moderation_reason, 'Модерация'))
                     WHEN OLD.moderation_locked = 1 THEN '. Ограничение публикации снято' ELSE '' END), 500),
            CONCAT('/listings/', NEW.id));
    END IF;
END$$
DELIMITER ;

-- Shared atomic authentication budgets. Apply explicitly before enabling mariadb mode.
CREATE TABLE IF NOT EXISTS auth_rate_limits (
    key_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    state_json JSON NOT NULL,
    expires_at BIGINT UNSIGNED NOT NULL,
    INDEX idx_auth_rate_expiry (expires_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS deals (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    listing_id INT UNSIGNED NOT NULL,
    buyer_id INT UNSIGNED NOT NULL,
    seller_id INT UNSIGNED NOT NULL,
    price DECIMAL(12,2) NOT NULL,
    currency CHAR(3) NOT NULL,
    status ENUM('requested','accepted','declined','cancelled','completed') NOT NULL DEFAULT 'requested',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    buyer_confirmed_at DATETIME(3) NULL,
    seller_confirmed_at DATETIME(3) NULL,
    completed_at DATETIME(3) NULL,
    open_buyer_id INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN status IN ('requested','accepted') THEN buyer_id END) PERSISTENT,
    reserved_listing_id INT UNSIGNED GENERATED ALWAYS AS (CASE WHEN status IN ('accepted','completed') THEN listing_id END) PERSISTENT,
    UNIQUE KEY uq_deal_open_buyer (listing_id, open_buyer_id),
    UNIQUE KEY uq_deal_reserved_listing (reserved_listing_id),
    KEY idx_deal_buyer (buyer_id, id),
    KEY idx_deal_seller (seller_id, id),
    CONSTRAINT fk_deal_listing FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE RESTRICT,
    CONSTRAINT fk_deal_buyer FOREIGN KEY (buyer_id) REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT fk_deal_seller FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT chk_deal_parties CHECK (buyer_id <> seller_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


CREATE TABLE IF NOT EXISTS reviews (
    deal_id INT UNSIGNED NOT NULL PRIMARY KEY,
    rating TINYINT UNSIGNED NOT NULL,
    comment VARCHAR(1500) NOT NULL DEFAULT '',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NULL,
    hidden_at DATETIME(3) NULL,
    moderation_status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
    moderation_reason VARCHAR(500) NULL,
    moderation_version INT UNSIGNED NOT NULL DEFAULT 0,
    INDEX idx_review_moderation (moderation_status,created_at,deal_id),
    CONSTRAINT fk_reviews_deal FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE RESTRICT,
    CONSTRAINT chk_reviews_rating CHECK (rating BETWEEN 1 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS review_reports (
    deal_id INT UNSIGNED NOT NULL,
    reporter_id INT UNSIGNED NOT NULL,
    reason VARCHAR(500) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    resolved_at DATETIME(3) NULL,
    PRIMARY KEY (deal_id, reporter_id),
    INDEX idx_review_reports_open (resolved_at, deal_id),
    CONSTRAINT fk_review_reports_review FOREIGN KEY (deal_id) REFERENCES reviews(deal_id) ON DELETE RESTRICT,
    CONSTRAINT fk_review_reports_reporter FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE notifications
    MODIFY COLUMN type ENUM('message', 'listing_status', 'review', 'deal') NOT NULL;

ALTER TABLE deals
    ADD COLUMN IF NOT EXISTS purchase_request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD UNIQUE INDEX IF NOT EXISTS uq_deal_purchase_request (buyer_id, listing_id, purchase_request_key),
    ADD INDEX IF NOT EXISTS idx_deal_seller_status (seller_id, status);

-- Preserve all existing status values and published listings.
ALTER TABLE listings MODIFY status ENUM('draft','active','sold','archived','pending_review','rejected') NOT NULL DEFAULT 'draft';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS review_version INT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS review_submitted_at DATETIME(3) NULL;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS review_reason VARCHAR(500) NULL;
ALTER TABLE listings ADD INDEX IF NOT EXISTS idx_listing_review_queue (status, review_submitted_at, id);
ALTER TABLE listing_images ADD INDEX IF NOT EXISTS idx_listing_image_path (image_path);

DELIMITER $$
CREATE OR REPLACE TRIGGER trg_listing_moderation_guard
BEFORE UPDATE ON listings FOR EACH ROW
BEGIN
    DECLARE seller_status VARCHAR(20);
    IF NEW.status = 'active' THEN
        IF OLD.moderation_locked = 1 OR NEW.moderation_locked = 1 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Publication restricted by moderation';
        END IF;
        SELECT status INTO seller_status FROM users WHERE id = NEW.user_id FOR UPDATE;
        IF seller_status <> 'active' THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Seller account is not active';
        END IF;
        IF OLD.status <> 'active' AND (
            OLD.status <> 'pending_review' OR NEW.review_version <> OLD.review_version OR
            NOT EXISTS (SELECT 1 FROM users WHERE id=@euromarket_actor_user_id AND role='admin' AND status='active')
        ) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Publication requires moderation approval';
        END IF;
    END IF;
END$$

CREATE OR REPLACE TRIGGER trg_listing_status_notification
AFTER UPDATE ON listings FOR EACH ROW
BEGIN
    IF OLD.status = 'pending_review' AND NEW.status IN ('active','rejected') THEN
        INSERT INTO notifications (user_id, event_key, type, text, link)
        VALUES (NEW.user_id, CONCAT('listing-review:', NEW.id, ':', NEW.review_version), 'listing_status',
            LEFT(CASE WHEN NEW.status = 'active' THEN CONCAT('Объявление «', NEW.title, '» одобрено и опубликовано.')
                      ELSE CONCAT('Объявление №', NEW.id, ' отклонено. Причина: ', COALESCE(NEW.review_reason, 'Модерация')) END, 500),
            CONCAT('/listings/', NEW.id))
        ON DUPLICATE KEY UPDATE notifications.id = notifications.id;
    ELSEIF (OLD.status <> NEW.status OR OLD.moderation_locked <> NEW.moderation_locked)
       AND (@euromarket_actor_user_id IS NULL OR @euromarket_actor_user_id <> NEW.user_id) THEN
        INSERT INTO notifications (user_id, event_key, type, text, link)
        VALUES (NEW.user_id, CONCAT('listing-status:', UUID()), 'listing_status',
            LEFT(CONCAT('Объявление «', NEW.title, '»: ', NEW.status,
                CASE WHEN NEW.moderation_locked = 1 THEN CONCAT('. Ограничение публикации: ', COALESCE(NEW.moderation_reason, 'Модерация'))
                     WHEN OLD.moderation_locked = 1 THEN '. Ограничение публикации снято' ELSE '' END), 500),
            CONCAT('/listings/', NEW.id));
    END IF;
END$$
DELIMITER ;

CREATE TABLE IF NOT EXISTS deal_events (
    deal_id INT UNSIGNED NOT NULL,
    event_type ENUM('accepted','declined','cancelled') NOT NULL,
    occurred_at DATETIME(3) NOT NULL,
    PRIMARY KEY (deal_id, event_type),
    CONSTRAINT fk_deal_event_deal FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

DELIMITER $$
CREATE OR REPLACE TRIGGER trg_deal_status_event
AFTER UPDATE ON deals FOR EACH ROW
BEGIN
    IF OLD.status <> NEW.status AND NEW.status IN ('accepted','declined','cancelled') THEN
        INSERT INTO deal_events (deal_id, event_type, occurred_at)
        VALUES (NEW.id, NEW.status, CURRENT_TIMESTAMP(3));
    END IF;
END$$
DELIMITER ;

CREATE TABLE IF NOT EXISTS deal_disputes (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    deal_id INT UNSIGNED NOT NULL,
    opened_by INT UNSIGNED NOT NULL,
    reason ENUM('not_delivered','not_as_described','payment','other') NOT NULL,
    status ENUM('open','info_requested','resolved','rejected') NOT NULL DEFAULT 'open',
    opening_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    open_deal_id INT UNSIGNED GENERATED ALWAYS AS
        (CASE WHEN status IN ('open','info_requested') THEN deal_id END) PERSISTENT,
    UNIQUE KEY uq_dispute_open_deal (open_deal_id),
    UNIQUE KEY uq_dispute_opening (deal_id, opened_by, opening_key),
    KEY idx_dispute_deal (deal_id, id),
    KEY idx_dispute_status (status, id),
    CONSTRAINT fk_dispute_deal FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE RESTRICT,
    CONSTRAINT fk_dispute_opener FOREIGN KEY (opened_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS deal_dispute_entries (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    dispute_id INT UNSIGNED NOT NULL,
    actor_id INT UNSIGNED NOT NULL,
    request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    action ENUM('opened','reply','request_info','resolve','reject') NOT NULL,
    body VARCHAR(2000) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_dispute_entry_request (dispute_id, actor_id, request_key),
    KEY idx_dispute_entry_history (dispute_id, id),
    CONSTRAINT fk_dispute_entry_dispute FOREIGN KEY (dispute_id) REFERENCES deal_disputes(id) ON DELETE RESTRICT,
    CONSTRAINT fk_dispute_entry_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS deal_dispute_images (
    dispute_id INT UNSIGNED NOT NULL,
    position TINYINT UNSIGNED NOT NULL,
    image_data MEDIUMBLOB NOT NULL,
    PRIMARY KEY (dispute_id, position),
    CONSTRAINT chk_dispute_image_position CHECK (position BETWEEN 1 AND 5),
    CONSTRAINT chk_dispute_image_size CHECK (OCTET_LENGTH(image_data) BETWEEN 1 AND 3145728),
    CONSTRAINT fk_dispute_image_dispute FOREIGN KEY (dispute_id) REFERENCES deal_disputes(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_followed_sellers BOOLEAN NOT NULL DEFAULT TRUE;
-- Existing listings have no complete publication history. Only new rows are eligible.
ALTER TABLE listings ADD COLUMN IF NOT EXISTS subscription_announcement_pending BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE listings ALTER COLUMN subscription_announcement_pending SET DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS seller_follows (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    seller_id INT UNSIGNED NOT NULL,
    follower_id INT UNSIGNED NOT NULL,
    UNIQUE KEY uq_seller_follower (seller_id, follower_id),
    KEY idx_seller_follow_batch (seller_id, id),
    KEY idx_follower_sellers (follower_id, id),
    CONSTRAINT chk_seller_follower CHECK (seller_id <> follower_id),
    CONSTRAINT fk_follow_seller FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_follow_follower FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seller_publication_jobs (
    listing_id INT UNSIGNED NOT NULL PRIMARY KEY,
    review_version INT UNSIGNED NOT NULL,
    last_follow_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
    max_follow_id BIGINT UNSIGNED NOT NULL,
    finished_at DATETIME(3) NULL,
    KEY idx_publication_jobs_pending (finished_at, listing_id),
    CONSTRAINT fk_publication_job_listing FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS saved_searches (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    name VARCHAR(100) NOT NULL,
    query_text VARCHAR(100) NOT NULL,
    country_id INT UNSIGNED NULL,
    city_id INT UNSIGNED NULL,
    category_id INT UNSIGNED NULL,
    min_price DECIMAL(12,2) NULL,
    max_price DECIMAL(12,2) NULL,
    currency CHAR(3) NULL,
    notify BOOLEAN NOT NULL DEFAULT TRUE,
    criteria_key BINARY(32) NOT NULL,
    UNIQUE KEY uq_saved_search_criteria (user_id, criteria_key),
    KEY idx_saved_search_owner (user_id, id),
    CONSTRAINT fk_saved_search_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_saved_search_country FOREIGN KEY (country_id) REFERENCES countries(id) ON DELETE CASCADE,
    CONSTRAINT fk_saved_search_city FOREIGN KEY (city_id) REFERENCES cities(id) ON DELETE CASCADE,
    CONSTRAINT fk_saved_search_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE seller_publication_jobs
    ADD COLUMN IF NOT EXISTS last_search_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS max_search_id BIGINT UNSIGNED NOT NULL DEFAULT 0;

ALTER TABLE users ADD COLUMN IF NOT EXISTS save_listing_history BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS recently_viewed (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    listing_id INT UNSIGNED NOT NULL,
    UNIQUE KEY uq_recently_viewed_listing (user_id, listing_id),
    KEY idx_recently_viewed_order (user_id, id),
    CONSTRAINT fk_recently_viewed_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_recently_viewed_listing FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


ALTER TABLE listings ADD COLUMN IF NOT EXISTS item_condition VARCHAR(80) NULL;
ALTER TABLE favorites ADD COLUMN IF NOT EXISTS notify_price_drop BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS listing_price_history (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    listing_id INT UNSIGNED NOT NULL,
    price DECIMAL(12,2) NOT NULL,
    currency CHAR(3) NOT NULL,
    is_drop BOOLEAN NOT NULL DEFAULT FALSE,
    published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_listing_price_history (listing_id,id),
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

DELIMITER $$
CREATE OR REPLACE TRIGGER trg_listing_price_history AFTER UPDATE ON listings FOR EACH ROW
BEGIN
    DECLARE last_price DECIMAL(12,2) DEFAULT NULL;
    DECLARE last_currency CHAR(3) DEFAULT NULL;
    IF (OLD.status='active' AND NEW.status<>'active')
       OR (NEW.status='active' AND (OLD.status<>'active' OR OLD.price<>NEW.price OR OLD.currency<>NEW.currency)) THEN
        SET last_price = (SELECT h.price FROM listing_price_history h WHERE h.listing_id=NEW.id ORDER BY h.id DESC LIMIT 1);
        SET last_currency = (SELECT h.currency FROM listing_price_history h WHERE h.listing_id=NEW.id ORDER BY h.id DESC LIMIT 1);
        IF last_price IS NULL AND OLD.status='active' AND OLD.moderation_locked=0 THEN
            INSERT INTO listing_price_history (listing_id,price,currency) VALUES (OLD.id,OLD.price,OLD.currency);
            SET last_price = OLD.price;
            SET last_currency = OLD.currency;
        END IF;
        IF NEW.status='active' AND NEW.moderation_locked=0
           AND (last_price IS NULL OR last_price<>NEW.price OR CAST(last_currency AS BINARY)<>CAST(NEW.currency AS BINARY)) THEN
            INSERT INTO listing_price_history (listing_id,price,currency,is_drop)
            VALUES (NEW.id,NEW.price,NEW.currency,COALESCE(CAST(last_currency AS BINARY)=CAST(NEW.currency AS BINARY) AND NEW.price<last_price,FALSE));
            IF CAST(last_currency AS BINARY)=CAST(NEW.currency AS BINARY) AND NEW.price<last_price THEN
                INSERT INTO notifications (user_id,event_key,type,text,link)
                SELECT f.user_id,CONCAT('price-drop:',NEW.id,':',NEW.review_version),'listing_status',
                       CONCAT('Цена снижена: «',NEW.title,'» · ',NEW.price,' ',NEW.currency),
                       CONCAT('/listings/',NEW.id)
                FROM favorites f JOIN users u ON u.id=f.user_id AND u.status='active'
                WHERE f.listing_id=NEW.id AND f.notify_price_drop=1 AND f.user_id<>NEW.user_id
                ON DUPLICATE KEY UPDATE notifications.id=notifications.id;
            END IF;
        END IF;
    END IF;
END$$
DELIMITER ;


ALTER TABLE listings ADD COLUMN IF NOT EXISTS bargaining_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS price_negotiations (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    listing_id INT UNSIGNED NOT NULL,
    buyer_id INT UNSIGNED NOT NULL,
    seller_id INT UNSIGNED NOT NULL,
    listing_title VARCHAR(200) NOT NULL,
    listed_price DECIMAL(12,2) NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    currency CHAR(3) NOT NULL,
    listing_version INT UNSIGNED NOT NULL,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    last_actor_id INT UNSIGNED NOT NULL,
    status ENUM('open','accepted','declined','expired','converted') NOT NULL DEFAULT 'open',
    request_key CHAR(36) NOT NULL,
    deal_id INT UNSIGNED NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    active_buyer_id INT UNSIGNED AS (CASE WHEN status IN ('open','accepted') THEN buyer_id END) PERSISTENT,
    UNIQUE KEY uq_negotiation_active (listing_id,active_buyer_id),
    UNIQUE KEY uq_negotiation_request (listing_id,buyer_id,request_key),
    KEY idx_negotiation_buyer (buyer_id,id),
    KEY idx_negotiation_seller (seller_id,id),
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE,
    FOREIGN KEY (buyer_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS price_negotiation_events (
    negotiation_id INT UNSIGNED NOT NULL,
    version INT UNSIGNED NOT NULL,
    actor_id INT UNSIGNED NOT NULL,
    action ENUM('offered','countered','accepted','declined','converted') NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (negotiation_id,version),
    FOREIGN KEY (negotiation_id) REFERENCES price_negotiations(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at DATETIME(3) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS verified_phone VARCHAR(30)
    AS (CASE WHEN phone_verified_at IS NOT NULL THEN phone ELSE NULL END) PERSISTENT;
ALTER TABLE users ADD UNIQUE INDEX IF NOT EXISTS uq_verified_phone (verified_phone);
ALTER TABLE deals ADD INDEX IF NOT EXISTS idx_deals_seller_completed (seller_id,status);

CREATE TABLE IF NOT EXISTS phone_verifications (
    user_id INT UNSIGNED PRIMARY KEY,
    phone VARCHAR(30) NOT NULL,
    nonce CHAR(36) NOT NULL,
    code_hash BINARY(32) NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    delivered BOOLEAN NOT NULL DEFAULT FALSE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seller_reports (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    author_id INT UNSIGNED NOT NULL,
    seller_id INT UNSIGNED NOT NULL,
    reason ENUM('fraud','harassment','impersonation','other') NOT NULL,
    comment VARCHAR(1000) NOT NULL,
    status ENUM('open','accepted','dismissed') NOT NULL DEFAULT 'open',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    reviewed_at DATETIME(3) NULL,
    reviewer_id INT UNSIGNED NULL,
    open_seller_id INT UNSIGNED AS (CASE WHEN status='open' THEN seller_id END) PERSISTENT,
    UNIQUE KEY uq_seller_report_open (author_id,open_seller_id),
    KEY idx_seller_reports_queue (status,id),
    KEY idx_seller_reports_author (author_id,seller_id,created_at),
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (reviewer_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

DELIMITER $$
CREATE OR REPLACE TRIGGER trg_user_phone_verification_reset
BEFORE UPDATE ON users FOR EACH ROW
BEGIN
    IF NOT (BINARY OLD.phone <=> BINARY NEW.phone) THEN
        SET NEW.phone_verified_at = NULL;
    END IF;
END$$

CREATE OR REPLACE TRIGGER trg_user_phone_challenge_reset
AFTER UPDATE ON users FOR EACH ROW
BEGIN
    IF NOT (BINARY OLD.phone <=> BINARY NEW.phone) THEN
        DELETE FROM phone_verifications WHERE user_id=NEW.id;
    END IF;
END$$
DELIMITER ;


CREATE TABLE IF NOT EXISTS listing_attributes (
    listing_id INT UNSIGNED NOT NULL,
    field_key VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    text_value VARCHAR(100) NULL,
    number_value DECIMAL(12,2) NULL,
    PRIMARY KEY (listing_id,field_key),
    KEY idx_attribute_text (field_key,text_value,listing_id),
    KEY idx_attribute_number (field_key,number_value,listing_id),
    CHECK ((text_value IS NULL) <> (number_value IS NULL)),
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


ALTER TABLE saved_searches ADD COLUMN IF NOT EXISTS attribute_query TEXT NULL;
ALTER TABLE saved_searches ADD COLUMN IF NOT EXISTS sort_order VARCHAR(16) NOT NULL DEFAULT 'newest';


ALTER TABLE listings ADD COLUMN IF NOT EXISTS published_at DATETIME(3) NULL;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS expires_at DATETIME(3) NULL;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS expired_at DATETIME(3) NULL;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS bumped_at DATETIME(3) NULL;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS approved_version INT UNSIGNED NULL;
ALTER TABLE listings ADD INDEX IF NOT EXISTS idx_listing_expiry (status,expires_at,id);

CREATE TABLE IF NOT EXISTS listing_lifecycle_requests (
    user_id INT UNSIGNED NOT NULL,
    request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    fingerprint BINARY(32) NOT NULL,
    result JSON NULL,
    created_at DATETIME(3) NOT NULL DEFAULT UTC_TIMESTAMP(3),
    PRIMARY KEY (user_id,request_key),
    KEY idx_lifecycle_request_age (created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

DELIMITER $$
CREATE OR REPLACE TRIGGER trg_listing_moderation_guard
BEFORE UPDATE ON listings FOR EACH ROW
BEGIN
    DECLARE seller_status VARCHAR(20);
    IF NEW.status = 'active' THEN
        IF OLD.moderation_locked = 1 OR NEW.moderation_locked = 1 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Publication restricted by moderation';
        END IF;
        SELECT status INTO seller_status FROM users WHERE id = NEW.user_id FOR UPDATE;
        IF seller_status <> 'active' THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Seller account is not active';
        END IF;
        IF OLD.status <> 'active' THEN
            IF OLD.status = 'pending_review' AND NEW.review_version = OLD.review_version
               AND EXISTS (SELECT 1 FROM users WHERE id=@euromarket_actor_user_id AND role='admin' AND status='active') THEN
                SET NEW.approved_version = NEW.review_version;
                IF OLD.published_at IS NULL THEN
                    SET NEW.published_at = UTC_TIMESTAMP(3);
                    SET NEW.expires_at = COALESCE(NEW.expires_at, UTC_TIMESTAMP(3) + INTERVAL 30 DAY);
                END IF;
                SET NEW.expired_at = NULL;
            ELSEIF NOT (OLD.status = 'archived' AND OLD.expired_at IS NOT NULL
                AND OLD.approved_version IS NOT NULL AND OLD.approved_version = OLD.review_version
                AND NEW.review_version = OLD.review_version AND NEW.user_id = OLD.user_id
                AND COALESCE(@euromarket_actor_user_id = OLD.user_id, FALSE)
                AND COALESCE(NEW.expires_at > UTC_TIMESTAMP(3), FALSE)) THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Publication requires moderation approval';
            END IF;
        END IF;
    END IF;
END$$
DELIMITER ;
CREATE TABLE IF NOT EXISTS delivery_carriers (
    id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_universal BOOLEAN NOT NULL DEFAULT FALSE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delivery_carrier_origins (
    carrier_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    country_code CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    supports_international BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (carrier_id,country_code),
    INDEX idx_delivery_origin (country_code,is_active),
    FOREIGN KEY (carrier_id) REFERENCES delivery_carriers(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_delivery (
    listing_id INT UNSIGNED NOT NULL,
    method ENUM('pickup','city','domestic','international') NOT NULL,
    price_type ENUM('free','fixed','negotiable') NOT NULL,
    amount DECIMAL(12,2) NULL,
    estimate VARCHAR(80) NOT NULL DEFAULT '',
    terms VARCHAR(500) NOT NULL DEFAULT '',
    PRIMARY KEY (listing_id,method),
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE,
    CONSTRAINT chk_delivery_amount CHECK (
        (price_type='fixed' AND amount IS NOT NULL AND amount>=0) OR
        (price_type<>'fixed' AND amount IS NULL)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_delivery_carriers (
    listing_id INT UNSIGNED NOT NULL,
    method ENUM('pickup','city','domestic','international') NOT NULL,
    carrier_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (listing_id,method,carrier_id),
    FOREIGN KEY (listing_id,method) REFERENCES listing_delivery(listing_id,method) ON DELETE CASCADE,
    FOREIGN KEY (carrier_id) REFERENCES delivery_carriers(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Suggested choices only. International origin coverage is enabled after verification.
INSERT INTO delivery_carriers(id,name,is_universal) VALUES
    ('nova-poshta','Нова пошта',0),('ukrposhta','Укрпошта',0),('meest','Meest',0),
    ('dhl','DHL',0),('hermes','Hermes',0),('dpd','DPD',0),('gls','GLS',0),
    ('inpost','InPost',0),('orlen-paczka','ORLEN Paczka',0),('colissimo','Colissimo',0),
    ('chronopost','Chronopost',0),('mondial-relay','Mondial Relay',0),
    ('other','Другая служба',1),('by-arrangement','По договорённости',1)
ON DUPLICATE KEY UPDATE id=VALUES(id);

INSERT INTO delivery_carrier_origins(carrier_id,country_code) VALUES
    ('nova-poshta','UA'),('ukrposhta','UA'),('meest','UA'),
    ('dhl','DE'),('hermes','DE'),('dpd','DE'),('gls','DE'),
    ('inpost','PL'),('dpd','PL'),('dhl','PL'),('orlen-paczka','PL'),
    ('colissimo','FR'),('chronopost','FR'),('mondial-relay','FR'),('dpd','FR')
ON DUPLICATE KEY UPDATE carrier_id=VALUES(carrier_id);

ALTER TABLE delivery_carriers
    ADD COLUMN IF NOT EXISTS custom_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin
        AS (COALESCE(custom_code,id)) PERSISTENT,
    ADD COLUMN IF NOT EXISTS logo_file VARCHAR(43) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS version INT UNSIGNED NOT NULL DEFAULT 0,
    ADD UNIQUE INDEX IF NOT EXISTS uq_delivery_carrier_code (code),
    ADD UNIQUE INDEX IF NOT EXISTS uq_delivery_logo (logo_file),
    ADD INDEX IF NOT EXISTS idx_delivery_carrier_status (is_active,name,id);

ALTER TABLE categories
    ADD COLUMN IF NOT EXISTS description VARCHAR(1000) NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS sort_order INT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS system_key VARCHAR(100) NULL,
    ADD COLUMN IF NOT EXISTS version INT UNSIGNED NOT NULL DEFAULT 0,
    ADD UNIQUE INDEX IF NOT EXISTS uq_category_system_key (system_key),
    ADD INDEX IF NOT EXISTS idx_category_navigation (parent_id,is_active,sort_order,id);

CREATE TABLE IF NOT EXISTS category_aliases (
    slug VARCHAR(100) NOT NULL PRIMARY KEY,
    category_id INT UNSIGNED NOT NULL,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO categories(slug,name,icon)
SELECT seed.slug,seed.name,seed.icon FROM (
    SELECT 'vehicles' AS slug,'Транспорт' AS name,'🚗' AS icon
    UNION ALL
    SELECT 'real-estate','Недвижимость','🏠'
    UNION ALL
    SELECT 'jobs','Работа','💼'
    UNION ALL
    SELECT 'electronics','Электроника','📱'
    UNION ALL
    SELECT 'home-garden','Дом и сад','🛋️'
    UNION ALL
    SELECT 'fashion','Одежда и мода','👕'
    UNION ALL
    SELECT 'services','Услуги','🔧'
    UNION ALL
    SELECT 'kids','Детские товары','🧸'
    UNION ALL
    SELECT 'sports-hobbies','Спорт и хобби','⚽'
    UNION ALL
    SELECT 'animals','Животные','🐾'
    UNION ALL
    SELECT 'business-equipment','Бизнес и оборудование','🏭'
    UNION ALL
    SELECT 'other-goods','Другие товары','📦'
) seed LEFT JOIN category_aliases a ON a.slug=seed.slug
WHERE a.slug IS NULL
ON DUPLICATE KEY UPDATE slug=categories.slug;

-- The two legacy default labels overlap with their more specific catalogue entries.
UPDATE categories SET name='Транспорт' WHERE slug='vehicles' AND BINARY name='Автомобили' AND version=0;
UPDATE categories SET name='Одежда и мода' WHERE slug='fashion' AND BINARY name='Одежда' AND version=0;
UPDATE categories SET system_key=slug
WHERE system_key IS NULL AND slug IN ('vehicles','electronics','real-estate','services');

INSERT INTO categories(parent_id,slug,name)
SELECT root.id,seed.slug,seed.name FROM (
    SELECT 'vehicles' AS root_slug,'cars' AS slug,'Автомобили' AS name
    UNION ALL
    SELECT 'vehicles','auto-parts','Автозапчасти'
    UNION ALL
    SELECT 'vehicles','motorcycles','Мотоциклы и скутеры'
    UNION ALL
    SELECT 'real-estate','residential','Жилая недвижимость'
    UNION ALL
    SELECT 'real-estate','commercial-property','Коммерческая недвижимость'
    UNION ALL
    SELECT 'real-estate','land','Земельные участки'
    UNION ALL
    SELECT 'jobs','job-vacancies','Вакансии'
    UNION ALL
    SELECT 'jobs','job-seekers','Резюме'
    UNION ALL
    SELECT 'electronics','phones','Телефоны'
    UNION ALL
    SELECT 'electronics','computers','Компьютеры'
    UNION ALL
    SELECT 'electronics','tv-audio','ТВ и аудио'
    UNION ALL
    SELECT 'home-garden','furniture','Мебель'
    UNION ALL
    SELECT 'home-garden','garden','Сад и дача'
    UNION ALL
    SELECT 'home-garden','appliances','Бытовая техника'
    UNION ALL
    SELECT 'fashion','clothing','Одежда'
    UNION ALL
    SELECT 'fashion','footwear','Обувь'
    UNION ALL
    SELECT 'fashion','fashion-accessories','Аксессуары'
    UNION ALL
    SELECT 'services','repair-services','Ремонт'
    UNION ALL
    SELECT 'services','education-services','Обучение'
    UNION ALL
    SELECT 'services','household-services','Бытовые услуги'
    UNION ALL
    SELECT 'kids','baby-transport','Коляски и автокресла'
    UNION ALL
    SELECT 'kids','kids-clothing','Детская одежда и обувь'
    UNION ALL
    SELECT 'kids','toys','Игрушки'
    UNION ALL
    SELECT 'sports-hobbies','sporting-goods','Спортивные товары'
    UNION ALL
    SELECT 'sports-hobbies','hobbies','Хобби'
    UNION ALL
    SELECT 'animals','pet-supplies','Товары для животных'
    UNION ALL
    SELECT 'animals','aquarium-supplies','Аквариумы и оборудование'
    UNION ALL
    SELECT 'business-equipment','commercial-equipment','Торговое оборудование'
    UNION ALL
    SELECT 'business-equipment','workshop-equipment','Оборудование для мастерских'
    UNION ALL
    SELECT 'other-goods','media-books','Книги и медиа'
    UNION ALL
    SELECT 'other-goods','stationery','Канцелярия'
    UNION ALL
    SELECT 'other-goods','miscellaneous','Разное'
) seed
LEFT JOIN category_aliases root_alias ON root_alias.slug=seed.root_slug
JOIN categories root ON root.slug=seed.root_slug OR root_alias.category_id=root.id
LEFT JOIN category_aliases a ON a.slug=seed.slug
WHERE a.slug IS NULL AND NOT EXISTS (
    SELECT 1 FROM categories sibling WHERE sibling.parent_id=root.id AND sibling.name=seed.name
)
ON DUPLICATE KEY UPDATE slug=categories.slug;

INSERT INTO categories(parent_id,slug,name)
SELECT MIN(branch.id),seed.slug,seed.name FROM (
    SELECT 'vehicles' AS root_slug,'cars' AS branch_slug,'Автомобили' AS branch_name,'passenger-cars' AS slug,'Легковые автомобили' AS name
    UNION ALL
    SELECT 'vehicles','cars','Автомобили','commercial-vehicles','Коммерческие автомобили'
    UNION ALL
    SELECT 'vehicles','auto-parts','Автозапчасти','tyres-wheels','Шины и диски'
    UNION ALL
    SELECT 'vehicles','auto-parts','Автозапчасти','car-accessories','Автоаксессуары'
    UNION ALL
    SELECT 'real-estate','residential','Жилая недвижимость','apartments','Квартиры'
    UNION ALL
    SELECT 'real-estate','residential','Жилая недвижимость','houses','Дома'
    UNION ALL
    SELECT 'real-estate','residential','Жилая недвижимость','rooms','Комнаты'
    UNION ALL
    SELECT 'real-estate','commercial-property','Коммерческая недвижимость','offices','Офисы'
    UNION ALL
    SELECT 'real-estate','commercial-property','Коммерческая недвижимость','garages','Гаражи'
    UNION ALL
    SELECT 'jobs','job-vacancies','Вакансии','jobs-it','ИТ и связь'
    UNION ALL
    SELECT 'jobs','job-vacancies','Вакансии','jobs-logistics','Логистика'
    UNION ALL
    SELECT 'jobs','job-vacancies','Вакансии','jobs-sales','Продажи'
    UNION ALL
    SELECT 'electronics','phones','Телефоны','smartphones','Смартфоны'
    UNION ALL
    SELECT 'electronics','phones','Телефоны','phone-accessories','Аксессуары для телефонов'
    UNION ALL
    SELECT 'electronics','computers','Компьютеры','laptops','Ноутбуки'
    UNION ALL
    SELECT 'electronics','computers','Компьютеры','desktops','Настольные компьютеры'
    UNION ALL
    SELECT 'electronics','computers','Компьютеры','pc-components','Комплектующие'
    UNION ALL
    SELECT 'electronics','tv-audio','ТВ и аудио','televisions','Телевизоры'
    UNION ALL
    SELECT 'electronics','tv-audio','ТВ и аудио','headphones','Наушники'
    UNION ALL
    SELECT 'home-garden','furniture','Мебель','sofas','Диваны'
    UNION ALL
    SELECT 'home-garden','furniture','Мебель','tables','Столы'
    UNION ALL
    SELECT 'home-garden','furniture','Мебель','wardrobes','Шкафы'
    UNION ALL
    SELECT 'home-garden','garden','Сад и дача','garden-tools','Садовый инструмент'
    UNION ALL
    SELECT 'home-garden','garden','Сад и дача','garden-furniture','Садовая мебель'
    UNION ALL
    SELECT 'fashion','clothing','Одежда','women-clothing','Женская одежда'
    UNION ALL
    SELECT 'fashion','clothing','Одежда','men-clothing','Мужская одежда'
    UNION ALL
    SELECT 'fashion','footwear','Обувь','sneakers','Кроссовки'
    UNION ALL
    SELECT 'fashion','footwear','Обувь','boots','Ботинки'
    UNION ALL
    SELECT 'services','repair-services','Ремонт','plumbing','Сантехнические работы'
    UNION ALL
    SELECT 'services','repair-services','Ремонт','finishing','Отделочные работы'
    UNION ALL
    SELECT 'services','repair-services','Ремонт','appliance-repair','Ремонт техники'
    UNION ALL
    SELECT 'services','education-services','Обучение','tutoring','Репетиторство'
    UNION ALL
    SELECT 'services','education-services','Обучение','language-lessons','Языковые занятия'
    UNION ALL
    SELECT 'services','household-services','Бытовые услуги','cleaning','Уборка'
    UNION ALL
    SELECT 'services','household-services','Бытовые услуги','moving-services','Переезды'
    UNION ALL
    SELECT 'kids','baby-transport','Коляски и автокресла','strollers','Коляски'
    UNION ALL
    SELECT 'kids','baby-transport','Коляски и автокресла','child-car-seats','Автокресла'
    UNION ALL
    SELECT 'kids','toys','Игрушки','educational-toys','Развивающие игрушки'
    UNION ALL
    SELECT 'kids','toys','Игрушки','building-toys','Конструкторы'
    UNION ALL
    SELECT 'sports-hobbies','sporting-goods','Спортивные товары','fitness-equipment','Фитнес и тренажёры'
    UNION ALL
    SELECT 'sports-hobbies','sporting-goods','Спортивные товары','bicycles','Велосипеды'
    UNION ALL
    SELECT 'sports-hobbies','hobbies','Хобби','musical-instruments','Музыкальные инструменты'
    UNION ALL
    SELECT 'sports-hobbies','hobbies','Хобби','crafts','Рукоделие'
    UNION ALL
    SELECT 'animals','pet-supplies','Товары для животных','pet-care','Уход и гигиена'
    UNION ALL
    SELECT 'animals','pet-supplies','Товары для животных','pet-accessories','Аксессуары для животных'
    UNION ALL
    SELECT 'business-equipment','commercial-equipment','Торговое оборудование','display-cases','Витрины'
    UNION ALL
    SELECT 'business-equipment','commercial-equipment','Торговое оборудование','shop-racks','Торговые стеллажи'
    UNION ALL
    SELECT 'business-equipment','workshop-equipment','Оборудование для мастерских','machine-tools','Станки'
    UNION ALL
    SELECT 'business-equipment','workshop-equipment','Оборудование для мастерских','professional-tools','Профессиональные инструменты'
    UNION ALL
    SELECT 'other-goods','media-books','Книги и медиа','books','Книги'
    UNION ALL
    SELECT 'other-goods','media-books','Книги и медиа','music-records','Пластинки и диски'
) seed
LEFT JOIN category_aliases root_alias ON root_alias.slug=seed.root_slug
JOIN categories root ON root.slug=seed.root_slug OR root_alias.category_id=root.id
LEFT JOIN category_aliases branch_alias ON branch_alias.slug=seed.branch_slug
JOIN categories branch ON branch.parent_id=root.id AND
    (branch.slug=seed.branch_slug OR branch_alias.category_id=branch.id OR branch.name=seed.branch_name)
LEFT JOIN category_aliases a ON a.slug=seed.slug
WHERE a.slug IS NULL AND NOT EXISTS (
    SELECT 1 FROM categories sibling WHERE sibling.parent_id=branch.id AND sibling.name=seed.name
)
GROUP BY seed.slug,seed.name
ON DUPLICATE KEY UPDATE slug=categories.slug;

ALTER TABLE listings
    ADD FULLTEXT INDEX IF NOT EXISTS ft_listing_search (title,description);

ALTER TABLE cities
    ADD INDEX IF NOT EXISTS idx_city_suggest_country (country_id,is_active,name),
    ADD INDEX IF NOT EXISTS idx_city_suggest_name (name,is_active,country_id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS preferred_locale CHAR(2) NULL;

CREATE TABLE IF NOT EXISTS category_translations (
    category_id INT UNSIGNED NOT NULL,
    locale CHAR(2) NOT NULL,
    name VARCHAR(150) NOT NULL,
    description VARCHAR(1000) NOT NULL DEFAULT '',
    seo_title VARCHAR(160) NOT NULL DEFAULT '',
    seo_description VARCHAR(255) NOT NULL DEFAULT '',
    PRIMARY KEY(category_id,locale),
    FOREIGN KEY(category_id) REFERENCES categories(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_translations (
    listing_id INT UNSIGNED NOT NULL,
    locale CHAR(2) NOT NULL,
    source_locale CHAR(2) NULL,
    title VARCHAR(200) NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    status ENUM('pending','ready','failed','outdated') NOT NULL,
    source_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    provider VARCHAR(32) NOT NULL DEFAULT 'manual',
    translated_at DATETIME(3) NULL,
    PRIMARY KEY(listing_id,locale),
    INDEX idx_listing_translation_queue(status,listing_id,locale),
    FOREIGN KEY(listing_id) REFERENCES listings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO category_translations(category_id,locale,name)
SELECT c.id,seed.locale,seed.name FROM (
    SELECT 'vehicles' AS slug,'en' AS locale,'Vehicles' AS name
    UNION ALL SELECT 'vehicles','uk','Транспорт'
    UNION ALL SELECT 'vehicles','de','Fahrzeuge'
    UNION ALL SELECT 'vehicles','pl','Pojazdy'
    UNION ALL SELECT 'vehicles','fr','Véhicules'
    UNION ALL SELECT 'vehicles','es','Vehículos'
    UNION ALL SELECT 'vehicles','it','Veicoli'
    UNION ALL SELECT 'real-estate','en','Real estate'
    UNION ALL SELECT 'real-estate','uk','Нерухомість'
    UNION ALL SELECT 'real-estate','de','Immobilien'
    UNION ALL SELECT 'real-estate','pl','Nieruchomości'
    UNION ALL SELECT 'real-estate','fr','Immobilier'
    UNION ALL SELECT 'real-estate','es','Inmuebles'
    UNION ALL SELECT 'real-estate','it','Immobili'
    UNION ALL SELECT 'electronics','en','Electronics'
    UNION ALL SELECT 'electronics','uk','Електроніка'
    UNION ALL SELECT 'electronics','de','Elektronik'
    UNION ALL SELECT 'electronics','pl','Elektronika'
    UNION ALL SELECT 'electronics','fr','Électronique'
    UNION ALL SELECT 'electronics','es','Electrónica'
    UNION ALL SELECT 'electronics','it','Elettronica'
    UNION ALL SELECT 'home-garden','en','Home and garden'
    UNION ALL SELECT 'home-garden','uk','Дім і сад'
    UNION ALL SELECT 'home-garden','de','Haus und Garten'
    UNION ALL SELECT 'home-garden','pl','Dom i ogród'
    UNION ALL SELECT 'home-garden','fr','Maison et jardin'
    UNION ALL SELECT 'home-garden','es','Hogar y jardín'
    UNION ALL SELECT 'home-garden','it','Casa e giardino'
    UNION ALL SELECT 'fashion','en','Fashion'
    UNION ALL SELECT 'fashion','uk','Одяг і мода'
    UNION ALL SELECT 'fashion','de','Mode'
    UNION ALL SELECT 'fashion','pl','Moda'
    UNION ALL SELECT 'fashion','fr','Mode'
    UNION ALL SELECT 'fashion','es','Moda'
    UNION ALL SELECT 'fashion','it','Moda'
    UNION ALL SELECT 'jobs','en','Jobs'
    UNION ALL SELECT 'jobs','uk','Робота'
    UNION ALL SELECT 'jobs','de','Jobs'
    UNION ALL SELECT 'jobs','pl','Praca'
    UNION ALL SELECT 'jobs','fr','Emploi'
    UNION ALL SELECT 'jobs','es','Empleo'
    UNION ALL SELECT 'jobs','it','Lavoro'
    UNION ALL SELECT 'services','en','Services'
    UNION ALL SELECT 'services','uk','Послуги'
    UNION ALL SELECT 'services','de','Dienstleistungen'
    UNION ALL SELECT 'services','pl','Usługi'
    UNION ALL SELECT 'services','fr','Services'
    UNION ALL SELECT 'services','es','Servicios'
    UNION ALL SELECT 'services','it','Servizi'
    UNION ALL SELECT 'kids','en','Children’s goods'
    UNION ALL SELECT 'kids','uk','Дитячі товари'
    UNION ALL SELECT 'kids','de','Kinderbedarf'
    UNION ALL SELECT 'kids','pl','Artykuły dla dzieci'
    UNION ALL SELECT 'kids','fr','Articles pour enfants'
    UNION ALL SELECT 'kids','es','Artículos infantiles'
    UNION ALL SELECT 'kids','it','Articoli per bambini'
    UNION ALL SELECT 'sports-hobbies','en','Sports and hobbies'
    UNION ALL SELECT 'sports-hobbies','uk','Спорт і хобі'
    UNION ALL SELECT 'sports-hobbies','de','Sport und Hobby'
    UNION ALL SELECT 'sports-hobbies','pl','Sport i hobby'
    UNION ALL SELECT 'sports-hobbies','fr','Sports et loisirs'
    UNION ALL SELECT 'sports-hobbies','es','Deportes y aficiones'
    UNION ALL SELECT 'sports-hobbies','it','Sport e hobby'
    UNION ALL SELECT 'animals','en','Animals'
    UNION ALL SELECT 'animals','uk','Тварини'
    UNION ALL SELECT 'animals','de','Tiere'
    UNION ALL SELECT 'animals','pl','Zwierzęta'
    UNION ALL SELECT 'animals','fr','Animaux'
    UNION ALL SELECT 'animals','es','Animales'
    UNION ALL SELECT 'animals','it','Animali'
    UNION ALL SELECT 'business-equipment','en','Business and equipment'
    UNION ALL SELECT 'business-equipment','uk','Бізнес і обладнання'
    UNION ALL SELECT 'business-equipment','de','Gewerbe und Ausrüstung'
    UNION ALL SELECT 'business-equipment','pl','Biznes i sprzęt'
    UNION ALL SELECT 'business-equipment','fr','Matériel professionnel'
    UNION ALL SELECT 'business-equipment','es','Negocios y equipamiento'
    UNION ALL SELECT 'business-equipment','it','Attrezzature professionali'
    UNION ALL SELECT 'other-goods','en','Other goods'
    UNION ALL SELECT 'other-goods','uk','Інші товари'
    UNION ALL SELECT 'other-goods','de','Sonstige Waren'
    UNION ALL SELECT 'other-goods','pl','Pozostałe towary'
    UNION ALL SELECT 'other-goods','fr','Autres articles'
    UNION ALL SELECT 'other-goods','es','Otros artículos'
    UNION ALL SELECT 'other-goods','it','Altri articoli'
    UNION ALL SELECT 'cars','en','Cars'
    UNION ALL SELECT 'cars','uk','Автомобілі'
    UNION ALL SELECT 'cars','de','Autos'
    UNION ALL SELECT 'cars','pl','Samochody'
    UNION ALL SELECT 'cars','fr','Voitures'
    UNION ALL SELECT 'cars','es','Coches'
    UNION ALL SELECT 'cars','it','Automobili'
    UNION ALL SELECT 'passenger-cars','en','Passenger cars'
    UNION ALL SELECT 'passenger-cars','uk','Легкові автомобілі'
    UNION ALL SELECT 'passenger-cars','de','Personenkraftwagen'
    UNION ALL SELECT 'passenger-cars','pl','Samochody osobowe'
    UNION ALL SELECT 'passenger-cars','fr','Voitures particulières'
    UNION ALL SELECT 'passenger-cars','es','Turismos'
    UNION ALL SELECT 'passenger-cars','it','Autovetture'
    UNION ALL SELECT 'phones','en','Phones'
    UNION ALL SELECT 'phones','uk','Телефони'
    UNION ALL SELECT 'phones','de','Telefone'
    UNION ALL SELECT 'phones','pl','Telefony'
    UNION ALL SELECT 'phones','fr','Téléphones'
    UNION ALL SELECT 'phones','es','Teléfonos'
    UNION ALL SELECT 'phones','it','Telefoni'
    UNION ALL SELECT 'smartphones','en','Smartphones'
    UNION ALL SELECT 'smartphones','uk','Смартфони'
    UNION ALL SELECT 'smartphones','de','Smartphones'
    UNION ALL SELECT 'smartphones','pl','Smartfony'
    UNION ALL SELECT 'smartphones','fr','Smartphones'
    UNION ALL SELECT 'smartphones','es','Teléfonos inteligentes'
    UNION ALL SELECT 'smartphones','it','Smartphone'
    UNION ALL SELECT 'apartments','en','Apartments'
    UNION ALL SELECT 'apartments','uk','Квартири'
    UNION ALL SELECT 'apartments','de','Wohnungen'
    UNION ALL SELECT 'apartments','pl','Mieszkania'
    UNION ALL SELECT 'apartments','fr','Appartements'
    UNION ALL SELECT 'apartments','es','Pisos'
    UNION ALL SELECT 'apartments','it','Appartamenti'
    UNION ALL SELECT 'bicycles','en','Bicycles'
    UNION ALL SELECT 'bicycles','uk','Велосипеди'
    UNION ALL SELECT 'bicycles','de','Fahrräder'
    UNION ALL SELECT 'bicycles','pl','Rowery'
    UNION ALL SELECT 'bicycles','fr','Vélos'
    UNION ALL SELECT 'bicycles','es','Bicicletas'
    UNION ALL SELECT 'bicycles','it','Biciclette'
    UNION ALL SELECT 'laptops','en','Laptops'
    UNION ALL SELECT 'laptops','uk','Ноутбуки'
    UNION ALL SELECT 'laptops','de','Laptops'
    UNION ALL SELECT 'laptops','pl','Laptopy'
    UNION ALL SELECT 'laptops','fr','Ordinateurs portables'
    UNION ALL SELECT 'laptops','es','Portátiles'
    UNION ALL SELECT 'laptops','it','Computer portatili'
) seed JOIN categories c ON c.slug=seed.slug OR c.system_key=seed.slug
ON DUPLICATE KEY UPDATE name=category_translations.name;

CREATE TABLE IF NOT EXISTS attribute_translations (
    locale CHAR(2) NOT NULL,
    field_key VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    part ENUM('label','value','hint','unit') NOT NULL,
    source_value VARCHAR(150) NOT NULL DEFAULT '',
    translated_text VARCHAR(300) NOT NULL,
    PRIMARY KEY(locale,field_key,part,source_value)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS search_concept_terms (
    term VARCHAR(40) NOT NULL PRIMARY KEY,
    concept VARCHAR(100) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS account_block_id CHAR(36) NULL,
    ADD COLUMN IF NOT EXISTS account_blocked_at DATETIME(3) NULL,
    ADD COLUMN IF NOT EXISTS account_block_until DATETIME(3) NULL,
    ADD COLUMN IF NOT EXISTS account_block_code VARCHAR(24) NULL,
    ADD COLUMN IF NOT EXISTS account_block_hidden INT UNSIGNED NOT NULL DEFAULT 0,
    ADD INDEX IF NOT EXISTS idx_user_block_expiry (status, account_block_until);

CREATE TABLE IF NOT EXISTS support_tickets (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 user_id INT UNSIGNED NOT NULL,
 category VARCHAR(24) NOT NULL,
 subject VARCHAR(150) NOT NULL,
 status ENUM('open','in_progress','waiting_user','waiting_support','resolved','closed') NOT NULL DEFAULT 'open',
 priority ENUM('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
 assigned_id INT UNSIGNED NULL,
 block_id CHAR(36) NULL,
 block_snapshot JSON NULL,
 request_key CHAR(36) NOT NULL,
 listing_id INT UNSIGNED NULL,
 deal_id INT UNSIGNED NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_support_request (user_id,request_key),
 UNIQUE KEY uq_support_appeal (user_id,block_id),
 KEY idx_support_owner (user_id,updated_at,id),
 KEY idx_support_queue (status,updated_at,id),
 FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
 FOREIGN KEY (assigned_id) REFERENCES users(id) ON DELETE SET NULL,
 FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE SET NULL,
 FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS support_messages (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 ticket_id INT UNSIGNED NOT NULL,
 actor_id INT UNSIGNED NOT NULL,
 from_staff BOOLEAN NOT NULL DEFAULT FALSE,
 internal BOOLEAN NOT NULL DEFAULT FALSE,
 body TEXT NOT NULL,
 request_key CHAR(36) NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_support_message (ticket_id,actor_id,request_key),
 KEY idx_support_thread (ticket_id,id),
 FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE CASCADE,
 FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS support_attachments (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 message_id INT UNSIGNED NOT NULL,
 bytes MEDIUMBLOB NOT NULL,
 FOREIGN KEY (message_id) REFERENCES support_messages(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS support_ticket_events (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 ticket_id INT UNSIGNED NOT NULL,
 actor_id INT UNSIGNED NOT NULL,
 action VARCHAR(32) NOT NULL,
 before_state VARCHAR(150) NULL,
 after_state VARCHAR(150) NULL,
 request_key CHAR(36) NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_support_event (ticket_id,actor_id,request_key),
 KEY idx_support_events (ticket_id,id),
 FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE CASCADE,
 FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS support_read_states (
 ticket_id INT UNSIGNED NOT NULL,
 user_id INT UNSIGNED NOT NULL,
 last_message_id INT UNSIGNED NOT NULL,
 PRIMARY KEY (ticket_id,user_id),
 FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE CASCADE,
 FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

UPDATE users SET account_block_id=UUID() WHERE status='blocked' AND account_block_id IS NULL;

ALTER TABLE listings
    ADD COLUMN IF NOT EXISTS review_reason_code VARCHAR(24) NULL,
    ADD COLUMN IF NOT EXISTS review_outcome ENUM('rejected','correction') NULL,
    ADD COLUMN IF NOT EXISTS review_decided_at DATETIME(3) NULL;

ALTER TABLE support_tickets
    ADD COLUMN IF NOT EXISTS listing_review_version INT UNSIGNED NULL,
    ADD UNIQUE INDEX IF NOT EXISTS uq_support_listing_appeal (user_id, listing_id, listing_review_version);

-- UTC event history for authenticated visitors. Existing counters are preserved.
CREATE TABLE IF NOT EXISTS listing_analytics_events (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    listing_id INT UNSIGNED NOT NULL,
    visitor_id INT UNSIGNED NOT NULL,
    event_type ENUM('view','favorite_add','favorite_remove','phone_reveal') NOT NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    event_day DATE GENERATED ALWAYS AS (CASE WHEN event_type IN ('favorite_add','favorite_remove') THEN DATE(occurred_at) ELSE NULL END) PERSISTENT,
    UNIQUE KEY uq_listing_analytics_daily_action (listing_id, visitor_id, event_type, event_day),
    KEY idx_listing_analytics_period (listing_id, occurred_at, event_type, visitor_id),
    KEY idx_listing_analytics_visitor (listing_id, visitor_id, event_type, occurred_at),
    KEY idx_listing_analytics_retention (occurred_at),
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE,
    FOREIGN KEY (visitor_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS market_locale_settings (
    id TINYINT UNSIGNED PRIMARY KEY CHECK (id=1),
    public_languages JSON NOT NULL,
    admin_languages JSON NOT NULL,
    public_default CHAR(2) NOT NULL,
    admin_default CHAR(2) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

START TRANSACTION;
UPDATE countries
SET is_active = (code IN ('UA','PL','DE'))
WHERE EXISTS (SELECT 1 FROM (SELECT id FROM countries WHERE code IN ('UA','PL','DE') LIMIT 1) AS supported)
  AND NOT EXISTS (SELECT 1 FROM market_locale_settings WHERE id=1);
INSERT IGNORE INTO market_locale_settings (id,public_languages,admin_languages,public_default,admin_default)
VALUES (1,'["uk","pl","de"]','["uk","pl","de","ru"]','uk','ru');
COMMIT;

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

CREATE TABLE IF NOT EXISTS listing_photo_batch_settings (
    id TINYINT UNSIGNED PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    max_zip_mib SMALLINT UNSIGNED NOT NULL DEFAULT 200,
    max_photos SMALLINT UNSIGNED NOT NULL DEFAULT 500,
    max_daily SMALLINT UNSIGNED NOT NULL DEFAULT 1000,
    max_active TINYINT UNSIGNED NOT NULL DEFAULT 1,
    CHECK (id=1 AND max_zip_mib BETWEEN 1 AND 200 AND max_photos BETWEEN 1 AND 500 AND max_daily BETWEEN 1 AND 5000 AND max_active BETWEEN 1 AND 4)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO listing_photo_batch_settings(id) VALUES (1);

CREATE TABLE IF NOT EXISTS listing_photo_batches (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    filename VARCHAR(200) NOT NULL,
    status ENUM('mapping','preview','queued','running','done') NOT NULL DEFAULT 'mapping',
    payload JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    started_at DATETIME(3) NULL,
    finished_at DATETIME(3) NULL,
    KEY idx_photo_batch_owner(user_id,created_at),
    KEY idx_photo_batch_queue(status,created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS listing_photo_batch_events (
    batch_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    listing_id INT UNSIGNED NOT NULL,
    user_id INT UNSIGNED NOT NULL,
    added SMALLINT UNSIGNED NOT NULL,
    replaced SMALLINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY(batch_id,listing_id),
    KEY idx_photo_batch_daily(user_id,created_at),
    FOREIGN KEY (batch_id) REFERENCES listing_photo_batches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_global_settings (
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    site_name VARCHAR(120) NOT NULL DEFAULT 'EuroMarket',
    meta_title VARCHAR(300) NULL,
    meta_description VARCHAR(1000) NULL,
    social_name VARCHAR(120) NULL,
    og_image VARCHAR(255) NULL,
    title_template VARCHAR(300) NULL,
    title_separator VARCHAR(8) NOT NULL DEFAULT ' — ',
    google_verification VARCHAR(160) NULL,
    bing_verification VARCHAR(160) NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_page_settings (
    target_path VARCHAR(240) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    meta_title VARCHAR(300) NULL,
    meta_description VARCHAR(1000) NULL,
    h1 VARCHAR(240) NULL,
    og_title VARCHAR(300) NULL,
    og_description VARCHAR(1000) NULL,
    og_image VARCHAR(255) NULL,
    index_mode ENUM('inherit','index','noindex') NOT NULL DEFAULT 'inherit',
    seo_text TEXT NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY(target_path,locale),
    KEY idx_seo_page_locale(locale)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_listing_templates (
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    meta_title VARCHAR(300) NULL,
    meta_description VARCHAR(1000) NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_redirects (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    source_path VARCHAR(240) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    target_path VARCHAR(240) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    code SMALLINT UNSIGNED NOT NULL DEFAULT 301,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CHECK (code IN (301,302))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_change_history (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    actor_id INT UNSIGNED NOT NULL,
    kind VARCHAR(32) CHARACTER SET ascii NOT NULL,
    target_key VARCHAR(240) CHARACTER SET ascii NOT NULL,
    before_json JSON NULL,
    after_json JSON NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_seo_history_target(kind,target_key,created_at),
    FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_audit_runs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    actor_id INT UNSIGNED NOT NULL,
    url_count INT UNSIGNED NOT NULL,
    findings JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


CREATE TABLE IF NOT EXISTS seo_robots_rules (
    path VARCHAR(180) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seo_sitemap_state (
    id TINYINT UNSIGNED PRIMARY KEY,
    refreshed_at DATETIME(3) NULL,
    url_count INT UNSIGNED NOT NULL DEFAULT 0,
    error_text VARCHAR(500) NULL,
    CHECK(id=1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO seo_sitemap_state(id) VALUES (1);

CREATE TABLE IF NOT EXISTS site_visitors (
    visitor_hash BINARY(32) PRIMARY KEY,
    first_seen DATETIME(3) NOT NULL,
    last_seen DATETIME(3) NOT NULL,
    KEY idx_site_visitors_last (last_seen)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS site_visits (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    visitor_hash BINARY(32) NOT NULL,
    started_at DATETIME(3) NOT NULL,
    last_seen DATETIME(3) NOT NULL,
    page_count SMALLINT UNSIGNED NOT NULL DEFAULT 1,
    authenticated BOOLEAN NOT NULL DEFAULT FALSE,
    source ENUM('direct','search','social','referral','campaign') NOT NULL DEFAULT 'direct',
    country CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NULL,
    device ENUM('mobile','desktop','tablet','unknown') NOT NULL DEFAULT 'unknown',
    browser VARCHAR(32) NOT NULL DEFAULT 'Unknown',
    os VARCHAR(32) NOT NULL DEFAULT 'Unknown',
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    KEY idx_site_visits_period (started_at,id),
    KEY idx_site_visits_visitor (visitor_hash,last_seen),
    KEY idx_site_visits_country (started_at,country),
    KEY idx_site_visits_device (started_at,device),
    KEY idx_site_visits_source (started_at,source)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS site_page_views (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    visit_id BIGINT UNSIGNED NOT NULL,
    page_path VARCHAR(240) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    page_kind ENUM('home','search','category','listing','seller') NOT NULL,
    target_id INT UNSIGNED NULL,
    catalog_country CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NULL,
    locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    viewed_at DATETIME(3) NOT NULL,
    KEY idx_site_pages_period (viewed_at,page_path),
    KEY idx_site_pages_kind (page_kind,target_id,viewed_at),
    KEY idx_site_pages_visit (visit_id,viewed_at),
    CONSTRAINT fk_site_page_visit FOREIGN KEY (visit_id) REFERENCES site_visits(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS site_presence (
    visitor_hash BINARY(32) PRIMARY KEY,
    visit_id BIGINT UNSIGNED NOT NULL,
    last_seen DATETIME(3) NOT NULL,
    authenticated BOOLEAN NOT NULL DEFAULT FALSE,
    KEY idx_site_presence_recent (last_seen,authenticated)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS site_daily_rollups (
    day DATE PRIMARY KEY,
    visits INT UNSIGNED NOT NULL DEFAULT 0,
    visitors INT UNSIGNED NOT NULL DEFAULT 0,
    page_views INT UNSIGNED NOT NULL DEFAULT 0,
    duration_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
    page_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
    calculated_at DATETIME(3) NOT NULL
) ENGINE=InnoDB;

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

ALTER TABLE site_page_views
    ADD COLUMN IF NOT EXISTS catalog_category_id INT UNSIGNED NULL,
    ADD COLUMN IF NOT EXISTS catalog_country_id INT UNSIGNED NULL,
    ADD COLUMN IF NOT EXISTS catalog_city_id INT UNSIGNED NULL,
    ADD COLUMN IF NOT EXISTS catalog_search_key BINARY(32) NULL,
    ADD COLUMN IF NOT EXISTS catalog_empty BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS catalog_phrase VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
    ADD UNIQUE INDEX IF NOT EXISTS uq_catalog_visit_search (visit_id,catalog_search_key);

ALTER TABLE listings ADD INDEX IF NOT EXISTS idx_catalog_listing_created (created_at);
ALTER TABLE messages ADD INDEX IF NOT EXISTS idx_catalog_message_created (created_at),
    ADD INDEX IF NOT EXISTS idx_catalog_first_message (conversation_id,sender_id,id);
ALTER TABLE deals ADD INDEX IF NOT EXISTS idx_catalog_deal_created (created_at),
    ADD INDEX IF NOT EXISTS idx_catalog_deal_completed (completed_at);

CREATE TABLE IF NOT EXISTS catalog_analytics_state (
    id TINYINT UNSIGNED PRIMARY KEY CHECK (id=1),
    first_day DATE NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_analytics_days (
    day DATE PRIMARY KEY,
    activity_at DATETIME(3) NULL,
    supply_at DATETIME(3) NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_activity_daily (
    day DATE NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    category_views INT UNSIGNED NOT NULL,
    listing_views INT UNSIGNED NOT NULL,
    searches INT UNSIGNED NOT NULL,
    empty_searches INT UNSIGNED NOT NULL,
    favorites INT UNSIGNED NOT NULL,
    conversations INT UNSIGNED NOT NULL,
    new_listings INT UNSIGNED NOT NULL,
    deals INT UNSIGNED NOT NULL,
    completed INT UNSIGNED NOT NULL,
    PRIMARY KEY (day,country_id,city_id,category_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_terms_daily (
    day DATE NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    phrase VARCHAR(100) NOT NULL,
    searches INT UNSIGNED NOT NULL,
    empty_searches INT UNSIGNED NOT NULL,
    PRIMARY KEY (day,country_id,city_id,category_id,phrase)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS catalog_supply_daily (
    day DATE NOT NULL,
    category_id INT UNSIGNED NOT NULL,
    country_id INT UNSIGNED NOT NULL,
    city_id INT UNSIGNED NOT NULL,
    listings INT UNSIGNED NOT NULL,
    PRIMARY KEY (day,country_id,city_id,category_id)
) ENGINE=InnoDB;

INSERT IGNORE INTO catalog_analytics_state (id,first_day) VALUES (1,UTC_DATE());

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

ALTER TABLE site_page_views
    ADD COLUMN IF NOT EXISTS catalog_replay VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS catalog_empty_hint ENUM('typo','strict','price','city','supply') NULL,
    ADD COLUMN IF NOT EXISTS catalog_query_locale CHAR(2) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD INDEX IF NOT EXISTS idx_site_pages_catalog_report (viewed_at, catalog_search_key, locale);

-- Migration 043: privacy-filtered search phrases and filter-only events.
ALTER TABLE site_page_views
    ADD COLUMN IF NOT EXISTS catalog_search_text VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL;

-- Migration 044: consented seller cohort linkage and editor steps.
CREATE TABLE IF NOT EXISTS seller_visitor_links (
    visitor_hash BINARY(32) NOT NULL PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    linked_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_seller_links_user (user_id, linked_at),
    CONSTRAINT fk_seller_links_visitor FOREIGN KEY (visitor_hash) REFERENCES site_visitors(visitor_hash) ON DELETE CASCADE,
    CONSTRAINT fk_seller_links_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS seller_editor_steps (
    visitor_hash BINARY(32) NOT NULL,
    step ENUM('click','start','category','location','content','price','attributes','photos','preview','submit','error') NOT NULL,
    first_at DATETIME(3) NOT NULL,
    last_at DATETIME(3) NOT NULL,
    PRIMARY KEY (visitor_hash,step),
    CONSTRAINT fk_seller_steps_visitor FOREIGN KEY (visitor_hash) REFERENCES site_visitors(visitor_hash) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE listings ADD INDEX IF NOT EXISTS idx_seller_first_publication (user_id,published_at,id);
ALTER TABLE site_visitors ADD COLUMN IF NOT EXISTS seller_analytics_excluded BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE site_visitors ADD INDEX IF NOT EXISTS idx_seller_cohort_first_seen (first_seen,visitor_hash);
ALTER TABLE admin_logs ADD INDEX IF NOT EXISTS idx_seller_review_events (target_id,action,created_at);

CREATE TABLE IF NOT EXISTS site_branding_assets (
    file_name VARCHAR(70) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    contents MEDIUMBLOB NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS site_branding_revisions (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    settings JSON NULL,
    actor_id INT UNSIGNED NULL,
    operation ENUM('standard','save','reset','restore') NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_site_branding_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO site_branding_revisions (id, settings, operation) VALUES (1, NULL, 'standard');

ALTER TABLE site_page_views MODIFY COLUMN visit_id BIGINT UNSIGNED NULL;

CREATE TABLE IF NOT EXISTS site_traffic_hourly (
    bucket DATETIME NOT NULL,
    dimension ENUM('total','country','device','source','browser','os') NOT NULL,
    label VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    entries BIGINT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY (dimension,bucket,label)
) ENGINE=InnoDB;

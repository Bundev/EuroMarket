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

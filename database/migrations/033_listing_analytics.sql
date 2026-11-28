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

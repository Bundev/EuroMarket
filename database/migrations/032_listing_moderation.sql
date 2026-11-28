ALTER TABLE listings
    ADD COLUMN IF NOT EXISTS review_reason_code VARCHAR(24) NULL,
    ADD COLUMN IF NOT EXISTS review_outcome ENUM('rejected','correction') NULL,
    ADD COLUMN IF NOT EXISTS review_decided_at DATETIME(3) NULL;

ALTER TABLE support_tickets
    ADD COLUMN IF NOT EXISTS listing_review_version INT UNSIGNED NULL,
    ADD UNIQUE INDEX IF NOT EXISTS uq_support_listing_appeal (user_id, listing_id, listing_review_version);

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS account_block_id CHAR(36) NULL,
    ADD COLUMN IF NOT EXISTS account_blocked_at DATETIME(3) NULL,
    ADD COLUMN IF NOT EXISTS account_block_until DATETIME(3) NULL,
    ADD COLUMN IF NOT EXISTS account_block_code VARCHAR(24) NULL,
    ADD COLUMN IF NOT EXISTS account_block_hidden INT UNSIGNED NOT NULL DEFAULT 0,
    ADD INDEX IF NOT EXISTS idx_user_block_expiry (status, account_block_until);

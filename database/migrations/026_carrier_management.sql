ALTER TABLE delivery_carriers
    ADD COLUMN IF NOT EXISTS custom_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin
        AS (COALESCE(custom_code,id)) PERSISTENT,
    ADD COLUMN IF NOT EXISTS logo_file VARCHAR(43) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS version INT UNSIGNED NOT NULL DEFAULT 0,
    ADD UNIQUE INDEX IF NOT EXISTS uq_delivery_carrier_code (code),
    ADD UNIQUE INDEX IF NOT EXISTS uq_delivery_logo (logo_file),
    ADD INDEX IF NOT EXISTS idx_delivery_carrier_status (is_active,name,id);

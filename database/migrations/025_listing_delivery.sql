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

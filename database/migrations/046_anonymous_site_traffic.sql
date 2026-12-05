ALTER TABLE site_page_views MODIFY COLUMN visit_id BIGINT UNSIGNED NULL;

CREATE TABLE IF NOT EXISTS site_traffic_hourly (
    bucket DATETIME NOT NULL,
    dimension ENUM('total','country','device','source','browser','os') NOT NULL,
    label VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    entries BIGINT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY (dimension,bucket,label)
) ENGINE=InnoDB;

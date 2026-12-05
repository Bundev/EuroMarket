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

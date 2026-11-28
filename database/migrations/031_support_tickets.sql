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

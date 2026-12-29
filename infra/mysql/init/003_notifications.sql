-- Events are inserted in the same transaction as submission / decision.
-- No file contents, opinions or external messaging credentials are stored here.
CREATE TABLE IF NOT EXISTS campus_notification (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    recipient_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    stage TINYINT UNSIGNED NOT NULL,
    kind ENUM('pending','progress','rejected','archived') NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    read_at DATETIME(3) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_notice_event (school_id,recipient_id,revision_id,stage,kind),
    KEY ix_notice_recipient (school_id,recipient_id,id),
    KEY ix_notice_unread (school_id,recipient_id,read_at),
    CHECK (stage BETWEEN 1 AND 4),
    FOREIGN KEY (school_id,recipient_id) REFERENCES campus_user (school_id,id),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision (school_id,id)
) ENGINE=InnoDB;

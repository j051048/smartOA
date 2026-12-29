-- Administrative messages are independent of claim notifications and their read-all action.
CREATE TABLE IF NOT EXISTS campus_announcement (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    announcement_no VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    publisher_id BIGINT UNSIGNED NOT NULL,
    publisher_name VARCHAR(60) NOT NULL,
    publisher_unit VARCHAR(80) NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash BINARY(32) NOT NULL,
    title VARCHAR(100) NOT NULL,
    body TEXT NOT NULL,
    due_date DATE NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    remind_count INT UNSIGNED NOT NULL DEFAULT 0,
    last_remind_at DATETIME(3),
    UNIQUE KEY uq_announcement (school_id,id),
    UNIQUE KEY uq_announcement_no (school_id,announcement_no),
    UNIQUE KEY uq_announcement_request (school_id,publisher_id,request_id),
    KEY ix_announcement_published (school_id,publisher_id,id),
    FOREIGN KEY (school_id,publisher_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

-- Names and department are captured at publication. A reminder sets attention but never resets first_read_at.
CREATE TABLE IF NOT EXISTS campus_announcement_receipt (
    school_id BIGINT UNSIGNED NOT NULL,
    announcement_id BIGINT UNSIGNED NOT NULL,
    recipient_id BIGINT UNSIGNED NOT NULL,
    recipient_name VARCHAR(60) NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    unit_name VARCHAR(80) NOT NULL,
    first_read_at DATETIME(3),
    ack_at DATETIME(3),
    attention BOOLEAN NOT NULL DEFAULT TRUE,
    remind_count INT UNSIGNED NOT NULL DEFAULT 0,
    last_remind_at DATETIME(3),
    PRIMARY KEY (school_id,announcement_id,recipient_id),
    KEY ix_announcement_inbox (school_id,recipient_id,ack_at,announcement_id),
    FOREIGN KEY (school_id,announcement_id) REFERENCES campus_announcement(school_id,id),
    FOREIGN KEY (school_id,recipient_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,unit_id) REFERENCES campus_org_unit(school_id,id),
    CHECK (ack_at IS NULL OR (first_read_at IS NOT NULL AND ack_at>=first_read_at AND attention=0))
) ENGINE=InnoDB;

-- Only the successfully notified recipients are recorded. A retry returns the original sent count.
CREATE TABLE IF NOT EXISTS campus_announcement_reminder (
    school_id BIGINT UNSIGNED NOT NULL,
    announcement_id BIGINT UNSIGNED NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash BINARY(32) NOT NULL,
    sent_count INT UNSIGNED NOT NULL,
    target_ids JSON NOT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY (school_id,announcement_id,request_id),
    FOREIGN KEY (school_id,announcement_id) REFERENCES campus_announcement(school_id,id)
) ENGINE=InnoDB;

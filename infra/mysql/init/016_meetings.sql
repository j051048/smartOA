-- Scheduled times, check-ins and code expirations are Beijing local times. created_at is UTC.
CREATE TABLE IF NOT EXISTS campus_meeting (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    meeting_no VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    publisher_id BIGINT UNSIGNED NOT NULL,
    publisher_name VARCHAR(60) NOT NULL,
    publisher_unit VARCHAR(80) NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash BINARY(32) NOT NULL,
    title VARCHAR(100) NOT NULL,
    place VARCHAR(120) NOT NULL,
    note VARCHAR(2000) NOT NULL,
    start_at DATETIME NOT NULL,
    end_at DATETIME NOT NULL,
    opens_at DATETIME NOT NULL,
    closes_at DATETIME NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_meeting (school_id,id),
    UNIQUE KEY uq_meeting_no (school_id,meeting_no),
    UNIQUE KEY uq_meeting_request (school_id,publisher_id,request_id),
    KEY ix_meeting_host (school_id,publisher_id,start_at),
    FOREIGN KEY (school_id,publisher_id) REFERENCES campus_user(school_id,id),
    CHECK (opens_at <= start_at AND start_at < closes_at AND closes_at <= end_at)
) ENGINE=InnoDB;

-- The roster and first check-in are immutable. Absence is derived when the window closes.
CREATE TABLE IF NOT EXISTS campus_meeting_attendee (
    school_id BIGINT UNSIGNED NOT NULL,
    meeting_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    display_name VARCHAR(60) NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    unit_name VARCHAR(80) NOT NULL,
    signed_at DATETIME,
    PRIMARY KEY (school_id,meeting_id,user_id),
    KEY ix_meeting_mine (school_id,user_id,signed_at,meeting_id),
    FOREIGN KEY (school_id,meeting_id) REFERENCES campus_meeting(school_id,id),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,unit_id) REFERENCES campus_org_unit(school_id,id)
) ENGINE=InnoDB;

-- Only fingerprints are persisted. A refreshed image does not invalidate a scan in flight.
CREATE TABLE IF NOT EXISTS campus_meeting_code (
    school_id BIGINT UNSIGNED NOT NULL,
    meeting_id BIGINT UNSIGNED NOT NULL,
    code_hash BINARY(32) NOT NULL,
    issued_at DATETIME NOT NULL,
    expires_at DATETIME NOT NULL,
    PRIMARY KEY (school_id,meeting_id,code_hash),
    KEY ix_meeting_expiry (school_id,expires_at),
    FOREIGN KEY (school_id,meeting_id) REFERENCES campus_meeting(school_id,id),
    CHECK (issued_at < expires_at)
) ENGINE=InnoDB;

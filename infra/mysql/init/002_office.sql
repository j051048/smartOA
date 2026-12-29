-- Additive local pilot tables. One account per user. All times UTC.
CREATE TABLE IF NOT EXISTS campus_credential (
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    password_hash CHAR(60) CHARACTER SET ascii NOT NULL,
    failed_attempts INT UNSIGNED NOT NULL DEFAULT 0,
    locked_until DATETIME(3) NULL,
    PRIMARY KEY (school_id, user_id),
    FOREIGN KEY (school_id, user_id) REFERENCES campus_user (school_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_session (
    token_hash BINARY(32) NOT NULL PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    KEY ix_expiry (expires_at),
    FOREIGN KEY (school_id, user_id) REFERENCES campus_user (school_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_audit (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    event_code VARCHAR(50) NOT NULL,
    object_id BIGINT UNSIGNED NOT NULL,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY ix_event (school_id, event_code, object_id),
    FOREIGN KEY (school_id, actor_id) REFERENCES campus_user (school_id, id)
) ENGINE=InnoDB;

-- Local private object store. A temporary upload can be claimed only by its uploader.
CREATE TABLE IF NOT EXISTS campus_upload (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    owner_id BIGINT UNSIGNED NOT NULL,
    object_key VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
    file_name VARCHAR(180) NOT NULL,
    media_type VARCHAR(40) NOT NULL,
    file_size INT UNSIGNED NOT NULL,
    content_sha256 BINARY(32) NOT NULL,
    payload MEDIUMBLOB NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_object (school_id,object_key),
    CHECK (file_size BETWEEN 1 AND 5242880),
    FOREIGN KEY (school_id, owner_id) REFERENCES campus_user (school_id, id)
) ENGINE=InnoDB;

-- Keep identity snapshots stable across changes to the school directory.
CREATE TABLE IF NOT EXISTS campus_submission (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    previous_id BIGINT UNSIGNED NULL,
    owner_id BIGINT UNSIGNED NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash BINARY(32) NOT NULL,
    submitter_name VARCHAR(120) NOT NULL,
    unit_name VARCHAR(160) NOT NULL,
    title VARCHAR(100) NOT NULL,
    description VARCHAR(1000) NOT NULL,
    PRIMARY KEY (school_id, revision_id),
    UNIQUE KEY uq_request (school_id,owner_id,request_id),
    UNIQUE KEY uq_next_revision (school_id,previous_id),
    FOREIGN KEY (school_id, owner_id) REFERENCES campus_user (school_id, id),
    FOREIGN KEY (school_id, revision_id) REFERENCES campus_claim_revision (school_id, id),
    FOREIGN KEY (school_id, previous_id) REFERENCES campus_claim_revision (school_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_assignment (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    stage TINYINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(120) NOT NULL,
    PRIMARY KEY (school_id,revision_id,stage),
    UNIQUE KEY uq_distinct_approver (school_id,revision_id,user_id),
    CHECK (stage BETWEEN 1 AND 4),
    FOREIGN KEY (school_id, revision_id) REFERENCES campus_claim_revision (school_id,id),
    FOREIGN KEY (school_id, user_id) REFERENCES campus_user (school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_archive (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    claim_no VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    archive_no VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    archived_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,revision_id),
    UNIQUE KEY uq_archive_claim (school_id,claim_no),
    UNIQUE KEY uq_archive_no (school_id,archive_no),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision (school_id,id)
) ENGINE=InnoDB;

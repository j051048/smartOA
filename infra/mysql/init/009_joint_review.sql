-- Each attachment is scoped to one immutable school/revision. Only raw facts are reusable.
CREATE TABLE IF NOT EXISTS campus_joint_source (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    attachment_id BIGINT UNSIGNED NOT NULL,
    content_sha256 BINARY(32) NOT NULL,
    engine_version CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state ENUM('queued','running','ready','failed') NOT NULL DEFAULT 'queued',
    attempt INT UNSIGNED NOT NULL DEFAULT 0,
    source_mode ENUM('shared','cache','direct') NULL,
    error_code VARCHAR(48) NULL,
    source_json JSON NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,attachment_id),
    KEY ix_joint_queue (school_id,state,attachment_id),
    KEY ix_joint_cache (school_id,content_sha256,engine_version,state),
    FOREIGN KEY (school_id,revision_id,attachment_id) REFERENCES campus_attachment(school_id,revision_id,id),
    CHECK ((state='ready')=(source_json IS NOT NULL))
) ENGINE=InnoDB;

-- A confirmation applies only to the audit snapshot seen by this reviewer.
CREATE TABLE IF NOT EXISTS campus_joint_note (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    source_token CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(100) NOT NULL,
    note VARCHAR(500) NOT NULL,
    snapshot_json JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_joint_note (school_id,revision_id,source_token),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision(school_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

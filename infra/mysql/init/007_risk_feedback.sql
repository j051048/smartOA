-- Append-only. A base ID can have only one successor, including the initial base 0.
-- Preserve the original signal when a retry or cross-claim match changes the live view.
CREATE TABLE IF NOT EXISTS campus_risk_feedback (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    record_key VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    base_id BIGINT UNSIGNED NOT NULL,
    action ENUM('confirm','correct','dismiss','withdraw') NOT NULL,
    note VARCHAR(500) NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(100) NOT NULL,
    original_signal JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_risk_feedback_successor (school_id,record_key,base_id),
    KEY ix_risk_feedback_revision (school_id,revision_id,record_key,id),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision(school_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

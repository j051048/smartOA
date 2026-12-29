-- Every decision is bound to one immutable submission and to the facts the reviewer saw.
CREATE TABLE IF NOT EXISTS campus_finance_check (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    item_key VARCHAR(72) CHARACTER SET ascii NOT NULL,
    source_token CHAR(64) CHARACTER SET ascii NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(100) NOT NULL,
    decision VARCHAR(32) CHARACTER SET ascii NOT NULL,
    note VARCHAR(500) NOT NULL,
    snapshot_json JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_finance_check (school_id,revision_id,item_key,source_token),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision(school_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

-- Independent of approval status. A late result must never rewrite a signed decision.
CREATE TABLE IF NOT EXISTS campus_finance_watch (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    reviewer_id BIGINT UNSIGNED NOT NULL,
    checked_sources CHAR(64) CHARACTER SET ascii NOT NULL,
    notified_sources CHAR(64) CHARACTER SET ascii NULL,
    monitoring BOOLEAN NOT NULL,
    checked_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,revision_id),
    KEY ix_watch (school_id,monitoring,checked_at),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision(school_id,id),
    FOREIGN KEY (school_id,reviewer_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

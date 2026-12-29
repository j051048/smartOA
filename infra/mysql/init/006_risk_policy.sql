-- Independent of the material checklist. One immutable edition per publication.
CREATE TABLE IF NOT EXISTS campus_risk_policy (
    school_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    threshold_cents BIGINT UNSIGNED NOT NULL,
    contract_json JSON NOT NULL,
    reason VARCHAR(200) NOT NULL,
    published_by BIGINT UNSIGNED NULL,
    publisher_name VARCHAR(100) NOT NULL,
    published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,version_no),
    FOREIGN KEY (school_id) REFERENCES campus_school(id),
    FOREIGN KEY (school_id,published_by) REFERENCES campus_user(school_id,id),
    CHECK (version_no>0 AND threshold_cents BETWEEN 1 AND 99999999999)
) ENGINE=InnoDB;

-- Pre-migration revisions retain the original threshold on campus_rule_version.
CREATE TABLE IF NOT EXISTS campus_claim_risk_policy (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,revision_id),
    FOREIGN KEY (school_id,version_no) REFERENCES campus_risk_policy(school_id,version_no),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision(school_id,id)
) ENGINE=InnoDB;

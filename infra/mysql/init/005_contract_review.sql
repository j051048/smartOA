-- One contract report per attachment revision. Tasks and evidence are distinct
-- from human dispositions and never share the invoice queue.
CREATE TABLE IF NOT EXISTS campus_contract_report (
    task_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    attachment_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    source_sha256 BINARY(32) NOT NULL,
    engine VARCHAR(180) NULL,
    pages SMALLINT UNSIGNED NULL,
    cached BOOLEAN NOT NULL DEFAULT FALSE,
    error_code VARCHAR(64) NULL,
    analysis JSON NULL,
    UNIQUE KEY uq_contract_origin (school_id,attachment_id),
    UNIQUE KEY uq_contract_task (school_id,task_id),
    KEY ix_contract_cache (school_id,source_sha256),
    FOREIGN KEY (task_id) REFERENCES campus_risk_task(id),
    FOREIGN KEY (school_id,revision_id,attachment_id)
        REFERENCES campus_attachment(school_id,revision_id,id),
    CHECK (pages IS NULL OR pages BETWEEN 1 AND 30)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_contract_disposition (
    task_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    attempt INT UNSIGNED NOT NULL,
    reviewer_id BIGINT UNSIGNED NOT NULL,
    reviewer_name VARCHAR(100) NOT NULL,
    reviewed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    manual BOOLEAN NOT NULL,
    summary VARCHAR(500) NOT NULL,
    decisions JSON NOT NULL,
    FOREIGN KEY (school_id,task_id) REFERENCES campus_contract_report(school_id,task_id),
    FOREIGN KEY (school_id,reviewer_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

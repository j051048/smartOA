-- Only a field, finite evidence codes and its answer. No claim references or source documents.
CREATE TABLE IF NOT EXISTS campus_quality_sample (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    sample_source VARCHAR(24) NOT NULL,
    source_key CHAR(64) NOT NULL,
    scene VARCHAR(16) NOT NULL,
    request_json JSON NOT NULL,
    field_code VARCHAR(32) NOT NULL,
    expected BOOLEAN NULL,
    active BOOLEAN NOT NULL DEFAULT FALSE,
    version_no BIGINT UNSIGNED NOT NULL DEFAULT 1,
    actor_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_sample (school_id,source_key),
    KEY ix_sample_queue (school_id,active,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (NOT active OR expected IS NOT NULL)
) ENGINE=InnoDB AUTO_INCREMENT=100;

-- Bind a run to exact paired inputs, deployment fingerprints, rates, actor and revision.
CREATE TABLE IF NOT EXISTS campus_quality_run (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    dataset_digest CHAR(64) NOT NULL,
    plan_json JSON NOT NULL,
    results_json JSON NOT NULL,
    state VARCHAR(16) NOT NULL,
    message VARCHAR(200) NOT NULL DEFAULT '',
    ack_reason VARCHAR(160) NULL,
    ack_actor BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY ix_quality_history (school_id,id),
    KEY ix_quality_pending (school_id,state,updated_at),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,ack_actor) REFERENCES campus_user(school_id,id),
    CHECK (state IN ('QUEUED','RUNNING','PASSED','FAILED','ALERT','PUBLISHED'))
) ENGINE=InnoDB;

-- A non-advice model call is a technical probe in the 036 ledger. Distinguish paired trials by this link.
CREATE TABLE IF NOT EXISTS campus_quality_charge (
    call_id BIGINT UNSIGNED PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    run_id BIGINT UNSIGNED NOT NULL,
    sample_id BIGINT UNSIGNED NOT NULL,
    candidate BOOLEAN NOT NULL,
    UNIQUE KEY uq_trial (school_id,run_id,sample_id,candidate),
    FOREIGN KEY (call_id) REFERENCES campus_model_call(id),
    FOREIGN KEY (run_id) REFERENCES campus_quality_run(id),
    FOREIGN KEY (school_id) REFERENCES campus_school(id)
) ENGINE=InnoDB;

-- One evidence result per immutable submitted file. No user decision is cached.
-- campus_risk_task is reserved for the separate contract/receipt task API.
CREATE TABLE IF NOT EXISTS campus_finance_review (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    attachment_id BIGINT UNSIGNED NOT NULL,
    rule_version_id BIGINT UNSIGNED NOT NULL,
    content_sha256 BINARY(32) NOT NULL,
    material_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    engine_version VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state ENUM('queued','running','ready','failed','skipped') NOT NULL DEFAULT 'queued',
    attempt INT UNSIGNED NOT NULL DEFAULT 0,
    cached BOOLEAN NOT NULL DEFAULT FALSE,
    error_code VARCHAR(64) NULL,
    result_json JSON NULL,
    text_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    invoice_number VARCHAR(64) NULL,
    invoice_code VARCHAR(64) NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_finance_source (school_id,attachment_id),
    KEY ix_finance_queue (school_id,state,id),
    KEY ix_finance_cache (school_id,content_sha256,engine_version,material_code,state),
    KEY ix_finance_invoice (school_id,invoice_number,invoice_code),
    KEY ix_finance_text (school_id,text_digest),
    CONSTRAINT fk_finance_attachment FOREIGN KEY (school_id,revision_id,attachment_id)
        REFERENCES campus_attachment (school_id,revision_id,id),
    CONSTRAINT fk_finance_rule FOREIGN KEY (school_id,revision_id,rule_version_id)
        REFERENCES campus_claim_revision (school_id,id,rule_version_id),
    CHECK (state<>'ready' OR result_json IS NOT NULL)
) ENGINE=InnoDB;

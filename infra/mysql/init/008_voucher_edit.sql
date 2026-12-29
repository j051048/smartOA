-- Immutable human revisions. OCR facts stay in campus_finance_review for reuse.
CREATE TABLE IF NOT EXISTS campus_voucher_edit (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    attachment_id BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(100) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    reason VARCHAR(500) NOT NULL,
    changes_json JSON NOT NULL,
    effective_json JSON NOT NULL,
    engine_version VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    content_sha256 BINARY(32) NOT NULL,
    invoice_number VARCHAR(64) NULL,
    invoice_code VARCHAR(64) NULL,
    PRIMARY KEY (school_id,revision_id,version_no),
    KEY ix_voucher_latest (school_id,attachment_id,version_no),
    FOREIGN KEY (school_id,revision_id,attachment_id)
        REFERENCES campus_attachment(school_id,revision_id,id),
    FOREIGN KEY (school_id,attachment_id) REFERENCES campus_finance_review(school_id,attachment_id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (version_no>0)
) ENGINE=InnoDB;

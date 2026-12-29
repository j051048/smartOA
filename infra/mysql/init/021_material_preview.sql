-- A private, per-upload analysis. Corrections never replace the raw engine output.
CREATE TABLE IF NOT EXISTS campus_material_preview (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    owner_id BIGINT UNSIGNED NOT NULL,
    upload_id BIGINT UNSIGNED NOT NULL,
    content_sha256 BINARY(32) NOT NULL,
    material_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    rule_version_id BIGINT UNSIGNED NOT NULL,
    risk_version INT UNSIGNED NOT NULL,
    engine_version VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state ENUM('queued','running','ready','failed') NOT NULL DEFAULT 'queued',
    attempt INT UNSIGNED NOT NULL DEFAULT 0,
    error_code VARCHAR(48) CHARACTER SET ascii,
    result_json JSON,
    effective_json JSON,
    edit_version INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_preview_input(school_id,owner_id,upload_id,material_code,content_sha256,rule_version_id,risk_version,engine_version),
    UNIQUE KEY uq_preview_scope(school_id,id),
    KEY ix_preview_queue(school_id,state,id),
    CHECK ((state='ready')=(result_json IS NOT NULL)),
    FOREIGN KEY (school_id,owner_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (upload_id) REFERENCES campus_upload(id),
    FOREIGN KEY (school_id,rule_version_id) REFERENCES campus_rule_version(school_id,id),
    FOREIGN KEY (school_id,risk_version) REFERENCES campus_risk_policy(school_id,version_no)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_material_preview_edit (
    school_id BIGINT UNSIGNED NOT NULL,
    task_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    actor_name VARCHAR(60) NOT NULL,
    reason VARCHAR(500) NOT NULL,
    changes_json JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,task_id,version_no),
    FOREIGN KEY (school_id,task_id) REFERENCES campus_material_preview(school_id,id)
) ENGINE=InnoDB;

-- Freeze history at the submitted version, including when the original is retained on resubmission.
CREATE TABLE IF NOT EXISTS campus_material_preview_link (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    attachment_id BIGINT UNSIGNED NOT NULL,
    task_id BIGINT UNSIGNED NOT NULL,
    edit_version INT UNSIGNED NOT NULL,
    reused BOOLEAN NOT NULL,
    PRIMARY KEY (school_id,revision_id,attachment_id),
    FOREIGN KEY (school_id,revision_id,attachment_id) REFERENCES campus_attachment(school_id,revision_id,id),
    FOREIGN KEY (school_id,task_id) REFERENCES campus_material_preview(school_id,id)
) ENGINE=InnoDB;

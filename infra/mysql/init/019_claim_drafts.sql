-- Open rows alone keep editable data. Closed rows retain a minimal submission/discard receipt.
CREATE TABLE IF NOT EXISTS campus_claim_draft (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    owner_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL DEFAULT 1,
    state ENUM('active','submitted','discarded') NOT NULL DEFAULT 'active',
    previous_id BIGINT UNSIGNED NULL,
    repair_id BIGINT UNSIGNED NULL,
    revision_id BIGINT UNSIGNED NULL,
    form_json JSON NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_draft_owner (school_id,owner_id,id),
    UNIQUE KEY uq_draft_previous (school_id,previous_id),
    UNIQUE KEY uq_draft_repair (school_id,repair_id),
    UNIQUE KEY uq_draft_submitted (school_id,revision_id),
    KEY ix_draft_inbox (school_id,owner_id,state,updated_at,id),
    CHECK ((state='active')=(form_json IS NOT NULL)),
    CHECK ((state='submitted')=(revision_id IS NOT NULL)),
    FOREIGN KEY (school_id,owner_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,previous_id) REFERENCES campus_claim_revision(school_id,id),
    FOREIGN KEY (school_id,repair_id) REFERENCES campus_repair(school_id,id),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision(school_id,id)
) ENGINE=InnoDB;

-- Reserve uploads without copying bytes or changing the previous claim's evidence.
CREATE TABLE IF NOT EXISTS campus_claim_draft_file (
    draft_id BIGINT UNSIGNED NOT NULL,
    position_no TINYINT UNSIGNED NOT NULL,
    upload_id BIGINT UNSIGNED NOT NULL,
    material_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (draft_id,position_no),
    UNIQUE KEY uq_draft_upload (upload_id),
    CHECK (position_no BETWEEN 1 AND 8),
    FOREIGN KEY (draft_id) REFERENCES campus_claim_draft(id),
    FOREIGN KEY (upload_id) REFERENCES campus_upload(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_claim_draft_request (
    school_id BIGINT UNSIGNED NOT NULL,
    owner_id BIGINT UNSIGNED NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash BINARY(32) NOT NULL,
    draft_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,owner_id,request_id),
    FOREIGN KEY (school_id,owner_id,draft_id) REFERENCES campus_claim_draft(school_id,owner_id,id)
) ENGINE=InnoDB;

-- Empty local database only. No users, secrets, financial records or seed policy.
-- All dates are UTC. Every monetary amount is an integer number of fen.
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS campus_school (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(160) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_school_code (code)
) ENGINE=InnoDB;

-- One root unit can carry school-wide grants.
CREATE TABLE IF NOT EXISTS campus_org_unit (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    parent_id BIGINT UNSIGNED NULL,
    code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(160) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_unit_scope (school_id, id),
    UNIQUE KEY uq_unit_code (school_id, code),
    CONSTRAINT fk_unit_school FOREIGN KEY (school_id)
        REFERENCES campus_school (id),
    CONSTRAINT fk_unit_parent FOREIGN KEY (school_id, parent_id)
        REFERENCES campus_org_unit (school_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_user (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    home_unit_id BIGINT UNSIGNED NOT NULL,
    staff_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    display_name VARCHAR(120) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (id),
    UNIQUE KEY uq_user_scope (school_id, id),
    UNIQUE KEY uq_user_staff (school_id, staff_code),
    CONSTRAINT fk_user_unit FOREIGN KEY (school_id, home_unit_id)
        REFERENCES campus_org_unit (school_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_role_grant (
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    role_code ENUM('teacher','department_head','finance','supervising_leader',
                   'school_leader','administrator','super_admin') NOT NULL,
    PRIMARY KEY (school_id, user_id, unit_id, role_code),
    CONSTRAINT fk_grant_user FOREIGN KEY (school_id, user_id)
        REFERENCES campus_user (school_id, id),
    CONSTRAINT fk_grant_unit FOREIGN KEY (school_id, unit_id)
        REFERENCES campus_org_unit (school_id, id)
) ENGINE=InnoDB;

-- Publish a new row when rules change. No unconfirmed amount brackets are seeded.
CREATE TABLE IF NOT EXISTS campus_rule_version (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    receipt_limit_cents BIGINT UNSIGNED NOT NULL,
    policy_json JSON NOT NULL,
    published_by BIGINT UNSIGNED NOT NULL,
    published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_rule_scope (school_id, id),
    UNIQUE KEY uq_rule_version (school_id, version_no),
    CONSTRAINT ck_rule_limits CHECK (version_no > 0 AND receipt_limit_cents > 0),
    CONSTRAINT fk_rule_publisher FOREIGN KEY (school_id, published_by)
        REFERENCES campus_user (school_id, id)
) ENGINE=InnoDB;

-- A resubmission receives a new revision row and keeps its previous evidence intact.
CREATE TABLE IF NOT EXISTS campus_claim_revision (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    claim_no VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    revision_no INT UNSIGNED NOT NULL,
    submitter_id BIGINT UNSIGNED NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    rule_version_id BIGINT UNSIGNED NOT NULL,
    category ENUM('procurement','repair','rental','service','travel') NOT NULL,
    amount_cents BIGINT UNSIGNED NOT NULL,
    state ENUM('draft','in_review','rejected','approved') NOT NULL DEFAULT 'draft',
    current_stage TINYINT UNSIGNED NOT NULL DEFAULT 0,
    lock_version INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_revision_scope (school_id, id),
    UNIQUE KEY uq_revision_rule (school_id, id, rule_version_id),
    UNIQUE KEY uq_revision_no (school_id, claim_no, revision_no),
    KEY ix_revision_queue (school_id, unit_id, state, current_stage),
    CONSTRAINT ck_revision_values CHECK (revision_no > 0 AND amount_cents > 0),
    CONSTRAINT ck_revision_stage CHECK (
        (state = 'draft' AND current_stage = 0) OR
        (state IN ('in_review','rejected') AND current_stage BETWEEN 1 AND 4) OR
        (state = 'approved' AND current_stage = 4)
    ),
    CONSTRAINT fk_revision_submitter FOREIGN KEY (school_id, submitter_id)
        REFERENCES campus_user (school_id, id),
    CONSTRAINT fk_revision_unit FOREIGN KEY (school_id, unit_id)
        REFERENCES campus_org_unit (school_id, id),
    CONSTRAINT fk_revision_rule FOREIGN KEY (school_id, rule_version_id)
        REFERENCES campus_rule_version (school_id, id)
) ENGINE=InnoDB;

-- 1 department head, 2 finance, 3 supervising leader, 4 school leader.
-- The application must enforce the ordered sequence and authorized actor in a transaction.
CREATE TABLE IF NOT EXISTS campus_approval_record (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    stage TINYINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    decision ENUM('approved','rejected') NOT NULL,
    opinion VARCHAR(2000) NULL,
    decided_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id, revision_id, stage),
    CONSTRAINT ck_approval_stage CHECK (stage BETWEEN 1 AND 4),
    CONSTRAINT fk_approval_revision FOREIGN KEY (school_id, revision_id)
        REFERENCES campus_claim_revision (school_id, id),
    CONSTRAINT fk_approval_actor FOREIGN KEY (school_id, actor_id)
        REFERENCES campus_user (school_id, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_attachment (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    material_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    object_key VARCHAR(512) COLLATE utf8mb4_bin NOT NULL,
    content_sha256 BINARY(32) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_attachment_revision (school_id, revision_id, id),
    UNIQUE KEY uq_attachment_source (school_id, revision_id, material_code, content_sha256),
    CONSTRAINT fk_attachment_revision FOREIGN KEY (school_id, revision_id)
        REFERENCES campus_claim_revision (school_id, id)
) ENGINE=InnoDB;

-- Duplicate dispatches share one logical task. Retry attempts update that task.
-- Tasks for contract and receipt run independently against the same policy snapshot.
CREATE TABLE IF NOT EXISTS campus_risk_task (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    attachment_id BIGINT UNSIGNED NOT NULL,
    rule_version_id BIGINT UNSIGNED NOT NULL,
    kind ENUM('contract','receipt') NOT NULL,
    engine_version VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state ENUM('queued','running','succeeded','failed','cancelled') NOT NULL DEFAULT 'queued',
    review_status ENUM('manual_review','warning','normal') NOT NULL DEFAULT 'manual_review',
    attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
    available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    result_object_key VARCHAR(512) COLLATE utf8mb4_bin NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_task_dispatch (school_id, attachment_id, kind, rule_version_id, engine_version),
    KEY ix_task_queue (state, available_at, id),
    CONSTRAINT ck_task_review CHECK (
        review_status <> 'normal' OR (state = 'succeeded' AND result_object_key IS NOT NULL)
    ),
    CONSTRAINT fk_task_source FOREIGN KEY (school_id, revision_id, attachment_id)
        REFERENCES campus_attachment (school_id, revision_id, id),
    CONSTRAINT fk_task_rule FOREIGN KEY (school_id, revision_id, rule_version_id)
        REFERENCES campus_claim_revision (school_id, id, rule_version_id)
) ENGINE=InnoDB;

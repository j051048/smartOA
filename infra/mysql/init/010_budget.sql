-- Immutable annual plans and a two-phase journal. No initial allocations.
CREATE TABLE IF NOT EXISTS campus_budget_plan (
    school_id BIGINT UNSIGNED NOT NULL,
    budget_year SMALLINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    limit_cents BIGINT UNSIGNED NOT NULL,
    warning_percent TINYINT UNSIGNED NOT NULL,
    reason VARCHAR(500) NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(120) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,budget_year,version_no),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (limit_cents BETWEEN 1 AND 999999999999 AND warning_percent BETWEEN 1 AND 100)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_budget_unit (
    school_id BIGINT UNSIGNED NOT NULL,
    budget_year SMALLINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    unit_name VARCHAR(160) NOT NULL,
    limit_cents BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,budget_year,version_no,unit_id),
    FOREIGN KEY (school_id,budget_year,version_no) REFERENCES campus_budget_plan(school_id,budget_year,version_no),
    FOREIGN KEY (school_id,unit_id) REFERENCES campus_org_unit(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_budget_project (
    school_id BIGINT UNSIGNED NOT NULL,
    budget_year SMALLINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    project_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(64) NOT NULL,
    limit_cents BIGINT UNSIGNED NOT NULL,
    opening_held_cents BIGINT UNSIGNED NOT NULL,
    opening_spent_cents BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,budget_year,version_no,project_code),
    FOREIGN KEY (school_id,budget_year,version_no,unit_id)
        REFERENCES campus_budget_unit(school_id,budget_year,version_no,unit_id),
    CHECK (opening_held_cents + opening_spent_cents <= limit_cents)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_budget_entry (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    phase TINYINT UNSIGNED NOT NULL,
    kind ENUM('hold','spend','release') NOT NULL,
    budget_year SMALLINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    project_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(120) NOT NULL,
    available_after_cents BIGINT UNSIGNED NOT NULL,
    warning BOOLEAN NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_budget_phase (school_id,revision_id,phase),
    KEY ix_budget_usage (school_id,budget_year,phase,project_code),
    KEY ix_budget_ledger (school_id,budget_year,id),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision(school_id,id),
    FOREIGN KEY (school_id,budget_year,version_no,project_code)
        REFERENCES campus_budget_project(school_id,budget_year,version_no,project_code),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK ((phase=1 AND kind='hold') OR (phase=2 AND kind IN ('spend','release')))
) ENGINE=InnoDB;

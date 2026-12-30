-- Leave/attendance uses the same single-school lock as the directory and workflow settings.
CREATE TABLE IF NOT EXISTS campus_leave_policy (
    school_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    change_json JSON NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,version_no),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_leave_rule (
    school_id BIGINT UNSIGNED NOT NULL,
    school_year SMALLINT UNSIGNED NOT NULL,
    kind VARCHAR(20) NOT NULL,
    limit_minutes INT UNSIGNED,
    proof_minutes INT UNSIGNED,
    leader_minutes INT UNSIGNED,
    principal_minutes INT UNSIGNED,
    PRIMARY KEY (school_id,school_year,kind),
    CHECK (principal_minutes IS NULL OR (leader_minutes IS NOT NULL AND principal_minutes >= leader_minutes)),
    FOREIGN KEY (school_id) REFERENCES campus_school(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_leave_day (
    school_id BIGINT UNSIGNED NOT NULL,
    work_date DATE NOT NULL,
    working BOOLEAN NOT NULL,
    day_name VARCHAR(60) NOT NULL,
    PRIMARY KEY (school_id,work_date),
    FOREIGN KEY (school_id) REFERENCES campus_school(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_leave_quota (
    school_id BIGINT UNSIGNED NOT NULL,
    school_year SMALLINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    kind VARCHAR(20) NOT NULL,
    limit_minutes INT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,school_year,user_id,kind),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

-- The original charge and dated slices are immutable. Only a confirmed return shortens the effective charge.
CREATE TABLE IF NOT EXISTS campus_leave_plan (
    school_id BIGINT UNSIGNED NOT NULL,
    leave_id BIGINT UNSIGNED NOT NULL,
    revision_no INT UNSIGNED NOT NULL,
    policy_version INT UNSIGNED NOT NULL,
    current_stage TINYINT UNSIGNED NOT NULL,
    planned_minutes INT UNSIGNED NOT NULL,
    effective_minutes INT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,leave_id,revision_no),
    CHECK (current_stage IN (1,3,4) AND effective_minutes <= planned_minutes),
    FOREIGN KEY (school_id,leave_id) REFERENCES campus_leave(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_leave_step (
    school_id BIGINT UNSIGNED NOT NULL,
    leave_id BIGINT UNSIGNED NOT NULL,
    revision_no INT UNSIGNED NOT NULL,
    stage TINYINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(60) NOT NULL,
    signed_by BIGINT UNSIGNED,
    PRIMARY KEY (school_id,leave_id,revision_no,stage),
    UNIQUE KEY uq_leave_reviewer (school_id,leave_id,revision_no,user_id),
    CHECK (stage IN (1,3,4)),
    FOREIGN KEY (school_id,leave_id,revision_no) REFERENCES campus_leave_plan(school_id,leave_id,revision_no),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,signed_by) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_leave_work (
    school_id BIGINT UNSIGNED NOT NULL,
    leave_id BIGINT UNSIGNED NOT NULL,
    revision_no INT UNSIGNED NOT NULL,
    work_date DATE NOT NULL,
    charge_minutes SMALLINT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,leave_id,revision_no,work_date),
    KEY ix_leave_work_date (school_id,work_date),
    CHECK (charge_minutes BETWEEN 1 AND 480),
    FOREIGN KEY (school_id,leave_id,revision_no) REFERENCES campus_leave_plan(school_id,leave_id,revision_no)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_leave_file (
    school_id BIGINT UNSIGNED NOT NULL,
    leave_id BIGINT UNSIGNED NOT NULL,
    revision_no INT UNSIGNED NOT NULL,
    position_no TINYINT UNSIGNED NOT NULL,
    upload_id BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,leave_id,revision_no,position_no),
    UNIQUE KEY uq_leave_proof (upload_id,revision_no),
    FOREIGN KEY (school_id,leave_id,revision_no) REFERENCES campus_leave_plan(school_id,leave_id,revision_no),
    FOREIGN KEY (upload_id) REFERENCES campus_upload(id)
) ENGINE=InnoDB;

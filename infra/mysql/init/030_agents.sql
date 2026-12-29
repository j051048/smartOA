-- AI usage points only. No relationship to the financial budget or payment tables.
CREATE TABLE IF NOT EXISTS campus_agent_policy (
    school_id BIGINT UNSIGNED NOT NULL,
    scope_kind ENUM('school','role','unit','user','agent') NOT NULL,
    scope_key VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    label VARCHAR(160) NOT NULL,
    points INT UNSIGNED NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (school_id,scope_kind,scope_key),
    FOREIGN KEY (school_id) REFERENCES campus_school(id),
    CHECK (points<=1000000 AND (scope_kind<>'agent' OR points BETWEEN 1 AND 10000))
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_agent_change (
    school_id BIGINT UNSIGNED NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    action_code ENUM('default','quota','remove','bonus','price') NOT NULL,
    scope_kind VARCHAR(16) NOT NULL,
    scope_key VARCHAR(48) NOT NULL,
    points INT UNSIGNED NOT NULL,
    summary VARCHAR(400) NOT NULL,
    reason VARCHAR(200) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY(school_id,version_no),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

-- A month is the first day of the local service month, independent of the UTC settlement date.
CREATE TABLE IF NOT EXISTS campus_agent_month (
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    month_start DATE NOT NULL,
    bonus BIGINT UNSIGNED NOT NULL DEFAULT 0,
    charged BIGINT UNSIGNED NOT NULL DEFAULT 0,
    refunded BIGINT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY(school_id,user_id,month_start),
    KEY ix_agent_month(school_id,month_start),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id),
    CHECK (refunded<=charged AND DAYOFMONTH(month_start)=1)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_agent_run (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    person VARCHAR(120) NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    unit_name VARCHAR(160) NOT NULL,
    month_start DATE NOT NULL,
    agent_code ENUM('guide','invoice','receipt','contract') NOT NULL,
    charged INT UNSIGNED NOT NULL,
    state ENUM('running','success','refunded') NOT NULL DEFAULT 'running',
    preview_id BIGINT UNSIGNED,
    result_json JSON,
    failure VARCHAR(200) NOT NULL DEFAULT '',
    created_at DATETIME(3) NOT NULL,
    finished_at DATETIME(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_agent_run(school_id,user_id,id),
    KEY ix_agent_report(school_id,created_at),
    KEY ix_agent_person(school_id,user_id,created_at),
    KEY ix_agent_queue(school_id,state,created_at),
    KEY ix_agent_preview(school_id,user_id,preview_id),
    FOREIGN KEY (school_id,unit_id) REFERENCES campus_org_unit(school_id,id),
    FOREIGN KEY (school_id,user_id,month_start) REFERENCES campus_agent_month(school_id,user_id,month_start),
    FOREIGN KEY (school_id,preview_id) REFERENCES campus_material_preview(school_id,id),
    CHECK ((agent_code='guide')=(preview_id IS NULL)),
    CHECK ((state='running')=(finished_at IS NULL)),
    CHECK ((state='success')=(result_json IS NOT NULL)),
    CHECK ((state='refunded')=(failure<>'')),
    CHECK (charged BETWEEN 1 AND 10000)
) ENGINE=InnoDB;

-- Different client retries can refer to the same immutable preview. Only the run consumes points.
CREATE TABLE IF NOT EXISTS campus_agent_request (
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    input_hash BINARY(32) NOT NULL,
    run_id BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,user_id,request_id),
    FOREIGN KEY(school_id,user_id,run_id) REFERENCES campus_agent_run(school_id,user_id,id)
) ENGINE=InnoDB;

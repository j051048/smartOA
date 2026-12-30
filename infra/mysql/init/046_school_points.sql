-- Append-only simulations. A plan version is scoped to one school and one Beijing month.
-- amount means a replacement base for a plan, an increment for an add. Existing consumption survives both.
CREATE TABLE IF NOT EXISTS campus_point_plan (
    school_id BIGINT UNSIGNED NOT NULL,
    month_start DATE NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(120) NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    action_code ENUM('plan','add') NOT NULL,
    amount INT UNSIGNED NOT NULL,
    base_points INT UNSIGNED NOT NULL,
    extra_points BIGINT UNSIGNED NOT NULL,
    input_price INT UNSIGNED NOT NULL,
    output_price INT UNSIGNED NOT NULL,
    guide_price INT UNSIGNED NOT NULL,
    invoice_price INT UNSIGNED NOT NULL,
    receipt_price INT UNSIGNED NOT NULL,
    contract_price INT UNSIGNED NOT NULL,
    reason VARCHAR(200) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,month_start,version_no),
    UNIQUE KEY uq_point_request (school_id,request_id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (DAYOFMONTH(month_start)=1 AND version_no>0),
    CHECK (amount BETWEEN 1 AND 100000000 AND base_points BETWEEN 1 AND 100000000 AND extra_points<=1000000000),
    CHECK (input_price<=1000000 AND output_price<=1000000 AND guide_price<=1000000
        AND invoice_price<=1000000 AND receipt_price<=1000000 AND contract_price<=1000000)
) ENGINE=InnoDB;

-- No copy of prompts, attachments, results or policy JSON. Terminal status remains in the original row.
CREATE TABLE IF NOT EXISTS campus_point_event (
    school_id BIGINT UNSIGNED NOT NULL,
    source_type ENUM('agent','model') NOT NULL,
    source_id BIGINT UNSIGNED NOT NULL,
    month_start DATE NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    person VARCHAR(120) NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    unit_name VARCHAR(160) NOT NULL,
    service_code VARCHAR(16) NOT NULL,
    model_name VARCHAR(128) NOT NULL,
    expected_fields TINYINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,source_type,source_id),
    KEY ix_point_month (school_id,month_start,created_at),
    KEY ix_point_user (school_id,month_start,user_id,created_at),
    KEY ix_point_unit (school_id,month_start,unit_id,created_at),
    FOREIGN KEY (school_id,month_start,version_no) REFERENCES campus_point_plan(school_id,month_start,version_no),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,unit_id) REFERENCES campus_org_unit(school_id,id)
) ENGINE=InnoDB;

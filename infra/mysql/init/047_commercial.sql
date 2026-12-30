-- Licensing is opt-in. No old simulation or personal quota is promoted to a grant.
CREATE TABLE IF NOT EXISTS campus_credit_order (
    school_id BIGINT UNSIGNED NOT NULL,
    order_no VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    month_start DATE NOT NULL,
    base_serial VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    amount INT UNSIGNED NOT NULL,
    amount_cents BIGINT UNSIGNED NOT NULL,
    reason VARCHAR(200) NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(120) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,order_no),
    UNIQUE KEY uq_credit_request (school_id,request_id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (DAYOFMONTH(month_start)=1 AND amount BETWEEN 1 AND 100000000 AND amount_cents BETWEEN 1 AND 100000000)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_credit_review (
    school_id BIGINT UNSIGNED NOT NULL,
    order_no VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    decision ENUM('approve','reject') NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(120) NOT NULL,
    note VARCHAR(200) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,order_no),
    FOREIGN KEY (school_id,order_no) REFERENCES campus_credit_order(school_id,order_no),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_license_grant (
    school_id BIGINT UNSIGNED NOT NULL,
    serial VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    month_start DATE NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    kind ENUM('plan','credit') NOT NULL,
    contract_code VARCHAR(64) NOT NULL,
    plan_name VARCHAR(80) NOT NULL,
    price_version VARCHAR(64) NOT NULL,
    order_no VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    payment_ref VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    amount INT UNSIGNED NOT NULL,
    amount_cents BIGINT UNSIGNED NOT NULL,
    signed_file TEXT NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,serial),
    UNIQUE KEY uq_grant_version (school_id,month_start,version_no),
    UNIQUE KEY uq_grant_order (school_id,order_no),
    UNIQUE KEY uq_grant_payment (school_id,payment_ref),
    FOREIGN KEY (school_id,month_start,version_no) REFERENCES campus_point_plan(school_id,month_start,version_no),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,order_no) REFERENCES campus_credit_review(school_id,order_no),
    CHECK (amount BETWEEN 1 AND 100000000 AND amount_cents<=100000000),
    CHECK ((kind='plan' AND version_no=1 AND order_no IS NULL AND payment_ref IS NULL AND amount_cents=0)
        OR (kind='credit' AND version_no>1 AND order_no IS NOT NULL AND payment_ref IS NOT NULL AND amount_cents>0))
) ENGINE=InnoDB;

-- Immutable per-school monthly projection. The JSON document is kept as exact bytes;
-- its public SHA-256 can be retained independently of the installation.
CREATE TABLE IF NOT EXISTS campus_point_statement (
    school_id BIGINT UNSIGNED NOT NULL,
    month_start DATE NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    frozen_at DATETIME(3) NOT NULL,
    snapshot LONGBLOB NOT NULL,
    sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (school_id,month_start),
    FOREIGN KEY (school_id,month_start,version_no) REFERENCES campus_point_plan(school_id,month_start,version_no),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (DAYOFMONTH(month_start)=1 AND version_no>0),
    CHECK (OCTET_LENGTH(snapshot) BETWEEN 1 AND 33554432)
) ENGINE=InnoDB;

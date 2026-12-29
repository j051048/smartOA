-- One immutable choice per risk version. Versions predating this table use unit price.
CREATE TABLE IF NOT EXISTS campus_risk_basis (
    school_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    threshold_basis ENUM('unit_price','line_amount') NOT NULL,
    PRIMARY KEY (school_id,version_no),
    FOREIGN KEY (school_id,version_no) REFERENCES campus_risk_policy(school_id,version_no)
) ENGINE=InnoDB;

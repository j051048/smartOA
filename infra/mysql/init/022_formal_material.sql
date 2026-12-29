-- One immutable publication record per formal material policy. Existing pilots are untouched.
CREATE TABLE IF NOT EXISTS campus_material_release (
    school_id BIGINT UNSIGNED NOT NULL,
    rule_version_id BIGINT UNSIGNED NOT NULL,
    basis VARCHAR(200) NOT NULL,
    band_count SMALLINT UNSIGNED NOT NULL,
    confirmed_count SMALLINT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id, rule_version_id),
    CONSTRAINT fk_formal_material_rule FOREIGN KEY (school_id, rule_version_id)
        REFERENCES campus_rule_version (school_id, id),
    CONSTRAINT ck_formal_material_counts CHECK (
        band_count BETWEEN 5 AND 50 AND confirmed_count <= band_count AND CHAR_LENGTH(TRIM(basis)) > 0
    )
) ENGINE=InnoDB;

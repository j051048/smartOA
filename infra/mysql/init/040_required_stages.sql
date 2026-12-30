-- Append-only school-wide minimum for reimbursement routes. Version zero is
-- the original department + finance minimum, including all pre-upgrade claims.
CREATE TABLE IF NOT EXISTS campus_flow_requirement (
    school_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    stages_json JSON NOT NULL,
    PRIMARY KEY (school_id,version_no),
    FOREIGN KEY (school_id) REFERENCES campus_school(id),
    CHECK (version_no > 0 AND JSON_TYPE(stages_json)='ARRAY' AND JSON_LENGTH(stages_json) BETWEEN 2 AND 4)
) ENGINE=InnoDB;

SET @flow_required_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
        AND table_name='campus_flow_snapshot' AND column_name='required_version'),
    'DO 0',
    'ALTER TABLE campus_flow_snapshot ADD COLUMN required_version INT UNSIGNED NOT NULL DEFAULT 0'
);
PREPARE flow_required FROM @flow_required_sql;
EXECUTE flow_required;
DEALLOCATE PREPARE flow_required;

-- Append role values without renumbering existing grants. Skip DDL after the first upgrade.
SET @repair_grants_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.columns
           WHERE table_schema=DATABASE() AND table_name='campus_role_grant' AND column_name='role_code'
             AND column_type LIKE '%''vendor''%' AND column_type LIKE '%''repairer''%'),
    'DO 0',
    'ALTER TABLE campus_role_grant MODIFY COLUMN role_code ENUM(''teacher'',''department_head'',''finance'',''supervising_leader'',''school_leader'',''administrator'',''super_admin'',''repairer'',''vendor'') NOT NULL'
);
PREPARE campus_repair_grants FROM @repair_grants_sql;
EXECUTE campus_repair_grants;
DEALLOCATE PREPARE campus_repair_grants;

-- A binding belongs to a dedicated login. Its generation outlives deactivation so reinstating
-- the same account cannot silently restore access to previously assigned jobs.
CREATE TABLE IF NOT EXISTS campus_repair_provider (
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    kind ENUM('internal','external') NOT NULL,
    company VARCHAR(100) NOT NULL,
    contact VARCHAR(60) NOT NULL,
    phone VARCHAR(32) NOT NULL,
    expires_on DATE NULL,
    enabled BOOLEAN NOT NULL,
    binding_version BIGINT UNSIGNED NOT NULL DEFAULT 1,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,user_id),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id),
    CHECK (enabled=0 OR (contact<>'' AND phone<>'')),
    CHECK (enabled=0 OR kind='internal' OR (company<>'' AND expires_on IS NOT NULL))
) ENGINE=InnoDB;

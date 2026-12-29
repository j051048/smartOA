-- Names are snapshotted when a decision is taken. Rules affect new submissions only.
CREATE TABLE IF NOT EXISTS campus_flow_route (
    school_id BIGINT UNSIGNED NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    head_id BIGINT UNSIGNED,
    finance_id BIGINT UNSIGNED,
    leader_id BIGINT UNSIGNED,
    principal_id BIGINT UNSIGNED,
    PRIMARY KEY (school_id,unit_id),
    FOREIGN KEY (school_id,unit_id) REFERENCES campus_org_unit(school_id,id),
    FOREIGN KEY (school_id,head_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,finance_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,leader_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,principal_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_flow_delegate (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    stage TINYINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    agent_id BIGINT UNSIGNED NOT NULL,
    starts_at DATETIME(3) NOT NULL,
    ends_at DATETIME(3) NOT NULL,
    reason VARCHAR(200) NOT NULL,
    revoked_at DATETIME(3),
    notified BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK (stage BETWEEN 1 AND 4 AND user_id<>agent_id AND ends_at>starts_at),
    KEY ix_delegate_scope(school_id,unit_id,stage,user_id,revoked_at,ends_at),
    KEY ix_delegate_timer(school_id,notified,revoked_at,ends_at),
    FOREIGN KEY (school_id,unit_id) REFERENCES campus_org_unit(school_id,id),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,agent_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_flow_history (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED,
    actor_name VARCHAR(60) NOT NULL,
    action_label VARCHAR(40) NOT NULL,
    detail VARCHAR(1024) NOT NULL,
    reason VARCHAR(200) NOT NULL,
    module VARCHAR(16),
    object_id BIGINT UNSIGNED,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY ix_flow_object(school_id,module,object_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_flow_repair (
    school_id BIGINT UNSIGNED NOT NULL,
    repair_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,repair_id),
    FOREIGN KEY (school_id,repair_id) REFERENCES campus_repair(school_id,id),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

INSERT INTO campus_flow_repair(school_id,repair_id,user_id)
SELECT r.school_id,r.id,MIN(u.id) FROM campus_repair r
JOIN campus_user u ON u.school_id=r.school_id AND u.home_unit_id=r.unit_id AND u.enabled AND u.id<>r.owner_id
JOIN campus_role_grant g ON g.school_id=u.school_id AND g.user_id=u.id AND g.unit_id=r.unit_id AND g.role_code='department_head'
LEFT JOIN campus_flow_repair f ON f.school_id=r.school_id AND f.repair_id=r.id
WHERE f.repair_id IS NULL AND (r.state='pricing' OR (r.state='paused' AND r.prior_state='pricing'))
GROUP BY r.school_id,r.id;

-- Permission checks use the database clock, independent of reminder delivery.
CREATE OR REPLACE VIEW campus_flow_active AS
SELECT id,school_id,unit_id,stage,user_id,agent_id FROM campus_flow_delegate
WHERE revoked_at IS NULL AND starts_at<=UTC_TIMESTAMP(3) AND ends_at>UTC_TIMESTAMP(3);

-- Never let a proxy approve their own application or another step of the same revision.
CREATE OR REPLACE VIEW campus_flow_assignment AS
SELECT a.school_id,a.revision_id,a.stage,a.user_id AS principal_id,a.actor_name,
    IF(other_step.user_id IS NULL,COALESCE(d.agent_id,a.user_id),a.user_id) AS user_id,
    IF(other_step.user_id IS NULL,d.id,NULL) AS delegate_id
FROM campus_assignment a
JOIN campus_claim_revision c ON c.school_id=a.school_id AND c.id=a.revision_id
LEFT JOIN campus_flow_active d ON d.school_id=a.school_id AND d.unit_id=c.unit_id AND d.stage=a.stage
    AND d.user_id=a.user_id AND c.state='in_review' AND a.stage>=c.current_stage AND d.agent_id<>c.submitter_id
LEFT JOIN campus_assignment other_step ON other_step.school_id=a.school_id AND other_step.revision_id=a.revision_id
    AND other_step.user_id=d.agent_id;

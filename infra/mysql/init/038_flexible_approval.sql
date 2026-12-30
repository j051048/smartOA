-- Keep each submission's policy independent of later edits to the live rule.
CREATE TABLE IF NOT EXISTS campus_flow_rule (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    unit_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    name VARCHAR(40) NOT NULL,
    enabled BOOLEAN NOT NULL,
    category VARCHAR(32) NOT NULL,
    min_cents BIGINT UNSIGNED NOT NULL,
    max_cents BIGINT UNSIGNED NULL,
    stages_json JSON NOT NULL,
    co_json JSON NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_flow_rule_scope (school_id,id),
    KEY ix_flow_match (school_id,unit_id,enabled,category,min_cents),
    FOREIGN KEY (school_id,unit_id) REFERENCES campus_org_unit(school_id,id),
    CHECK (version_no>0 AND enabled IN (0,1) AND (max_cents IS NULL OR max_cents>min_cents)),
    CHECK (category IN ('*','procurement','repair','rental','service','travel')),
    CHECK (JSON_TYPE(stages_json)='ARRAY' AND JSON_TYPE(co_json)='ARRAY')
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_flow_snapshot (
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    rule_id BIGINT UNSIGNED NULL,
    version_no INT UNSIGNED NOT NULL,
    rule_name VARCHAR(40) NOT NULL,
    stages_json JSON NOT NULL,
    co_json JSON NOT NULL,
    PRIMARY KEY (school_id,revision_id),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_claim_revision(school_id,id),
    FOREIGN KEY (school_id,rule_id) REFERENCES campus_flow_rule(school_id,id),
    CHECK (JSON_TYPE(stages_json)='ARRAY' AND JSON_TYPE(co_json)='ARRAY')
) ENGINE=InnoDB;

-- Local development replays migrations on startup. Slot zero preserves all existing rows.
SET @flow_assignment_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
        AND table_name='campus_assignment' AND column_name='slot'),
    'DO 0',
    'ALTER TABLE campus_assignment
        ADD COLUMN slot TINYINT UNSIGNED NOT NULL DEFAULT 0,
        ADD COLUMN kind ENUM(''primary'',''co'',''added'') NOT NULL DEFAULT ''primary'',
        ADD COLUMN reason VARCHAR(200) NOT NULL DEFAULT '''',
        DROP PRIMARY KEY, ADD PRIMARY KEY (school_id,revision_id,stage,slot),
        ADD CONSTRAINT ck_assignment_slot CHECK ((slot=0)=(kind=''primary''))'
);
PREPARE flow_assignments FROM @flow_assignment_sql;
EXECUTE flow_assignments;
DEALLOCATE PREPARE flow_assignments;

SET @flow_signature_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
        AND table_name='campus_approval_record' AND column_name='slot'),
    'DO 0',
    'ALTER TABLE campus_approval_record
        ADD COLUMN slot TINYINT UNSIGNED NOT NULL DEFAULT 0,
        DROP PRIMARY KEY, ADD PRIMARY KEY (school_id,revision_id,stage,slot),
        ADD UNIQUE KEY uq_flow_signature (school_id,revision_id,actor_id)'
);
PREPARE flow_signatures FROM @flow_signature_sql;
EXECUTE flow_signatures;
DEALLOCATE PREPARE flow_signatures;

-- The last required sign-off may now be finance, a supervisor or the principal.
SET @flow_revision_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.table_constraints WHERE table_schema=DATABASE()
        AND table_name='campus_claim_revision' AND constraint_name='ck_revision_stage'),
    'ALTER TABLE campus_claim_revision DROP CHECK ck_revision_stage,
        ADD CONSTRAINT ck_flow_stage CHECK (
            (state=''draft'' AND current_stage=0) OR
            (state IN (''in_review'',''rejected'') AND current_stage BETWEEN 1 AND 4) OR
            (state=''approved'' AND current_stage BETWEEN 2 AND 4)
        )',
    'DO 0'
);
PREPARE flow_revisions FROM @flow_revision_sql;
EXECUTE flow_revisions;
DEALLOCATE PREPARE flow_revisions;

-- Confirmed signers stay frozen while other slots of the same stage are pending.
CREATE OR REPLACE VIEW campus_flow_assignment AS
SELECT a.school_id,a.revision_id,a.stage,a.user_id AS principal_id,a.actor_name,
    IF(other_step.user_id IS NULL,COALESCE(d.agent_id,a.user_id),a.user_id) AS user_id,
    IF(other_step.user_id IS NULL,d.id,NULL) AS delegate_id,
    a.slot,a.kind,a.reason,(p.actor_id IS NOT NULL) AS signed
FROM campus_assignment a
JOIN campus_claim_revision c ON c.school_id=a.school_id AND c.id=a.revision_id
LEFT JOIN campus_approval_record p ON p.school_id=a.school_id AND p.revision_id=a.revision_id
    AND p.stage=a.stage AND p.slot=a.slot
LEFT JOIN campus_flow_active d ON d.school_id=a.school_id AND d.unit_id=c.unit_id AND d.stage=a.stage
    AND d.user_id=a.user_id AND c.state='in_review' AND a.stage>=c.current_stage AND d.agent_id<>c.submitter_id
    AND p.actor_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM campus_finance_handover h WHERE h.school_id=a.school_id
        AND h.revision_id=a.revision_id AND h.to_id=d.agent_id)
LEFT JOIN campus_assignment other_step ON other_step.school_id=a.school_id AND other_step.revision_id=a.revision_id
    AND other_step.user_id=d.agent_id;

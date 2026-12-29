-- The signed reviewer and every completed approval stay immutable. History carries the
-- operator, reason, display names and time, this table links the exact accounts.
CREATE TABLE IF NOT EXISTS campus_finance_handover (
    history_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    revision_id BIGINT UNSIGNED NOT NULL,
    from_id BIGINT UNSIGNED NOT NULL,
    to_id BIGINT UNSIGNED NOT NULL,
    CHECK (from_id<>to_id),
    KEY ix_finance_transfer (school_id,revision_id,history_id),
    KEY ix_finance_actor (school_id,revision_id,to_id),
    FOREIGN KEY (history_id) REFERENCES campus_flow_history(id),
    FOREIGN KEY (school_id,revision_id) REFERENCES campus_finance_watch(school_id,revision_id),
    FOREIGN KEY (school_id,from_id) REFERENCES campus_user(school_id,id),
    FOREIGN KEY (school_id,to_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE OR REPLACE VIEW campus_finance_responsibility AS
SELECT w.school_id,w.revision_id,w.reviewer_id,w.checked_sources,w.notified_sources,w.monitoring,
    COALESCE(h.to_id,w.reviewer_id) AS owner_id,COALESCE(h.history_id,0) AS change_id
FROM campus_finance_watch w
LEFT JOIN campus_finance_handover h ON h.school_id=w.school_id AND h.revision_id=w.revision_id
    AND h.history_id=(SELECT MAX(prev.history_id) FROM campus_finance_handover prev
        WHERE prev.school_id=w.school_id AND prev.revision_id=w.revision_id);

-- A later delegation must not let a follow-up reviewer sign a different stage.
CREATE OR REPLACE VIEW campus_flow_assignment AS
SELECT a.school_id,a.revision_id,a.stage,a.user_id AS principal_id,a.actor_name,
    IF(other_step.user_id IS NULL,COALESCE(d.agent_id,a.user_id),a.user_id) AS user_id,
    IF(other_step.user_id IS NULL,d.id,NULL) AS delegate_id
FROM campus_assignment a
JOIN campus_claim_revision c ON c.school_id=a.school_id AND c.id=a.revision_id
LEFT JOIN campus_flow_active d ON d.school_id=a.school_id AND d.unit_id=c.unit_id AND d.stage=a.stage
    AND d.user_id=a.user_id AND c.state='in_review' AND a.stage>=c.current_stage AND d.agent_id<>c.submitter_id
    AND NOT EXISTS (SELECT 1 FROM campus_finance_handover h WHERE h.school_id=a.school_id
        AND h.revision_id=a.revision_id AND h.to_id=d.agent_id)
LEFT JOIN campus_assignment other_step ON other_step.school_id=a.school_id AND other_step.revision_id=a.revision_id
    AND other_step.user_id=d.agent_id;

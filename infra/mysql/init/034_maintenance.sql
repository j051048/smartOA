-- Local development replays migrations. Never rewrite an already upgraded enum.
SET @booking_state_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='campus_booking'
           AND column_name='state' AND column_type LIKE '%''expired''%'),
    'DO 0',
    'ALTER TABLE campus_booking MODIFY COLUMN state ENUM(''pending'',''returned'',''approved'',''cancelled'',''completed'',''expired'') NOT NULL,
        ADD KEY ix_booking_due(school_id,state,start_at,end_at)'
);
PREPARE booking_states FROM @booking_state_sql;
EXECUTE booking_states;
DEALLOCATE PREPARE booking_states;

-- System transitions have no human actor. Existing approval events retain their FK.
SET @booking_event_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='campus_booking_event'
           AND column_name='event_action' AND column_type LIKE '%''expire''%'),
    'DO 0',
    'ALTER TABLE campus_booking_event MODIFY COLUMN event_action ENUM(''create'',''approve'',''return'',''resubmit'',''cancel'',''link'',''complete'',''expire'') NOT NULL,
        MODIFY COLUMN actor_id BIGINT UNSIGNED NULL,
        ADD CONSTRAINT ck_booking_system_actor CHECK ((actor_id IS NULL)=(event_action IN (''complete'',''expire'')))'
);
PREPARE booking_events FROM @booking_event_sql;
EXECUTE booking_events;
DEALLOCATE PREPARE booking_events;

-- The attachment binding is by object key, not upload id. Index the protection check.
SET @attachment_index_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='campus_attachment'
           AND index_name='ix_attachment_object'),
    'DO 0',
    'ALTER TABLE campus_attachment ADD KEY ix_attachment_object(school_id,object_key)'
);
PREPARE attachment_index FROM @attachment_index_sql;
EXECUTE attachment_index;
DEALLOCATE PREPARE attachment_index;

CREATE TABLE IF NOT EXISTS campus_maintenance_run (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NULL,
    dry_run BOOLEAN NOT NULL,
    retention_days SMALLINT UNSIGNED NOT NULL,
    uploads BIGINT UNSIGNED NOT NULL,
    file_bytes BIGINT UNSIGNED NOT NULL,
    previews BIGINT UNSIGNED NOT NULL,
    sessions BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY ix_maintenance_school (school_id,id),
    KEY ix_maintenance_auto (school_id,actor_id,created_at),
    FOREIGN KEY (school_id) REFERENCES campus_school(id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
    CHECK (retention_days BETWEEN 1 AND 3650)
) ENGINE=InnoDB;

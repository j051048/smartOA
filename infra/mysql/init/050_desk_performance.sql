-- Account-specific shortcuts only. Never stores business content or login data.
CREATE TABLE IF NOT EXISTS campus_desk_preference (
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    view_key VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    service_keys VARCHAR(320) CHARACTER SET ascii NOT NULL,
    revision BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (school_id,user_id,view_key),
    FOREIGN KEY (school_id,user_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

SET @desk_index = IF(
    EXISTS(SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
        AND table_name='campus_archive' AND index_name='ix_archive_seek'),
    'DO 0', 'ALTER TABLE campus_archive ADD INDEX ix_archive_seek (school_id,archived_at,revision_id)'
);
PREPARE desk_idx FROM @desk_index;
EXECUTE desk_idx;
DEALLOCATE PREPARE desk_idx;

SET @desk_index = IF(
    EXISTS(SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
        AND table_name='campus_approval_record' AND index_name='ix_processed_actor'),
    'DO 0', 'ALTER TABLE campus_approval_record ADD INDEX ix_processed_actor (school_id,actor_id,revision_id,stage)'
);
PREPARE desk_idx FROM @desk_index;
EXECUTE desk_idx;
DEALLOCATE PREPARE desk_idx;

SET @desk_index = IF(
    EXISTS(SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
        AND table_name='campus_claim_revision' AND index_name='ix_desk_owner'),
    'DO 0', 'ALTER TABLE campus_claim_revision ADD INDEX ix_desk_owner (school_id,submitter_id,id)'
);
PREPARE desk_idx FROM @desk_index;
EXECUTE desk_idx;
DEALLOCATE PREPARE desk_idx;

SET @desk_index = IF(
    EXISTS(SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
        AND table_name='campus_claim_revision' AND index_name='ix_desk_pending'),
    'DO 0', 'ALTER TABLE campus_claim_revision ADD INDEX ix_desk_pending (school_id,state,current_stage,id)'
);
PREPARE desk_idx FROM @desk_index;
EXECUTE desk_idx;
DEALLOCATE PREPARE desk_idx;

SET @desk_index = IF(
    EXISTS(SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
        AND table_name='campus_attachment' AND index_name='ix_attachment_hash'),
    'DO 0', 'ALTER TABLE campus_attachment ADD INDEX ix_attachment_hash (school_id,content_sha256)'
);
PREPARE desk_idx FROM @desk_index;
EXECUTE desk_idx;
DEALLOCATE PREPARE desk_idx;

SET @desk_index = IF(
    EXISTS(SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
        AND table_name='campus_voucher_edit' AND index_name='ix_edit_number'),
    'DO 0', 'ALTER TABLE campus_voucher_edit ADD INDEX ix_edit_number (school_id,invoice_number)'
);
PREPARE desk_idx FROM @desk_index;
EXECUTE desk_idx;
DEALLOCATE PREPARE desk_idx;

-- Project the joined primary key. The equality in the INNER JOIN is unchanged,
-- but an outer user_id filter now probes one user instead of all school grants.
CREATE OR REPLACE SQL SECURITY INVOKER VIEW campus_food_effective AS
 SELECT d.school_id,d.hall_id,d.user_id AS owner_id,d.duty,u.id AS user_id
 FROM campus_food_duty d LEFT JOIN campus_food_proxy p ON p.school_id=d.school_id AND p.hall_id=d.hall_id
   AND p.owner_id=d.user_id AND DATE(UTC_TIMESTAMP()+INTERVAL 8 HOUR) BETWEEN p.start_day AND p.end_day
 JOIN campus_user u ON u.school_id=d.school_id AND u.id=COALESCE(p.agent_id,d.user_id)
 WHERE u.enabled AND EXISTS(SELECT 1 FROM campus_role_grant g WHERE g.school_id=u.school_id
       AND g.user_id=u.id AND g.unit_id=u.home_unit_id)
 AND NOT EXISTS(SELECT 1 FROM campus_role_grant x WHERE x.school_id=u.school_id AND x.user_id=u.id
       AND x.unit_id=u.home_unit_id AND x.role_code IN ('vendor','repairer','super_admin'));

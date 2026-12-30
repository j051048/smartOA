SET @followup_wx_sql = IF(
 EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='campus_wx_message'
        AND column_name='module' AND column_type LIKE '%''followup''%'),
 'DO 0',
 'ALTER TABLE campus_wx_message MODIFY COLUMN module ENUM(''claim'',''leave'',''repair'',''booking'',''meeting'',''announcement'',''food'',''meal'',''purchase'',''followup'') NOT NULL'
);
PREPARE followup_messages FROM @followup_wx_sql;
EXECUTE followup_messages;
DEALLOCATE PREPARE followup_messages;

CREATE TABLE IF NOT EXISTS campus_meeting_minutes (
    school_id BIGINT UNSIGNED NOT NULL,
    meeting_id BIGINT UNSIGNED NOT NULL,
    body TEXT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,meeting_id),
    FOREIGN KEY (school_id,meeting_id) REFERENCES campus_meeting(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_minute_request (
    school_id BIGINT UNSIGNED NOT NULL,
    meeting_id BIGINT UNSIGNED NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash BINARY(32) NOT NULL,
    PRIMARY KEY (school_id,meeting_id,request_id),
    FOREIGN KEY (school_id,meeting_id) REFERENCES campus_meeting_minutes(school_id,meeting_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_meeting_task (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    meeting_id BIGINT UNSIGNED NOT NULL,
    title VARCHAR(200) NOT NULL,
    assignee_id BIGINT UNSIGNED NOT NULL,
    assignee_name VARCHAR(60) NOT NULL,
    unit_name VARCHAR(80) NOT NULL,
    due_date DATE NOT NULL,
    state ENUM('pending','returned','submitted','accepted') NOT NULL DEFAULT 'pending',
    version_no INT UNSIGNED NOT NULL DEFAULT 1,
    assigned_version INT UNSIGNED NOT NULL DEFAULT 1,
    remind_count INT UNSIGNED NOT NULL DEFAULT 0,
    last_remind_at DATETIME(3),
    auto_sent BOOLEAN NOT NULL DEFAULT FALSE,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_meeting_task (school_id,id),
    KEY ix_follow_mine (school_id,assignee_id,state,due_date),
    KEY ix_follow_due (school_id,auto_sent,state,due_date),
    FOREIGN KEY (school_id,meeting_id) REFERENCES campus_meeting_minutes(school_id,meeting_id),
    FOREIGN KEY (school_id,assignee_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_meeting_event (
    school_id BIGINT UNSIGNED NOT NULL,
    task_id BIGINT UNSIGNED NOT NULL,
    version_no INT UNSIGNED NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin,
    request_hash BINARY(32),
    action_code ENUM('assign','feedback','remind','auto','reassign','accept','return') NOT NULL,
    note VARCHAR(1000) NOT NULL,
    actor_id BIGINT UNSIGNED,
    actor_name VARCHAR(60) NOT NULL,
    assignee_name VARCHAR(60) NOT NULL,
    due_date DATE NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (school_id,task_id,version_no),
    UNIQUE KEY uq_meeting_event (school_id,task_id,actor_id,request_id),
    FOREIGN KEY (school_id,task_id) REFERENCES campus_meeting_task(school_id,id),
    FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_office_file (
    school_id BIGINT UNSIGNED NOT NULL,
    upload_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    announcement_id BIGINT UNSIGNED,
    meeting_id BIGINT UNSIGNED,
    minutes_id BIGINT UNSIGNED,
    task_id BIGINT UNSIGNED,
    version_no INT UNSIGNED,
    position_no TINYINT UNSIGNED NOT NULL,
    FOREIGN KEY (upload_id) REFERENCES campus_upload(id),
    FOREIGN KEY (school_id,announcement_id) REFERENCES campus_announcement(school_id,id),
    FOREIGN KEY (school_id,meeting_id) REFERENCES campus_meeting(school_id,id),
    FOREIGN KEY (school_id,minutes_id) REFERENCES campus_meeting_minutes(school_id,meeting_id),
    FOREIGN KEY (school_id,task_id,version_no) REFERENCES campus_meeting_event(school_id,task_id,version_no),
    CHECK ((announcement_id IS NOT NULL)+(meeting_id IS NOT NULL)+(minutes_id IS NOT NULL)+(task_id IS NOT NULL)=1),
    CHECK ((task_id IS NULL)=(version_no IS NULL))
) ENGINE=InnoDB;

-- Personal wall-clock times in Asia/Shanghai. Metadata timestamps are UTC.
-- A cancelled item still owns its original request key so retries cannot recreate it.
CREATE TABLE IF NOT EXISTS campus_schedule (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    school_id BIGINT UNSIGNED NOT NULL,
    owner_id BIGINT UNSIGNED NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash BINARY(32) NOT NULL,
    version_no INT UNSIGNED NOT NULL DEFAULT 1,
    event_date DATE NOT NULL,
    start_time TIME NOT NULL,
    end_time TIME NOT NULL,
    title VARCHAR(80) NOT NULL,
    place VARCHAR(100) NOT NULL,
    note VARCHAR(500) NOT NULL,
    in_todo BOOLEAN NOT NULL,
    state ENUM('open','done','cancelled') NOT NULL DEFAULT 'open',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_schedule_request (school_id,owner_id,request_id),
    KEY ix_schedule_calendar (school_id,owner_id,event_date,start_time,id),
    KEY ix_schedule_tasks (school_id,owner_id,in_todo,state,event_date,start_time,id),
    FOREIGN KEY (school_id,owner_id) REFERENCES campus_user(school_id,id),
    CHECK (event_date BETWEEN '2000-01-01' AND '2099-12-31'),
    CHECK (start_time >= '00:00:00' AND end_time <= '23:59:00' AND start_time < end_time)
) ENGINE=InnoDB;

-- Preserve existing message rows and the numeric order of their enum members.
SET @food_message_sql = IF(
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
          AND table_name='campus_wx_message' AND column_name='module' AND column_type LIKE '%''food''%'),
  'DO 0',
  'ALTER TABLE campus_wx_message MODIFY COLUMN module ENUM(''claim'',''leave'',''repair'',''booking'',''meeting'',''announcement'',''food'') NOT NULL'
);
PREPARE campus_food_messages FROM @food_message_sql;
EXECUTE campus_food_messages;
DEALLOCATE PREPARE campus_food_messages;

CREATE TABLE IF NOT EXISTS campus_food_hall (
  school_id BIGINT UNSIGNED NOT NULL,
  id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(60) NOT NULL,
  PRIMARY KEY(school_id,id),
  UNIQUE(school_id,name),
  FOREIGN KEY(school_id) REFERENCES campus_school(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_food_duty (
  school_id BIGINT UNSIGNED NOT NULL,
  hall_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  duty ENUM('inspect','fix','review','lead') NOT NULL,
  PRIMARY KEY(school_id,hall_id,user_id),
  FOREIGN KEY(school_id,hall_id) REFERENCES campus_food_hall(school_id,id),
  FOREIGN KEY(school_id,user_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_food_case (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  school_id BIGINT UNSIGNED NOT NULL,
  hall_id BIGINT UNSIGNED NOT NULL,
  case_no VARCHAR(32) NOT NULL,
  owner_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_hash BINARY(32) NOT NULL,
  kind ENUM('feedback','inspection') NOT NULL,
  category VARCHAR(40) NOT NULL,
  description VARCHAR(500) NOT NULL,
  state ENUM('triage','rectify','verify','done','recorded') NOT NULL,
  version_no INT UNSIGNED NOT NULL DEFAULT 1,
  inspector_id BIGINT UNSIGNED,
  worker_id BIGINT UNSIGNED,
  hours_limit INT UNSIGNED NOT NULL DEFAULT 24,
  due_at DATETIME(3),
  reply VARCHAR(200) NOT NULL DEFAULT '',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE(school_id,id),
  UNIQUE(school_id,case_no),
  UNIQUE(school_id,owner_id,request_id),
  KEY ix_food_due(school_id,due_at),
  KEY ix_food_state(school_id,hall_id,state),
  FOREIGN KEY(school_id,hall_id) REFERENCES campus_food_hall(school_id,id),
  FOREIGN KEY(school_id,owner_id) REFERENCES campus_user(school_id,id),
  FOREIGN KEY(school_id,inspector_id) REFERENCES campus_user(school_id,id),
  FOREIGN KEY(school_id,worker_id) REFERENCES campus_user(school_id,id),
  CHECK ((due_at IS NULL)=(state IN ('recorded','done'))),
  CHECK (state IN ('triage','recorded') OR (worker_id IS NOT NULL AND inspector_id IS NOT NULL)),
  CHECK (hours_limit BETWEEN 1 AND 168)
) ENGINE=InnoDB;

-- A stage transition and each of the two reminders get different immutable keys.
CREATE TABLE IF NOT EXISTS campus_food_event (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  school_id BIGINT UNSIGNED NOT NULL,
  case_id BIGINT UNSIGNED NOT NULL,
  version_no INT UNSIGNED NOT NULL,
  action_code ENUM('create','assign','fix','reject','pass','remind','auto') NOT NULL,
  actor_id BIGINT UNSIGNED,
  actor_name VARCHAR(60) NOT NULL,
  note VARCHAR(500) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE(school_id,id),
  UNIQUE(school_id,case_id,version_no,action_code),
  FOREIGN KEY(school_id,case_id) REFERENCES campus_food_case(school_id,id),
  FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
  CHECK ((actor_id IS NULL)=(action_code='auto'))
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_food_file (
  school_id BIGINT UNSIGNED NOT NULL,
  upload_id BIGINT UNSIGNED NOT NULL,
  event_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY(school_id,upload_id),
  FOREIGN KEY(upload_id) REFERENCES campus_upload(id),
  FOREIGN KEY(school_id,event_id) REFERENCES campus_food_event(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_food_bulletin (
  school_id BIGINT UNSIGNED NOT NULL,
  hall_id BIGINT UNSIGNED NOT NULL,
  service_day DATE NOT NULL,
  version_no INT UNSIGNED NOT NULL,
  bulletin VARCHAR(300) NOT NULL,
  actor_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY(school_id,hall_id,service_day,version_no),
  FOREIGN KEY(school_id,hall_id) REFERENCES campus_food_hall(school_id,id),
  FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

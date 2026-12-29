-- A reminder never advances the business version. Progress may increment version_no
-- without changing stage_version. Concurrent timers and repeated clicks share one key.
CREATE TABLE IF NOT EXISTS campus_repair_reminder (
  school_id BIGINT UNSIGNED NOT NULL,
  repair_id BIGINT UNSIGNED NOT NULL,
  stage_version INT UNSIGNED NOT NULL,
  version_no INT UNSIGNED NOT NULL,
  stage VARCHAR(20) CHARACTER SET ascii NOT NULL,
  automatic BOOLEAN NOT NULL,
  recipient_id BIGINT UNSIGNED,
  actor_id BIGINT UNSIGNED,
  actor_name VARCHAR(60) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id,repair_id,stage_version,automatic),
  FOREIGN KEY (school_id,repair_id,stage_version) REFERENCES campus_repair_event(school_id,repair_id,version_no),
  FOREIGN KEY (school_id,repair_id,version_no) REFERENCES campus_repair_event(school_id,repair_id,version_no),
  FOREIGN KEY (school_id,actor_id) REFERENCES campus_user(school_id,id),
  FOREIGN KEY (school_id,recipient_id) REFERENCES campus_user(school_id,id),
  CHECK (stage_version<=version_no),
  CHECK ((actor_id IS NULL)=automatic)
) ENGINE=InnoDB;

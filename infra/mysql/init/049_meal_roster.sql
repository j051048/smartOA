-- The post is a snapshot. Never infer a historical school representative from today's grants.
SET @meal_post_sql = IF(
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
    AND table_name='campus_meal_shift' AND column_name='duty_post'),
  'DO 0',
  'ALTER TABLE campus_meal_shift ADD COLUMN duty_post ENUM(''staff'',''leader'',''teacher'') NOT NULL DEFAULT ''staff'''
);
PREPARE meal_post_change FROM @meal_post_sql;
EXECUTE meal_post_change;
DEALLOCATE PREPARE meal_post_change;

CREATE TABLE IF NOT EXISTS campus_meal_rotation (
  school_id BIGINT UNSIGNED NOT NULL,
  planner_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_hash BINARY(32) NOT NULL,
  services INT UNSIGNED NOT NULL,
  created_count INT UNSIGNED NOT NULL,
  vacancies INT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY(school_id,planner_id,request_id),
  FOREIGN KEY(school_id,planner_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

-- Requirements exist even if nobody has yet been scheduled. Closing preserves the original record.
CREATE TABLE IF NOT EXISTS campus_meal_requirement (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  school_id BIGINT UNSIGNED NOT NULL,
  hall_id BIGINT UNSIGNED NOT NULL,
  service_day DATE NOT NULL,
  meal ENUM('breakfast','lunch','dinner') NOT NULL,
  leaders TINYINT UNSIGNED NOT NULL,
  teachers TINYINT UNSIGNED NOT NULL,
  planner_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  version_no INT UNSIGNED NOT NULL DEFAULT 1,
  notified_by BIGINT UNSIGNED,
  notified_at DATETIME(3),
  closed_by BIGINT UNSIGNED,
  closed_at DATETIME(3),
  reason VARCHAR(200) NOT NULL DEFAULT '',
  active_slot TINYINT GENERATED ALWAYS AS (IF(closed_at IS NULL,1,NULL)) STORED,
  UNIQUE KEY uq_meal_service (school_id,hall_id,service_day,meal,active_slot),
  FOREIGN KEY (school_id,hall_id) REFERENCES campus_food_hall(school_id,id),
  FOREIGN KEY (school_id,planner_id,request_id) REFERENCES campus_meal_rotation(school_id,planner_id,request_id),
  FOREIGN KEY (school_id,notified_by) REFERENCES campus_user(school_id,id),
  FOREIGN KEY (school_id,closed_by) REFERENCES campus_user(school_id,id),
  CHECK (leaders BETWEEN 1 AND 5 AND teachers BETWEEN 0 AND 5),
  CHECK ((closed_by IS NULL)=(closed_at IS NULL)),
  CHECK ((notified_by IS NULL)=(notified_at IS NULL))
) ENGINE=InnoDB;

-- Append to the existing enum, preserving all previous module numbers.
SET @meal_message_sql = IF(
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
      AND table_name='campus_wx_message' AND column_name='module' AND column_type LIKE '%''meal''%'),
  'DO 0',
  'ALTER TABLE campus_wx_message MODIFY COLUMN module ENUM(''claim'',''leave'',''repair'',''booking'',''meeting'',''announcement'',''food'',''meal'') NOT NULL'
);
PREPARE campus_meal_messages FROM @meal_message_sql;
EXECUTE campus_meal_messages;
DEALLOCATE PREPARE campus_meal_messages;

CREATE TABLE IF NOT EXISTS campus_food_proxy (
  school_id BIGINT UNSIGNED NOT NULL,
  hall_id BIGINT UNSIGNED NOT NULL,
  owner_id BIGINT UNSIGNED NOT NULL,
  agent_id BIGINT UNSIGNED NOT NULL,
  start_day DATE NOT NULL,
  end_day DATE NOT NULL,
  authorization_version BIGINT UNSIGNED NOT NULL,
  handed_over BOOLEAN NOT NULL DEFAULT FALSE,
  returned BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY(school_id,hall_id,owner_id),
  UNIQUE(school_id,hall_id,agent_id),
  FOREIGN KEY(school_id,hall_id,owner_id) REFERENCES campus_food_duty(school_id,hall_id,user_id),
  FOREIGN KEY(school_id,agent_id) REFERENCES campus_user(school_id,id),
  CHECK (owner_id<>agent_id AND DATEDIFF(end_day,start_day) BETWEEN 0 AND 365)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_food_authorization (
  school_id BIGINT UNSIGNED NOT NULL,
  version_no BIGINT UNSIGNED NOT NULL,
  hall_id BIGINT UNSIGNED NOT NULL,
  actor_id BIGINT UNSIGNED NOT NULL,
  owner_id BIGINT UNSIGNED NOT NULL,
  target_id BIGINT UNSIGNED,
  action_code ENUM('grant','revoke','delegate','restore','replace') NOT NULL,
  summary VARCHAR(320) NOT NULL,
  reason VARCHAR(200) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY(school_id,version_no),
  FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
  FOREIGN KEY(school_id,hall_id) REFERENCES campus_food_hall(school_id,id)
) ENGINE=InnoDB;

-- Every permission check (including files, inbox and delayed delivery) uses the same live mapping.
CREATE OR REPLACE SQL SECURITY INVOKER VIEW campus_food_effective AS
 SELECT d.school_id,d.hall_id,d.user_id AS owner_id,d.duty,COALESCE(p.agent_id,d.user_id) AS user_id
 FROM campus_food_duty d LEFT JOIN campus_food_proxy p ON p.school_id=d.school_id AND p.hall_id=d.hall_id
   AND p.owner_id=d.user_id AND DATE(UTC_TIMESTAMP()+INTERVAL 8 HOUR) BETWEEN p.start_day AND p.end_day
 JOIN campus_user u ON u.school_id=d.school_id AND u.id=COALESCE(p.agent_id,d.user_id)
 WHERE u.enabled AND EXISTS(SELECT 1 FROM campus_role_grant g WHERE g.school_id=u.school_id
       AND g.user_id=u.id AND g.unit_id=u.home_unit_id)
 AND NOT EXISTS(SELECT 1 FROM campus_role_grant x WHERE x.school_id=u.school_id AND x.user_id=u.id
       AND x.unit_id=u.home_unit_id AND x.role_code IN ('vendor','repairer','super_admin'));

CREATE OR REPLACE SQL SECURITY INVOKER VIEW campus_food_routed AS
 SELECT c.*,COALESCE(r.user_id,c.worker_id) AS current_worker,
   (SELECT JSON_ARRAYAGG(e.actor_id) FROM campus_food_event e
    WHERE e.school_id=c.school_id AND e.case_id=c.id AND e.action_code IN ('assign','fix')) AS contributors
 FROM campus_food_case c LEFT JOIN campus_food_effective r ON r.school_id=c.school_id
   AND r.hall_id=c.hall_id AND r.owner_id=c.worker_id AND r.duty='fix' AND c.state IN ('rectify','verify');

CREATE TABLE IF NOT EXISTS campus_meal_shift (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  school_id BIGINT UNSIGNED NOT NULL,
  hall_id BIGINT UNSIGNED NOT NULL,
  service_day DATE NOT NULL,
  meal ENUM('breakfast','lunch','dinner') NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  planner_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_user BIGINT UNSIGNED NOT NULL,
  state ENUM('scheduled','submitted','abnormal','cancelled') NOT NULL DEFAULT 'scheduled',
  version_no INT UNSIGNED NOT NULL DEFAULT 1,
  record_note VARCHAR(500) NOT NULL DEFAULT '',
  submitted_at DATETIME(3),
  case_id BIGINT UNSIGNED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  active_user BIGINT UNSIGNED GENERATED ALWAYS AS (IF(state='cancelled',NULL,user_id)) STORED,
  UNIQUE(school_id,id),
  UNIQUE(school_id,planner_id,request_id),
  UNIQUE(school_id,service_day,meal,active_user),
  UNIQUE(school_id,case_id),
  KEY ix_meal_user(school_id,user_id,service_day),
  KEY ix_meal_hall(school_id,hall_id,service_day),
  FOREIGN KEY(school_id,hall_id) REFERENCES campus_food_hall(school_id,id),
  FOREIGN KEY(school_id,user_id) REFERENCES campus_user(school_id,id),
  FOREIGN KEY(school_id,planner_id) REFERENCES campus_user(school_id,id),
  FOREIGN KEY(school_id,case_id) REFERENCES campus_food_case(school_id,id),
  CHECK ((submitted_at IS NOT NULL)=(state IN ('submitted','abnormal'))),
  CHECK ((case_id IS NOT NULL)=(state='abnormal'))
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_meal_event (
  school_id BIGINT UNSIGNED NOT NULL,
  shift_id BIGINT UNSIGNED NOT NULL,
  version_no INT UNSIGNED NOT NULL,
  action_code ENUM('plan','change','cancel','submit','remind','auto') NOT NULL,
  actor_id BIGINT UNSIGNED,
  user_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(200) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY(school_id,shift_id,version_no,action_code),
  FOREIGN KEY(school_id,shift_id) REFERENCES campus_meal_shift(school_id,id),
  FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
  FOREIGN KEY(school_id,user_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

-- Only ordinary meal records bind photos here. Abnormal ones reuse the linked food event.
CREATE TABLE IF NOT EXISTS campus_meal_file (
  school_id BIGINT UNSIGNED NOT NULL,
  shift_id BIGINT UNSIGNED NOT NULL,
  upload_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY(school_id,upload_id),
  FOREIGN KEY(school_id,shift_id) REFERENCES campus_meal_shift(school_id,id),
  FOREIGN KEY(upload_id) REFERENCES campus_upload(id)
) ENGINE=InnoDB;

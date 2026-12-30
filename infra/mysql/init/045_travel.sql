SET @travel_wx_sql = IF(
 EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='campus_wx_message'
        AND column_name='module' AND column_type LIKE '%''travel''%'),
 'DO 0',
 'ALTER TABLE campus_wx_message MODIFY COLUMN module ENUM(''claim'',''leave'',''repair'',''booking'',''meeting'',''announcement'',''food'',''meal'',''purchase'',''followup'',''travel'') NOT NULL'
);
PREPARE travel_messages FROM @travel_wx_sql;
EXECUTE travel_messages;
DEALLOCATE PREPARE travel_messages;

CREATE TABLE IF NOT EXISTS campus_travel_policy (
 school_id BIGINT UNSIGNED NOT NULL,
 version_no INT UNSIGNED NOT NULL,
 lodging_cents BIGINT UNSIGNED NOT NULL,
 meal_cents BIGINT UNSIGNED NOT NULL,
 local_cents BIGINT UNSIGNED NOT NULL,
 max_days SMALLINT UNSIGNED NOT NULL,
 advance_percent TINYINT UNSIGNED NOT NULL,
 note VARCHAR(500) NOT NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(school_id,version_no),
 FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
 CHECK(max_days BETWEEN 1 AND 365 AND advance_percent<=100 AND version_no>0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_travel (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 travel_no VARCHAR(24) NOT NULL,
 owner_id BIGINT UNSIGNED NOT NULL,
 unit_id BIGINT UNSIGNED NOT NULL,
 head_id BIGINT UNSIGNED NOT NULL,
 finance_id BIGINT UNSIGNED NOT NULL,
 principal_id BIGINT UNSIGNED NOT NULL,
 cashier_id BIGINT UNSIGNED,
 request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_hash BINARY(32) NOT NULL,
 policy_version INT UNSIGNED NOT NULL,
 origin VARCHAR(80) NOT NULL,
 destination VARCHAR(80) NOT NULL,
 start_day DATE NOT NULL,
 end_day DATE NOT NULL,
 reason VARCHAR(500) NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 advance_cents BIGINT UNSIGNED NOT NULL,
 held_cents BIGINT UNSIGNED NOT NULL,
 budget_year SMALLINT UNSIGNED NOT NULL,
 budget_version INT UNSIGNED NOT NULL,
 project_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 warning BOOLEAN NOT NULL,
 current_claim BIGINT UNSIGNED,
 abandoned BOOLEAN NOT NULL DEFAULT FALSE,
 state ENUM('pending','finance','leader','advance','active','reviewing','returned','supplement','refund','verifyRefund','posting','closed','rejected','cancelled') NOT NULL,
 version_no INT UNSIGNED NOT NULL DEFAULT 0,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE(school_id,id),
 UNIQUE(school_id,owner_id,request_id),
 UNIQUE(school_id,travel_no),
 UNIQUE(school_id,current_claim),
 KEY ix_trip_budget(school_id,budget_year,project_code),
 FOREIGN KEY(school_id,owner_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(school_id,head_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(school_id,finance_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(school_id,principal_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(school_id,cashier_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(school_id,current_claim) REFERENCES campus_claim_revision(school_id,id),
 FOREIGN KEY(school_id,policy_version) REFERENCES campus_travel_policy(school_id,version_no),
 FOREIGN KEY(school_id,budget_year,budget_version,project_code) REFERENCES campus_budget_project(school_id,budget_year,version_no,project_code),
 CHECK(start_day<=end_day AND amount_cents>0 AND advance_cents<=amount_cents AND held_cents<=amount_cents),
 CHECK(owner_id NOT IN (head_id,finance_id,principal_id) AND head_id<>finance_id AND head_id<>principal_id AND finance_id<>principal_id),
 CHECK(cashier_id IS NULL OR cashier_id NOT IN (owner_id,head_id,finance_id,principal_id))
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_travel_claim (
 school_id BIGINT UNSIGNED NOT NULL,
 travel_id BIGINT UNSIGNED NOT NULL,
 revision_id BIGINT UNSIGNED NOT NULL,
 expense_json JSON NOT NULL,
 PRIMARY KEY(school_id,revision_id),
 FOREIGN KEY(school_id,travel_id) REFERENCES campus_travel(school_id,id),
 FOREIGN KEY(school_id,revision_id) REFERENCES campus_claim_revision(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_travel_fund (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 travel_id BIGINT UNSIGNED NOT NULL,
 kind ENUM('hold','release') NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 available_after_cents BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY(school_id,travel_id) REFERENCES campus_travel(school_id,id),
 FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
 CHECK(amount_cents>0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_travel_event (
 school_id BIGINT UNSIGNED NOT NULL,
 travel_id BIGINT UNSIGNED NOT NULL,
 version_no INT UNSIGNED NOT NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 action_label VARCHAR(100) NOT NULL,
 note VARCHAR(500) NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(school_id,travel_id,version_no),
 FOREIGN KEY(school_id,travel_id) REFERENCES campus_travel(school_id,id),
 FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_travel_money (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 travel_id BIGINT UNSIGNED NOT NULL,
 kind ENUM('advance','supplement','refund') NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 bank_ref VARCHAR(64) CHARACTER SET ascii NOT NULL,
 bank_day DATE NOT NULL,
 upload_id BIGINT UNSIGNED NOT NULL,
 file_hash BINARY(32) NOT NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 state ENUM('pending','confirmed','denied') NOT NULL,
 active_ref VARCHAR(64) CHARACTER SET ascii GENERATED ALWAYS AS (IF(state='denied',NULL,bank_ref)) STORED,
 active_hash BINARY(32) GENERATED ALWAYS AS (IF(state='denied',NULL,file_hash)) STORED,
 active_kind VARCHAR(16) GENERATED ALWAYS AS (IF(state='denied',NULL,kind)) STORED,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE(school_id,active_ref),
 UNIQUE(school_id,active_hash),
 UNIQUE(school_id,travel_id,active_kind),
 UNIQUE(upload_id),
 FOREIGN KEY(upload_id) REFERENCES campus_upload(id),
 FOREIGN KEY(school_id,travel_id) REFERENCES campus_travel(school_id,id),
 FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
 CHECK(amount_cents>0 AND (kind='refund' OR state='confirmed'))
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_travel_entry (
 school_id BIGINT UNSIGNED NOT NULL,
 travel_id BIGINT UNSIGNED NOT NULL,
 kind ENUM('advance','offset','supplement','refund') NOT NULL,
 voucher_no VARCHAR(40) NOT NULL,
 entry_date DATE NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 debit_code VARCHAR(40) NOT NULL,
 credit_code VARCHAR(40) NOT NULL,
 summary VARCHAR(160) NOT NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(school_id,travel_id,kind),
 UNIQUE(school_id,voucher_no),
 FOREIGN KEY(school_id,travel_id) REFERENCES campus_travel(school_id,id),
 FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
 CHECK(amount_cents>0 AND debit_code<>credit_code)
) ENGINE=InnoDB;

CREATE OR REPLACE SQL SECURITY INVOKER VIEW campus_budget_journal AS
 SELECT e.id,e.school_id,e.budget_year,c.unit_id,s.unit_name,e.project_code,p.name,c.claim_no,c.revision_no,
   e.kind,c.amount_cents,e.available_after_cents,e.actor_name,e.created_at,e.warning
 FROM campus_budget_entry e JOIN campus_claim_revision c ON c.school_id=e.school_id AND c.id=e.revision_id
 JOIN campus_submission s ON s.school_id=e.school_id AND s.revision_id=c.id
 JOIN campus_budget_project p ON p.school_id=e.school_id AND p.budget_year=e.budget_year
   AND p.version_no=e.version_no AND p.project_code=e.project_code
 UNION ALL
 SELECT f.id+1000000000000,f.school_id,c.budget_year,c.unit_id,o.name,c.project_code,p.name,c.purchase_no,1,
   f.kind,f.amount_cents,f.available_after_cents,u.display_name,f.created_at,c.warning
 FROM campus_purchase_fund f JOIN campus_purchase c ON c.school_id=f.school_id AND c.id=f.purchase_id
 JOIN campus_org_unit o ON o.school_id=c.school_id AND o.id=c.unit_id
 JOIN campus_user u ON u.school_id=f.school_id AND u.id=f.actor_id
 JOIN campus_budget_project p ON p.school_id=c.school_id AND p.budget_year=c.budget_year
   AND p.version_no=c.budget_version AND p.project_code=c.project_code
 UNION ALL
 SELECT f.id+2000000000000,f.school_id,c.budget_year,c.unit_id,o.name,c.project_code,p.name,c.travel_no,1,
   f.kind,f.amount_cents,f.available_after_cents,u.display_name,f.created_at,c.warning
 FROM campus_travel_fund f JOIN campus_travel c ON c.school_id=f.school_id AND c.id=f.travel_id
 JOIN campus_org_unit o ON o.school_id=c.school_id AND o.id=c.unit_id
 JOIN campus_user u ON u.school_id=f.school_id AND u.id=f.actor_id
 JOIN campus_budget_project p ON p.school_id=c.school_id AND p.budget_year=c.budget_year
   AND p.version_no=c.budget_version AND p.project_code=c.project_code;

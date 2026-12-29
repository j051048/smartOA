SET @purchase_wx_sql = IF(
 EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='campus_wx_message'
        AND column_name='module' AND column_type LIKE '%''purchase''%'),
 'DO 0',
 'ALTER TABLE campus_wx_message MODIFY COLUMN module ENUM(''claim'',''leave'',''repair'',''booking'',''meeting'',''announcement'',''food'',''meal'',''purchase'') NOT NULL'
);
PREPARE purchase_messages FROM @purchase_wx_sql;
EXECUTE purchase_messages;
DEALLOCATE PREPARE purchase_messages;

CREATE TABLE IF NOT EXISTS campus_purchase (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_no VARCHAR(24) NOT NULL,
 owner_id BIGINT UNSIGNED NOT NULL,
 unit_id BIGINT UNSIGNED NOT NULL,
 hall_id BIGINT UNSIGNED,
 head_id BIGINT UNSIGNED NOT NULL,
 finance_id BIGINT UNSIGNED NOT NULL,
 request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_hash BINARY(32) NOT NULL,
 title VARCHAR(100) NOT NULL,
 supplier VARCHAR(120) NOT NULL,
 reason VARCHAR(500) NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 held_cents BIGINT UNSIGNED NOT NULL,
 budget_year SMALLINT UNSIGNED NOT NULL,
 budget_version INT UNSIGNED NOT NULL,
 project_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 warning BOOLEAN NOT NULL,
 version_no INT UNSIGNED NOT NULL DEFAULT 1,
 state ENUM('pending','contract','review','active','cancelled','rejected','closed') NOT NULL,
 contract_id BIGINT UNSIGNED,
 contract_preview BIGINT UNSIGNED,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE(school_id,id),
 UNIQUE(school_id,purchase_no),
 UNIQUE(school_id,owner_id,request_id),
 KEY ix_purchase_budget(school_id,budget_year,project_code),
 FOREIGN KEY(school_id,owner_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(school_id,head_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(school_id,finance_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(school_id,hall_id) REFERENCES campus_food_hall(school_id,id),
 FOREIGN KEY(school_id,budget_year,budget_version,project_code) REFERENCES campus_budget_project(school_id,budget_year,version_no,project_code),
 FOREIGN KEY(school_id,contract_preview) REFERENCES campus_material_preview(school_id,id),
 FOREIGN KEY(contract_id) REFERENCES campus_upload(id),
 CHECK (amount_cents>0 AND held_cents<=amount_cents),
 CHECK (owner_id<>head_id AND owner_id<>finance_id AND head_id<>finance_id),
 CHECK (state NOT IN ('cancelled','rejected','closed') OR held_cents=0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_purchase_event (
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 version_no INT UNSIGNED NOT NULL,
 action_label VARCHAR(100) NOT NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 note VARCHAR(500) NOT NULL,
 upload_id BIGINT UNSIGNED,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(school_id,purchase_id,version_no),
 UNIQUE(school_id,upload_id),
 FOREIGN KEY(school_id,purchase_id) REFERENCES campus_purchase(school_id,id),
 FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(upload_id) REFERENCES campus_upload(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_purchase_invoice (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 invoice_no VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 upload_id BIGINT UNSIGNED NOT NULL,
 file_hash BINARY(32) NOT NULL,
 preview_id BIGINT UNSIGNED NOT NULL,
 state ENUM('pending','returned','verified','claimed','rejected','settled') NOT NULL DEFAULT 'pending',
 current_claim BIGINT UNSIGNED,
 active_no VARCHAR(20) GENERATED ALWAYS AS (IF(state='returned',NULL,invoice_no)) STORED,
 active_hash BINARY(32) GENERATED ALWAYS AS (IF(state='returned',NULL,file_hash)) STORED,
 UNIQUE(school_id,purchase_id,id),
 UNIQUE(school_id,active_no),
 UNIQUE(school_id,active_hash),
 UNIQUE(school_id,current_claim),
 FOREIGN KEY(school_id,purchase_id) REFERENCES campus_purchase(school_id,id),
 FOREIGN KEY(school_id,preview_id) REFERENCES campus_material_preview(school_id,id),
 FOREIGN KEY(school_id,current_claim) REFERENCES campus_claim_revision(school_id,id),
 FOREIGN KEY(upload_id) REFERENCES campus_upload(id),
 CHECK(amount_cents>0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_purchase_batch (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 batch_no VARCHAR(40) NOT NULL,
 batch_key BINARY(32) NOT NULL,
 service_day DATE NOT NULL,
 items VARCHAR(300) NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 receipt_id BIGINT UNSIGNED NOT NULL,
 receipt_preview BIGINT UNSIGNED NOT NULL,
 receipt_hash BINARY(32) NOT NULL,
 status ENUM('pending','accepted','returned') NOT NULL DEFAULT 'pending',
 invoice_id BIGINT UNSIGNED,
 active_key BINARY(32) GENERATED ALWAYS AS (IF(status='returned',NULL,batch_key)) STORED,
 active_receipt BINARY(32) GENERATED ALWAYS AS (IF(status='returned',NULL,receipt_hash)) STORED,
 UNIQUE(school_id,active_key),
 UNIQUE(school_id,active_receipt),
 FOREIGN KEY(school_id,purchase_id) REFERENCES campus_purchase(school_id,id),
 FOREIGN KEY(school_id,purchase_id,invoice_id) REFERENCES campus_purchase_invoice(school_id,purchase_id,id),
 FOREIGN KEY(receipt_id) REFERENCES campus_upload(id),
 FOREIGN KEY(school_id,receipt_preview) REFERENCES campus_material_preview(school_id,id),
 CHECK(amount_cents>0 AND (status='accepted' OR invoice_id IS NULL))
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_purchase_claim (
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 invoice_id BIGINT UNSIGNED NOT NULL,
 revision_id BIGINT UNSIGNED NOT NULL,
 PRIMARY KEY(school_id,revision_id),
 FOREIGN KEY(school_id,purchase_id,invoice_id) REFERENCES campus_purchase_invoice(school_id,purchase_id,id),
 FOREIGN KEY(school_id,revision_id) REFERENCES campus_claim_revision(school_id,id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_purchase_fund (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 kind ENUM('hold','release') NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 available_after_cents BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY(school_id,purchase_id) REFERENCES campus_purchase(school_id,id),
 FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
 CHECK (amount_cents>0)
) ENGINE=InnoDB;

-- The original signers are retained while the effective approver follows current delegation dates.
CREATE OR REPLACE SQL SECURITY INVOKER VIEW campus_purchase_current AS
 SELECT p.*,COALESCE(d.agent_id,p.head_id) approver,COALESCE(f.agent_id,p.finance_id) reviewer,
   u.display_name person,o.name unit_name,h.name hall_name,b.name project_name,
   COALESCE((SELECT SUM(x.amount_cents) FROM campus_purchase_batch x WHERE x.school_id=p.school_id
       AND x.purchase_id=p.id AND x.status='accepted'),0) accepted,
   COALESCE((SELECT SUM(x.amount_cents) FROM campus_purchase_invoice x WHERE x.school_id=p.school_id
       AND x.purchase_id=p.id AND x.state='claimed'),0) claiming,
   COALESCE((SELECT SUM(x.amount_cents) FROM campus_purchase_invoice x WHERE x.school_id=p.school_id
       AND x.purchase_id=p.id AND x.state='settled'),0) spent
 FROM campus_purchase p
 JOIN campus_user u ON u.school_id=p.school_id AND u.id=p.owner_id
 JOIN campus_org_unit o ON o.school_id=p.school_id AND o.id=p.unit_id
 JOIN campus_budget_project b ON b.school_id=p.school_id AND b.budget_year=p.budget_year
   AND b.version_no=p.budget_version AND b.project_code=p.project_code
 LEFT JOIN campus_food_hall h ON h.school_id=p.school_id AND h.id=p.hall_id
 LEFT JOIN campus_flow_active d ON d.school_id=p.school_id AND d.unit_id=p.unit_id AND d.stage=1
   AND d.user_id=p.head_id AND d.agent_id NOT IN (p.owner_id,p.finance_id)
 LEFT JOIN campus_flow_active f ON f.school_id=p.school_id AND f.unit_id=p.unit_id AND f.stage=2
   AND f.user_id=p.finance_id AND f.agent_id NOT IN (p.owner_id,p.head_id,COALESCE(d.agent_id,p.head_id));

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
   AND p.version_no=c.budget_version AND p.project_code=c.project_code;

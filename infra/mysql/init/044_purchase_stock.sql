-- Existing single-invoice links are historical input only. All new matching uses amount allocations.
CREATE TABLE IF NOT EXISTS campus_purchase_allocation (
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 invoice_id BIGINT UNSIGNED NOT NULL,
 batch_id BIGINT UNSIGNED NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 PRIMARY KEY(school_id,purchase_id,invoice_id,batch_id),
 FOREIGN KEY(school_id,purchase_id,invoice_id) REFERENCES campus_purchase_invoice(school_id,purchase_id,id),
 FOREIGN KEY(batch_id) REFERENCES campus_purchase_batch(id),
 KEY ix_allocation_batch(school_id,purchase_id,batch_id),
 CHECK(amount_cents>0)
) ENGINE=InnoDB;

INSERT INTO campus_purchase_allocation(school_id,purchase_id,invoice_id,batch_id,amount_cents)
 SELECT b.school_id,b.purchase_id,b.invoice_id,b.id,b.amount_cents FROM campus_purchase_batch b
 WHERE b.invoice_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM campus_purchase_allocation a
  WHERE a.school_id=b.school_id AND a.purchase_id=b.purchase_id AND a.invoice_id=b.invoice_id AND a.batch_id=b.id);

CREATE TABLE IF NOT EXISTS campus_purchase_credit (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 invoice_id BIGINT UNSIGNED NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 exchange BOOLEAN NOT NULL,
 state ENUM('pending','approved','denied') NOT NULL DEFAULT 'pending',
 note VARCHAR(500) NOT NULL,
 opinion VARCHAR(500) NOT NULL DEFAULT '',
 reviewer_id BIGINT UNSIGNED,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 reviewed_at DATETIME(3),
 UNIQUE(school_id,purchase_id,invoice_id,id),
 FOREIGN KEY(school_id,purchase_id,invoice_id) REFERENCES campus_purchase_invoice(school_id,purchase_id,id),
 FOREIGN KEY(school_id,reviewer_id) REFERENCES campus_user(school_id,id),
 CHECK(amount_cents>0 AND (state='pending')=(reviewer_id IS NULL) AND (state='pending')=(reviewed_at IS NULL))
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_purchase_credit_part (
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 invoice_id BIGINT UNSIGNED NOT NULL,
 credit_id BIGINT UNSIGNED NOT NULL,
 batch_id BIGINT UNSIGNED NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 PRIMARY KEY(school_id,purchase_id,invoice_id,credit_id,batch_id),
 FOREIGN KEY(school_id,purchase_id,invoice_id,credit_id) REFERENCES campus_purchase_credit(school_id,purchase_id,invoice_id,id),
 FOREIGN KEY(school_id,purchase_id,invoice_id,batch_id) REFERENCES campus_purchase_allocation(school_id,purchase_id,invoice_id,batch_id),
 CHECK(amount_cents>0)
) ENGINE=InnoDB;

-- One uniqueness boundary for concurrent normal invoices, credit notes and replacements.
CREATE TABLE IF NOT EXISTS campus_purchase_paper (
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 invoice_id BIGINT UNSIGNED NOT NULL,
 credit_id BIGINT UNSIGNED,
 kind ENUM('blue','red','replacement') NOT NULL,
 upload_id BIGINT UNSIGNED PRIMARY KEY,
 preview_id BIGINT UNSIGNED NOT NULL,
 invoice_no VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 file_hash BINARY(32) NOT NULL,
 active BOOLEAN NOT NULL,
 active_no VARCHAR(20) GENERATED ALWAYS AS (IF(active,invoice_no,NULL)) STORED,
 active_hash BINARY(32) GENERATED ALWAYS AS (IF(active,file_hash,NULL)) STORED,
 UNIQUE(school_id,active_no),
 UNIQUE(school_id,active_hash),
 UNIQUE(school_id,credit_id,kind),
 FOREIGN KEY(school_id,purchase_id,invoice_id) REFERENCES campus_purchase_invoice(school_id,purchase_id,id),
 FOREIGN KEY(school_id,purchase_id,invoice_id,credit_id) REFERENCES campus_purchase_credit(school_id,purchase_id,invoice_id,id),
 FOREIGN KEY(upload_id) REFERENCES campus_upload(id),
 FOREIGN KEY(school_id,preview_id) REFERENCES campus_material_preview(school_id,id),
 CHECK((kind='blue')=(credit_id IS NULL))
) ENGINE=InnoDB;

INSERT INTO campus_purchase_paper(school_id,purchase_id,invoice_id,kind,upload_id,preview_id,invoice_no,file_hash,active)
 SELECT i.school_id,i.purchase_id,i.id,'blue',i.upload_id,i.preview_id,i.invoice_no,i.file_hash,i.state<>'returned'
 FROM campus_purchase_invoice i WHERE NOT EXISTS (SELECT 1 FROM campus_purchase_paper d WHERE d.upload_id=i.upload_id);

CREATE TABLE IF NOT EXISTS campus_stock_item (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 purchase_id BIGINT UNSIGNED NOT NULL,
 batch_id BIGINT UNSIGNED NOT NULL,
 position_no SMALLINT UNSIGNED NOT NULL,
 item_name VARCHAR(80) NOT NULL,
 specification VARCHAR(80) NOT NULL,
 unit VARCHAR(16) NOT NULL,
 quantity_milli BIGINT UNSIGNED NOT NULL,
 amount_cents BIGINT UNSIGNED NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE(school_id,id),
 UNIQUE(school_id,batch_id,position_no),
 FOREIGN KEY(school_id,purchase_id) REFERENCES campus_purchase(school_id,id),
 FOREIGN KEY(batch_id) REFERENCES campus_purchase_batch(id),
 CHECK(quantity_milli BETWEEN 1 AND 1000000000 AND amount_cents>0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS campus_stock_move (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 school_id BIGINT UNSIGNED NOT NULL,
 stock_id BIGINT UNSIGNED NOT NULL,
 version_no INT UNSIGNED NOT NULL,
 action_code ENUM('stockIn','issue','count') NOT NULL,
 before_milli BIGINT UNSIGNED NOT NULL,
 after_milli BIGINT UNSIGNED NOT NULL,
 actor_id BIGINT UNSIGNED NOT NULL,
 actor_name VARCHAR(60) NOT NULL,
 recipient_id BIGINT UNSIGNED,
 recipient_name VARCHAR(60) NOT NULL,
 note VARCHAR(500) NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE(school_id,stock_id,version_no),
 FOREIGN KEY(school_id,stock_id) REFERENCES campus_stock_item(school_id,id),
 FOREIGN KEY(school_id,actor_id) REFERENCES campus_user(school_id,id),
 FOREIGN KEY(school_id,recipient_id) REFERENCES campus_user(school_id,id),
 CHECK(before_milli<=1000000000 AND after_milli<=1000000000 AND
    (action_code='issue')=(recipient_id IS NOT NULL) AND
    (action_code<>'issue' OR after_milli<before_milli) AND
    (action_code<>'stockIn' OR (before_milli=0 AND after_milli>0)))
) ENGINE=InnoDB;

-- applied_cents is used for claims. A post-archive replacement consumes remaining credit capacity only.
CREATE OR REPLACE SQL SECURITY INVOKER VIEW campus_purchase_share AS
 SELECT a.school_id,a.purchase_id,a.invoice_id,a.batch_id,a.amount_cents,i.state,
  a.amount_cents-COALESCE(x.released,0) applied_cents,
  a.amount_cents-COALESCE(x.credited,0) remaining_cents
 FROM campus_purchase_allocation a JOIN campus_purchase_invoice i ON i.school_id=a.school_id
  AND i.purchase_id=a.purchase_id AND i.id=a.invoice_id
 LEFT JOIN (SELECT d.school_id,d.purchase_id,d.invoice_id,d.batch_id,
   SUM(IF(c.exchange,0,d.amount_cents)) released,SUM(d.amount_cents) credited
   FROM campus_purchase_credit_part d JOIN campus_purchase_credit c ON c.school_id=d.school_id AND c.id=d.credit_id
   WHERE c.state='approved' GROUP BY d.school_id,d.purchase_id,d.invoice_id,d.batch_id) x
   ON x.school_id=a.school_id AND x.purchase_id=a.purchase_id AND x.invoice_id=a.invoice_id AND x.batch_id=a.batch_id;

-- The original signers are retained while the effective approver follows current delegation dates.
CREATE OR REPLACE SQL SECURITY INVOKER VIEW campus_purchase_current AS
 SELECT p.*,COALESCE(d.agent_id,p.head_id) approver,COALESCE(f.agent_id,p.finance_id) reviewer,
   u.display_name person,o.name unit_name,h.name hall_name,b.name project_name,
   COALESCE((SELECT SUM(x.amount_cents) FROM campus_purchase_batch x WHERE x.school_id=p.school_id
       AND x.purchase_id=p.id AND x.status='accepted'),0) accepted,
   COALESCE((SELECT SUM(x.applied_cents) FROM campus_purchase_share x WHERE x.school_id=p.school_id
       AND x.purchase_id=p.id AND x.state='claimed'),0) claiming,
   COALESCE((SELECT SUM(x.applied_cents) FROM campus_purchase_share x WHERE x.school_id=p.school_id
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

-- Synthetic pre-evidence history. Only scripts/scale-check.mjs may seed its verified 13416 instance.
-- Ten digits cross-joined to avoid recursive CTE limits and large files.
CREATE TEMPORARY TABLE digits(d INT PRIMARY KEY);
INSERT INTO digits VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9);
CREATE TEMPORARY TABLE seq(n INT PRIMARY KEY);
INSERT INTO seq WITH RECURSIVE ten(d) AS (SELECT 0 UNION ALL SELECT d+1 FROM ten WHERE d<9)
 SELECT a.d+10*b.d+100*c.d+1000*e.d FROM ten a CROSS JOIN ten b CROSS JOIN ten c CROSS JOIN ten e;
SET @policy=(SELECT MAX(id) FROM campus_rule_version WHERE school_id=1);
SET @finance=(SELECT id FROM campus_user WHERE staff_code='finance' AND school_id=1);
SET @principal=(SELECT id FROM campus_user WHERE staff_code='principal' AND school_id=1);
START TRANSACTION;
INSERT INTO campus_org_unit(id,school_id,parent_id,code,name)
 SELECT n+100,1,1,CONCAT('SCALE_',n),CONCAT('压测部门',LPAD(n,3,'0')) FROM seq WHERE n<100;
INSERT INTO campus_user(id,school_id,home_unit_id,staff_code,display_name)
 SELECT n+10000,1,100+MOD(n,100),CONCAT('scale_t',n),CONCAT('模拟教师',LPAD(n,5,'0')) FROM seq;
INSERT INTO campus_user(id,school_id,home_unit_id,staff_code,display_name)
 SELECT n+20000,1,100+MOD(n,100),CONCAT('scale_h',n),CONCAT('模拟审批人',n) FROM seq WHERE n<200;
INSERT INTO campus_role_grant(school_id,user_id,unit_id,role_code)
 SELECT 1,id,home_unit_id,IF(id<20000,'teacher',IF(id<20100,'department_head','supervising_leader'))
 FROM campus_user WHERE school_id=1 AND id BETWEEN 10000 AND 20199;
COMMIT;

SET @series='BX-S', @origin='2024-01-01', @first=100000;
-- Per-batch writes are atomic. Restarting resumes at the first missing batch.
-- BATCH
START TRANSACTION;
INSERT INTO campus_claim_revision(id,school_id,claim_no,revision_no,submitter_id,unit_id,rule_version_id,category,amount_cents,state,current_stage,created_at)
 SELECT @first+@offset+n,1,CONCAT(@series,LPAD(@offset+n,11,'0')),1,10000+n,100+MOD(n,100),@policy,
 ELT(1+MOD(n,5),'procurement','repair','rental','service','travel'),100+MOD(@offset+n,99900),'approved',4,
 TIMESTAMPADD(MINUTE,n+@offset,@origin) FROM seq;
INSERT INTO campus_submission(school_id,revision_id,owner_id,request_id,request_hash,submitter_name,unit_name,title,description)
 SELECT 1,c.id,c.submitter_id,c.claim_no,UNHEX(SHA2(c.claim_no,256)),u.display_name,o.name,
 CONCAT('历史材料采购 ',CONVERT(c.claim_no USING utf8mb4)),'批量生成的隔离档案索引，不含真实票据'
 FROM campus_claim_revision c JOIN campus_user u ON u.id=c.submitter_id JOIN campus_org_unit o ON o.id=c.unit_id
 WHERE c.id BETWEEN @first+@offset AND @first+9999+@offset;
INSERT INTO campus_assignment(school_id,revision_id,stage,user_id,actor_name)
 SELECT 1,c.id,d.d,u.id,u.display_name FROM campus_claim_revision c
 CROSS JOIN digits d JOIN campus_user u ON u.id=ELT(d.d,c.unit_id+19900,@finance,c.unit_id+20000,@principal)
 WHERE d.d BETWEEN 1 AND 4 AND c.id BETWEEN @first+@offset AND @first+9999+@offset;
INSERT INTO campus_approval_record(school_id,revision_id,stage,actor_id,decision,opinion,decided_at)
 SELECT 1,revision_id,stage,user_id,'approved','隔离历史审批',TIMESTAMPADD(MINUTE,revision_id-@first+stage,@origin)
 FROM campus_assignment WHERE school_id=1 AND revision_id BETWEEN @first+@offset AND @first+9999+@offset;
INSERT INTO campus_archive(school_id,revision_id,claim_no,archive_no,archived_at)
 SELECT 1,id,claim_no,CONCAT('DA-',SUBSTRING(claim_no,4)),TIMESTAMPADD(MINUTE,5,created_at)
 FROM campus_claim_revision WHERE id BETWEEN @first+@offset AND @first+9999+@offset;
COMMIT;

// Only used by the isolated school rehearsal. Historical rows avoid a production time override.
import assert from 'node:assert/strict'
import {createPublicKey} from 'node:crypto'
import {reconcileStatement} from './statement-check.mjs'

const schoolCode='schooltest'
export const previousMonth=current=>new Date(Date.parse(current+'-01T00:00:00Z')-86400000).toISOString().slice(0,7)
const statement='admin/commercial/statement'
// Company signatures are real. Only the past school rows are synthetic, as school imports reject expired grants.
export function historicalSql({grant,credit,signed,topUp}){
  const {month}=grant
  assert.match(month,/^20\d\d-(0[1-9]|1[0-2])$/)
  for(const id of [grant.serial,credit.serial,credit.orderNo,credit.paymentRef])assert.match(id,/^[A-Za-z0-9_-]{3,64}$/)
  const file=Buffer.from(signed).toString('hex'),extra=Buffer.from(topUp).toString('hex')
  return `
START TRANSACTION;
SET @hist_root=(SELECT id FROM campus_user WHERE school_id=1 AND staff_code='school_admin'
  AND DATABASE()='campus_schooltest' AND @@port=13386 AND EXISTS(SELECT 1 FROM campus_school WHERE id=1 AND code='schooltest'));
SET @hist_teacher=(SELECT id FROM campus_user WHERE school_id=1 AND staff_code='qa_teacher');
SET @hist_leader=(SELECT id FROM campus_user WHERE school_id=1 AND staff_code='qa_principal');
SET @hist_month='${month}-01';
SET @hist_started='${month}-06 00:00:00';
INSERT INTO campus_point_plan (school_id,month_start,version_no,actor_id,actor_name,request_id,action_code,
  amount,base_points,extra_points,input_price,output_price,guide_price,invoice_price,receipt_price,contract_price,reason,created_at)
  VALUES(1,@hist_month,1,@hist_root,'QA','${grant.serial}','plan',85,85,0,5,15,7,2,3,4,'QA-OLD',@hist_month),
        (1,@hist_month,2,@hist_root,'QA','${credit.serial}','add',15,85,15,5,15,7,2,3,4,'QA-OLD',@hist_started);
INSERT INTO campus_license_grant (school_id,serial,month_start,version_no,kind,contract_code,plan_name,
  price_version,amount,amount_cents,signed_file,actor_id,created_at)
  VALUES(1,'${grant.serial}',@hist_month,1,'plan','QA-OLD','Annual','QA-001',85,0,CONVERT(UNHEX('${file}') USING utf8mb4),@hist_root,@hist_month);
INSERT INTO campus_credit_order(school_id,order_no,request_id,month_start,base_serial,amount,amount_cents,
  reason,actor_id,actor_name,created_at)
  VALUES(1,'${credit.orderNo}','QA-statement-order',@hist_month,'${grant.serial}',15,1000,'QA',@hist_root,'QA',@hist_started);
INSERT INTO campus_credit_review(school_id,order_no,decision,actor_id,actor_name,note,created_at)
  VALUES(1,'${credit.orderNo}','approve',@hist_leader,'QA leader','QA',@hist_started);
INSERT INTO campus_license_grant(school_id,serial,month_start,version_no,kind,contract_code,plan_name,
  price_version,order_no,payment_ref,amount,amount_cents,signed_file,actor_id,created_at)
  VALUES(1,'${credit.serial}',@hist_month,2,'credit','QA-OLD','Annual','QA-001','${credit.orderNo}','${credit.paymentRef}',
         15,1000,CONVERT(UNHEX('${extra}') USING utf8mb4),@hist_root,@hist_started);
INSERT INTO campus_agent_month (school_id,user_id,month_start,charged) VALUES(1,@hist_teacher,@hist_month,1);
INSERT INTO campus_agent_run (school_id,user_id,person,unit_id,unit_name,month_start,agent_code,charged,state,result_json,created_at,finished_at)
  SELECT 1,u.id,u.display_name,o.id,o.name,@hist_month,'guide',1,'success',JSON_ARRAY('QA'),@hist_started,@hist_started
  FROM campus_user u JOIN campus_org_unit o ON o.school_id=u.school_id AND o.id=u.home_unit_id
  WHERE u.school_id=1 AND u.id=@hist_teacher;
SET @hist_run=LAST_INSERT_ID();
INSERT INTO campus_agent_request (school_id,user_id,request_id,input_hash,run_id)
  VALUES(1,@hist_teacher,'QA-statement-guide',UNHEX(SHA2('synthetic-guide',256)),@hist_run);
INSERT INTO campus_point_event (school_id,source_type,source_id,month_start,version_no,user_id,person,unit_id,unit_name,
  service_code,model_name,expected_fields,created_at)
  SELECT 1,'agent',id,month_start,1,user_id,person,unit_id,unit_name,agent_code,'',0,created_at
  FROM campus_agent_run WHERE id=@hist_run AND school_id=1 AND user_id=@hist_teacher;
COMMIT;
`
}

export async function verifyHistorical({api,privateKey,expected,company,month,current}){
  const get=statement+'?month='+month,download=statement+'/export?month='+month
  const body={month,version:2}
  await api('teacher',get,undefined,403)
  await api('principal',download,undefined,403)
  if(!expected){
    await api('teacher',statement,body,403)
    await api('root',statement,{month:current,version:1},409)
    await api('root',statement,{month,version:1},409)
    await api('root',download,undefined,409)
    const pending=await api('root',get)
    assert.ok(pending.canFreeze && !pending.frozen && pending.licensed)
    const frozen=await api('root',statement,body)
    assert.ok(frozen.frozen && frozen.matches && !frozen.canFreeze)
    assert.equal((await api('root',statement,body)).sha256,frozen.sha256)
  }
  const result=await api('root',get)
  assert.ok(result.frozen && result.matches && result.licensed && !result.canFreeze)
  assert.equal(result.calls,1)
  assert.equal(result.settled,'7')
  assert.equal(result.available,'93')
  const bytes=await api('root',download)
  const options={publicKey:createPublicKey(privateKey),school:schoolCode,month,sha256:result.sha256}
  const report=reconcileStatement(bytes,options)
  assert.ok(report.matched && report.licensed)
  assert.equal(report.versions,2)
  assert.equal(report.totals.agentPoints,'7')
  assert.equal(report.totals.success,1)
  assert.throws(()=>reconcileStatement(Buffer.concat([bytes,Buffer.of(10)]),options),/摘要/)
  company.reconcile({schoolCode,month,bytes,sha256:result.sha256})
  return result.sha256
}

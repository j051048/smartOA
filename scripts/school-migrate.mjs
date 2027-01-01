// School migrations only. One non-reconnecting mysql session owns the advisory lock,
// all schema checks, the DDL, and the append-only migration journal.
import {spawn} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {existsSync,readFileSync,readdirSync} from 'node:fs'
import {isAbsolute,join,resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const history='campus_schema_history'
const pad=n=>String(n).padStart(3,'0')
export class Refusal extends Error {}
export function requireThat(ok,reason){if(!ok)throw new Refusal(reason)}

export function options(args,env){
  const [action,flag]=args
  requireThat(['check','plan','apply'].includes(action) && args.length<=2 &&
    (flag===undefined || /^--baseline=0(?:3[2-9]|4[0-9]|50)$/.test(flag)), 'usage: check | plan | apply [--baseline=032|033|034|035|036|037|038|039|040|041|042|043|044|045|046|047|048|049|050]')
  const {CAMPUS_SCHOOL_CODE:code='',CAMPUS_SCHOOL_DB_PORT:port='',CAMPUS_SCHOOL_DB_HOST:host='127.0.0.1',
    CAMPUS_SCHOOL_MIGRATION_USER:user='',CAMPUS_SCHOOL_MIGRATION_PASSWORD:secret='',
    CAMPUS_MYSQL_BIN:bin='',CAMPUS_SCHOOL_DB_CA:ca='',CAMPUS_SCHOOL_DB_TLS:rawTls}=env
  requireThat(/^[a-z][a-z0-9_]{2,31}$/.test(code) && !['office','pilot','campus_pilot'].includes(code),'dedicated school code required')
  requireThat(/^[1-9][0-9]{0,4}$/.test(port) && +port<=65535 &&
    ![13306,13316,13326,13336,13346,13356,13366,13376,13396,13406,13416].includes(+port) &&
    (port!=='13386'||(code==='schooltest' && host==='127.0.0.1')),'invalid school database port')
  requireThat(host.length<=253 && host.split('.').every(label=>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)),'invalid database host')
  // Templates from before the school TLS repair set REQUIRED alongside a CA.
  // Never downgrade verification: interpret that old combination as VERIFY_IDENTITY.
  const tls=rawTls==='REQUIRED'&&ca?'VERIFY_IDENTITY':(rawTls??(ca?'VERIFY_IDENTITY':'REQUIRED'))
  const tlsWarning=tls!==rawTls&&rawTls==='REQUIRED'&&ca
    ?'CAMPUS_SCHOOL_DB_TLS=REQUIRED with CAMPUS_SCHOOL_DB_CA is deprecated; using VERIFY_IDENTITY' : ''
  requireThat(tls===(ca?'VERIFY_IDENTITY':'REQUIRED'),'TLS mode must match CA configuration')
  requireThat(host==='127.0.0.1' || ca || env.CAMPUS_ALLOW_TEST_DB_TLS==='1',
    'remote school databases require a trusted CA and VERIFY_IDENTITY: set '+
    'CAMPUS_SCHOOL_DB_CA=/path/to/ca.pem and CAMPUS_SCHOOL_DB_TLS=VERIFY_IDENTITY, '+
    'then mount the CA file into the job container')
  requireThat(/^[a-z][a-z0-9_]{2,31}$/i.test(user) && user.toLowerCase()!=='root' &&
    user!==env.CAMPUS_SCHOOL_DB_USER && user!==env.CAMPUS_SCHOOL_BACKUP_USER && secret.length,
    'dedicated migration credentials required')
  requireThat((!bin||isAbsolute(bin)) && (!ca||isAbsolute(ca)),'use absolute client and CA paths')
  const win=process.platform==='win32'
  const local=join(root,'.local','mysql-8.4.13.1-winx64','bin','mysql.exe')
  const client=bin?join(bin,win?'mysql.exe':'mysql'):(win && existsSync(local)?local:'mysql')
  const db='campus_'+code
  return {action,baseline:flag?Number(flag.slice(-3)):0,code,db,client,secret,tlsWarning,args:[
    '--no-defaults','--no-login-paths','--protocol=TCP','--host='+host,'--port='+port,'--user='+user,
    '--ssl-mode='+tls,...(ca?['--ssl-ca='+ca]:[]),
    '--skip-reconnect','--batch','--unbuffered','--binary-mode','--skip-column-names','--raw',
    '--default-character-set=utf8mb4','--connect-timeout=8','--local-infile=0','--database='+db]}
}

export function scripts(){
  const dir=join(root,'infra','mysql','init')
  const files=readdirSync(dir,{withFileTypes:true}).filter(f=>/\.sql$/i.test(f.name))
    .sort((a,b)=>a.name<b.name?-1:1)
  requireThat(files.length>=50,'incomplete migration bundle')
  return files.map(({name},i)=>{
    const version=i+1
    requireThat(files[i].isFile() && /^\d{3}_[a-z0-9_]+\.sql$/.test(name) &&
      name.startsWith(pad(version)+'_') && name.length<=120,'invalid or missing migration '+pad(version))
    const sql=readFileSync(join(dir,name),'utf8').replaceAll('\r\n','\n')
    requireThat(sql.trim() && !sql.includes('\uFFFD') && !/^\s*(USE\s|SOURCE\s|\\)/im.test(sql),'invalid school migration '+pad(version))
    return {version,name,sql,sha:createHash('sha256').update(sql).digest('hex')}
  })
}

// Each response is terminated by an unguessable marker. Never propagate client
// diagnostics (which can include SQL, host names and business values) to CI logs.
export function session(config){
  const proc=spawn(config.client,config.args,{windowsHide:true,stdio:'pipe',env:{
    PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,MYSQL_PWD:config.secret}})
  let errorCode=''
  proc.stderr.on('data',chunk=>{errorCode ||= /ERROR (\d+)/.exec(chunk.toString())?.[1]??''})
  proc.stdin.on('error',()=>{})
  proc.on('error',()=>{})
  const closed=new Promise(resolve=>proc.once('close',resolve))
  const stream=createInterface({input:proc.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  const query=async sql=>{
    const marker='end-'+randomUUID()
    const timer=setTimeout(()=>proc.kill(),180000)
    try {
      proc.stdin.write(sql+'\nSELECT \''+marker+'\';\n')
      const rows=[]
      for(;;){
        const row=await stream.next()
        if(row.done)throw new Refusal('MySQL client stopped'+(errorCode?' (error '+errorCode+')':''))
        if(row.value===marker)return rows
        rows.push(row.value)
      }
    }finally{clearTimeout(timer)}
  }
  return {query,close:async()=>{proc.stdin.end();return await closed}}
}

export function expected(bundle,version){
  const objects=new Map()
  for(const {sql} of bundle.slice(0,version)){
    for(const [,name] of sql.matchAll(/^CREATE TABLE (?:IF NOT EXISTS )?(campus_\w+)\s*\(/gim))
      objects.set(name,'InnoDB')
    for(const [,name] of sql.matchAll(/^CREATE (?:OR REPLACE )?(?:SQL SECURITY INVOKER )?VIEW (campus_\w+)\b/gim))
      objects.set(name,'VIEW')
  }
  return objects
}

// The existing files specify one column per line. Check base types as well as
// names when adopting a schema, without treating a recovered DB as an empty one.
export function columns(bundle,version){
  const result=new Set()
  for(const {sql} of bundle.slice(0,version)){
    for(const [,table,body] of sql.matchAll(/^CREATE TABLE IF NOT EXISTS (campus_\w+)\s*\(([\s\S]*?)\)\s*ENGINE\s*=/gim)){
      const fields=body.matchAll(/^\s*([a-z]\w*)\s+(BIGINT|TINYINT|VARCHAR|ENUM|BOOLEAN|INT|SMALLINT|DATETIME|BINARY|DATE|CHAR|TEXT|JSON|TIME|MEDIUMBLOB|LONGBLOB)\b/gim)
      for(const [,field,type] of fields)result.add([table,field,type.toLowerCase().replace('boolean','tinyint')].join('\t'))
    }
    // Guarded ALTERs also run during baseline adoption checks. Earlier versions
    // must still match their original columns before applying the next migration.
    for(const [,table,body] of sql.matchAll(/\bALTER TABLE (campus_\w+)\s+([^;]+)/gi)){
      for(const [,field,type] of body.matchAll(/\bADD COLUMN (\w+)\s+([a-z]+)\b/gi))
        result.add([table,field,type.toLowerCase().replace('boolean','tinyint')].join('\t'))
    }
  }
  return result
}

async function inventory(query){
  const rows=await query(`SELECT table_name,COALESCE(engine,table_type) FROM information_schema.tables
    WHERE table_schema=DATABASE();`)
  return new Map(rows.map(row=>row.split('\t')))
}
async function inspect(query,config,bundle,version,objects){
  const wanted=expected(bundle,version)
  if(objects.has(history))wanted.set(history,'InnoDB')
  requireThat(objects.size===wanted.size && [...wanted].every(([k,v])=>objects.get(k)===v),
    'table or view set differs from version '+pad(version))
  if(!version)return
  // Fail closed on wrong-school restores and altered views. Before the first
  // initialization the dedicated database has an empty campus_school table.
  const [school]=await query(`SELECT COUNT(*),COALESCE(SUM(id=1 AND BINARY code='${config.code}'),0) FROM campus_school;`)
  requireThat(['0\t0','1\t1'].includes(school),'school identity mismatch')
  const views=[...wanted].filter(([,type])=>type==='VIEW').map(([name])=>'SELECT * FROM '+name+' LIMIT 0;')
  if(views.length)await query(views.join('\n'))
  if(version<32)return
  const fields=columns(bundle,version)
  const actual=await query(`SELECT c.table_name,c.column_name,c.data_type
    FROM information_schema.columns c JOIN information_schema.tables t
      ON t.table_schema=c.table_schema AND t.table_name=c.table_name
    WHERE c.table_schema=DATABASE() AND t.table_type='BASE TABLE' AND t.table_name<>'campus_schema_history';`)
  requireThat(fields.size===actual.length && actual.every(row=>fields.has(row)),'column drift at version '+pad(version))
  // Verify changes which are not represented by the object names, including
  // the modified 033 assignment view and 034 system booking transitions.
  const [checks]=await query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
      AND table_name='campus_role_grant' AND column_name='role_code' AND column_type LIKE '%vendor%'),
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
      AND table_name='campus_wx_message' AND column_name='module' AND column_type LIKE '%purchase%'),
    EXISTS(SELECT 1 FROM information_schema.views WHERE table_schema=DATABASE()
      AND table_name='campus_flow_assignment' AND view_definition LIKE '%campus_finance_handover%'),
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
      AND table_name='campus_booking' AND column_name='state' AND column_type LIKE '%completed%expired%'),
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
      AND table_name='campus_booking_event' AND column_name='event_action' AND column_type LIKE '%complete%expire%'),
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
      AND table_name='campus_booking_event' AND column_name='actor_id' AND is_nullable='YES'),
    EXISTS(SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
      AND table_name='campus_attachment' AND index_name='ix_attachment_object'),
    EXISTS(SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
      AND table_name='campus_booking' AND index_name='ix_booking_due'),
    EXISTS(SELECT 1 FROM information_schema.table_constraints WHERE table_schema=DATABASE()
      AND table_name='campus_booking_event' AND constraint_name='ck_booking_system_actor');`)
  const flag=version>=34?1:0
  requireThat(checks===[1,1,version>=33?1:0,flag,flag,flag,flag,flag,flag].join('\t'),'schema drift at version '+pad(version))
  if(version>=37){
    // Do not adopt existing quality tables that permit duplicate samples or double billing.
    const keys=await query(`SELECT table_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
      FROM information_schema.statistics WHERE table_schema=DATABASE() AND non_unique=0 AND
        ((table_name='campus_quality_sample' AND index_name='uq_sample') OR
         (table_name='campus_quality_charge' AND index_name='uq_trial'))
      GROUP BY table_name,index_name ORDER BY table_name;`)
    requireThat(keys.length===2 && keys[0]==='campus_quality_charge\tschool_id,run_id,sample_id,candidate'
      && keys[1]==='campus_quality_sample\tschool_id,source_key','quality index drift at version '+pad(version))
  }
  if(version>=38){
    const keys=await query(`SELECT table_name,index_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
      FROM information_schema.statistics WHERE table_schema=DATABASE() AND non_unique=0 AND
        ((table_name='campus_assignment' AND index_name IN ('PRIMARY','uq_distinct_approver')) OR
         (table_name='campus_approval_record' AND index_name IN ('PRIMARY','uq_flow_signature')) OR
         (table_name='campus_flow_snapshot' AND index_name='PRIMARY'))
      GROUP BY table_name,index_name ORDER BY table_name,index_name;`)
    const wanted=[
      'campus_approval_record\tPRIMARY\tschool_id,revision_id,stage,slot',
      'campus_approval_record\tuq_flow_signature\tschool_id,revision_id,actor_id',
      'campus_assignment\tPRIMARY\tschool_id,revision_id,stage,slot',
      'campus_assignment\tuq_distinct_approver\tschool_id,revision_id,user_id',
      'campus_flow_snapshot\tPRIMARY\tschool_id,revision_id'
    ]
    requireThat(keys.length===wanted.length && wanted.every(k=>keys.includes(k)),'approval index drift at version '+pad(version))
    const [flow]=await query(`SELECT
      (SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema=DATABASE() AND enforced='YES'
        AND ((table_name='campus_assignment' AND constraint_name='ck_assignment_slot')
          OR (table_name='campus_claim_revision' AND constraint_name='ck_flow_stage'))),
      (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='campus_flow_assignment'
        AND column_name IN ('slot','kind','reason','signed')),
      EXISTS(SELECT 1 FROM information_schema.views WHERE table_schema=DATABASE() AND table_name='campus_flow_assignment'
        AND view_definition LIKE '%campus_approval_record%');`)
    requireThat(flow==='2\t4\t1','approval schema drift at version '+pad(version))
  }
  if(version>=39){
    const wanted=[
      'campus_pay_batch\tschool_id,request_id',
      'campus_pay_batch\tschool_id,batch_no',
      'campus_pay_item\tschool_id,active_revision',
      'campus_pay_item\tschool_id,batch_id,revision_id',
      'campus_pay_reference\tschool_id,bank_ref',
      'campus_pay_reference\tschool_id,item_id,kind',
      'campus_pay_receipt\titem_id',
      'campus_pay_receipt\tschool_id,content_sha256',
      'campus_pay_voucher\tschool_id,voucher_no',
      'campus_pay_voucher\tschool_id,item_id,direction'
    ]
    const keys=await query(`SELECT table_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
      FROM information_schema.statistics WHERE table_schema=DATABASE() AND non_unique=0 AND
        LEFT(table_name,11)='campus_pay_'
      GROUP BY table_name,index_name HAVING SUM(sub_part IS NOT NULL OR column_name IS NULL)=0;`)
    requireThat(wanted.every(key=>keys.includes(key)),'payment index drift at version '+pad(version))
    const [checked]=await query(`SELECT COUNT(*) FROM information_schema.table_constraints
      WHERE table_schema=DATABASE() AND constraint_type='CHECK' AND enforced='YES' AND (
        (table_name='campus_pay_item' AND constraint_name='ck_pay_active') OR
        (table_name='campus_pay_batch' AND constraint_name='ck_pay_separation') OR
        (table_name='campus_pay_reference' AND constraint_name='ck_pay_reference_amount') OR
        (table_name='campus_pay_voucher' AND constraint_name='ck_pay_direction'));`)
    requireThat(checked==='4','payment constraint drift at version '+pad(version))
  }
  if(version>=40){
    const [key]=await query(`SELECT GROUP_CONCAT(column_name ORDER BY seq_in_index) FROM information_schema.statistics
      WHERE table_schema=DATABASE() AND table_name='campus_flow_requirement' AND index_name='PRIMARY';`)
    const [valid]=await query(`SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE()
      AND table_name='campus_flow_snapshot' AND column_name='required_version'
      AND column_default='0' AND is_nullable='NO' AND column_type='int unsigned';`)
    requireThat(key==='school_id,version_no' && valid==='1','required stage schema drift at version '+pad(version))
  }
  if(version>=47){
    const keys=await query(`SELECT table_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
      FROM information_schema.statistics WHERE table_schema=DATABASE() AND non_unique=0
        AND table_name IN ('campus_credit_order','campus_credit_review','campus_license_grant','campus_point_statement')
      GROUP BY table_name,index_name HAVING SUM(sub_part IS NOT NULL OR column_name IS NULL)=0;`)
    for(const [table,cols] of [['credit_order','request_id'],['credit_order','order_no'],['credit_review','order_no'],
        ['license_grant','serial'],['license_grant','order_no'],['license_grant','payment_ref'],
        ['license_grant','month_start,version_no'],['point_statement','month_start']]){
      requireThat(keys.includes('campus_'+table+'\tschool_id,'+cols),'commercial unique index drift')
    }
  }
  if(version>=50){
    const keys=await query(`SELECT table_name,index_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
      FROM information_schema.statistics WHERE table_schema=DATABASE()
        AND table_name IN ('campus_archive','campus_claim_revision','campus_attachment','campus_voucher_edit','campus_approval_record','campus_desk_preference')
      GROUP BY table_name,index_name HAVING SUM(sub_part IS NOT NULL OR column_name IS NULL)=0;`)
    for(const key of [
      "campus_archive\tix_archive_seek\tschool_id,archived_at,revision_id",
      "campus_approval_record\tix_processed_actor\tschool_id,actor_id,revision_id,stage",
      "campus_claim_revision\tix_desk_owner\tschool_id,submitter_id,id",
      "campus_claim_revision\tix_desk_pending\tschool_id,state,current_stage,id",
      "campus_attachment\tix_attachment_hash\tschool_id,content_sha256",
      "campus_voucher_edit\tix_edit_number\tschool_id,invoice_number",
      "campus_desk_preference\tPRIMARY\tschool_id,user_id,view_key"
    ])requireThat(keys.includes(key),'desk index drift at version '+pad(version))
  }
  if(version>=49){
    const keys=await query(`SELECT table_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
      FROM information_schema.statistics WHERE table_schema=DATABASE() AND non_unique=0
        AND table_name IN ('campus_meal_rotation','campus_meal_requirement')
      GROUP BY table_name,index_name HAVING SUM(sub_part IS NOT NULL OR column_name IS NULL)=0;`)
    requireThat(keys.includes('campus_meal_rotation\tschool_id,planner_id,request_id') &&
      keys.includes('campus_meal_requirement\tschool_id,hall_id,service_day,meal,active_slot'),'meal service unique index drift')
  }
  if(version>=48){
    const keys=await query(`SELECT table_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
      FROM information_schema.statistics WHERE table_schema=DATABASE() AND non_unique=0
        AND table_name IN ('campus_payment_policy','campus_pay_dispatch')
      GROUP BY table_name,index_name HAVING SUM(sub_part IS NOT NULL OR column_name IS NULL)=0;`)
    requireThat(keys.includes('campus_payment_policy\tschool_id,version_no') &&
      keys.includes('campus_pay_dispatch\tschool_id,revision_id') &&
      keys.includes('campus_pay_dispatch\tschool_id,batch_id'),'payment dispatch unique index drift')
  }
  if(version>=46){
    const keys=await query(`SELECT table_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
      FROM information_schema.statistics WHERE table_schema=DATABASE() AND non_unique=0
        AND table_name IN ('campus_point_plan','campus_point_event')
      GROUP BY table_name,index_name HAVING SUM(sub_part IS NOT NULL OR column_name IS NULL)=0;`)
    requireThat(keys.includes('campus_point_plan\tschool_id,month_start,version_no') &&
      keys.includes('campus_point_plan\tschool_id,request_id') &&
      keys.includes('campus_point_event\tschool_id,source_type,source_id'),'school point index drift')
    const [link]=await query(`SELECT GROUP_CONCAT(column_name ORDER BY ordinal_position)
      FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND table_name='campus_point_event'
        AND referenced_table_schema=DATABASE() AND referenced_table_name='campus_point_plan'
        AND column_name=referenced_column_name GROUP BY constraint_name;`)
    requireThat(link==='school_id,month_start,version_no','school point plan reference drift')
  }
  if(version>=45){
    const [keys]=await query(`SELECT COUNT(DISTINCT index_name) FROM information_schema.statistics
      WHERE table_schema=DATABASE() AND table_name='campus_travel_money'
      AND non_unique=0 AND column_name IN ('active_ref','active_hash','active_kind');`)
    requireThat(keys==='3','travel receipt uniqueness missing')
  }
  if(version>=44){
    const [keys]=await query(`SELECT COUNT(DISTINCT index_name) FROM information_schema.statistics
      WHERE table_schema=DATABASE() AND table_name='campus_purchase_paper'
      AND non_unique=0 AND column_name IN ('active_no','active_hash');`)
    requireThat(keys==='2','purchase paper uniqueness missing')
  }
  if(version>=43){
    const [modules]=await query(`SELECT COUNT(*) FROM information_schema.columns
      WHERE table_schema=DATABASE() AND table_name='campus_wx_message'
      AND column_name='module' AND column_type LIKE '%''followup''%';`)
    requireThat(modules==='1','missing meeting follow-up message module')
  }
  if(version>=41){
    const keys=await query(`SELECT table_name,GROUP_CONCAT(column_name ORDER BY seq_in_index)
      FROM information_schema.statistics WHERE table_schema=DATABASE() AND index_name='PRIMARY'
        AND table_name IN ('campus_archive_evidence','campus_archive_part') GROUP BY table_name;`)
    const [valid]=await query(`SELECT
      (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND is_nullable='NO'
        AND ((table_name='campus_archive' AND column_name='evidence_version' AND column_default='0' AND column_type='int unsigned')
          OR (table_name IN ('campus_archive_evidence','campus_archive_part') AND column_name='sha256' AND column_type='binary(32)')
          OR (table_name='campus_archive_evidence' AND column_name='manifest' AND data_type='mediumblob')
          OR (table_name='campus_archive_part' AND column_name='payload' AND data_type='mediumblob'))),
      (SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema=DATABASE()
        AND table_name='campus_archive_part' AND constraint_name='ck_archive_part_no' AND enforced='YES'),
      (SELECT COUNT(*) FROM information_schema.key_column_usage WHERE table_schema=DATABASE()
        AND column_name=referenced_column_name AND column_name IN ('school_id','revision_id')
        AND ((table_name='campus_archive_evidence' AND referenced_table_name='campus_archive')
          OR (table_name='campus_archive_part' AND referenced_table_name='campus_archive_evidence')));`)
    requireThat(keys.includes('campus_archive_evidence\tschool_id,revision_id') &&
      keys.includes('campus_archive_part\tschool_id,revision_id,part_no') &&
      valid==='5\t1\t4','archive evidence schema drift at version '+pad(version))
  }
}

const createHistory=`CREATE TABLE campus_schema_history (
  version_no INT UNSIGNED NOT NULL PRIMARY KEY,
  script_name VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state ENUM('running','applied','baseline') NOT NULL,
  started_at DATETIME(3) NOT NULL,
  finished_at DATETIME(3) NULL
) ENGINE=InnoDB;`
function record({version,name,sha},baseline){
  return `(${version},'${name}','${sha}','${baseline?'baseline':'running'}',UTC_TIMESTAMP(3),${baseline?'UTC_TIMESTAMP(3)':'NULL'})`
}
export function validateHistory(rows,bundle){
  requireThat(rows.length<=bundle.length,'database newer than migration bundle')
  for(const [i,row] of rows.entries()){
    const [n,name,sha,state,finished]=row.split('\t'),script=bundle[i]
    requireThat(n===String(script.version) && name===script.name && sha===script.sha,'migration history or checksum mismatch '+pad(i+1))
    requireThat(['applied','baseline'].includes(state)&& finished==='1','incomplete migration '+pad(i+1)+' requires recovery')
  }
  return rows.length
}
// Some MySQL 8.4 builds reject the unquoted identifier in the immutable 005 SQL.
// Checking information_schema.KEYWORDS alone misses this. Parse only, never execute DDL.
export async function checkManualSyntax(query){
  try{
    await query("PREPARE campus_005 FROM 'CREATE TABLE campus_syntax_probe (manual BOOLEAN NOT NULL)';")
  }catch(e){
    if(/\berror 1064\b/i.test(e.message))throw new Refusal('MySQL parser incompatible with migration 005. Upgrade MySQL to a verified 8.4 patch before applying this bundle.')
    throw e
  }
  await query('DEALLOCATE PREPARE campus_005;')
}
export async function run(config,bundle,query){
  const {db,baseline,action}=config
  const [who,locked]=await query(`SET autocommit=1;
    SET SESSION lock_wait_timeout=45;
    SELECT DATABASE(),@@version;
    SELECT GET_LOCK('school-migrate:${db}',0);`)
  requireThat(who.startsWith(db+'\t8.4.'),'expected dedicated MySQL 8.4 database')
  requireThat(locked==='1','another migration owns the school lock')
  const objects=await inventory(query)
  let current=0
  if(objects.has(history)){
    const rows=await query('SELECT version_no,script_name,sha256,state,finished_at IS NOT NULL FROM campus_schema_history ORDER BY version_no;')
    current=validateHistory(rows,bundle)
    if(baseline)requireThat(rows.filter(r=>r.split('\t')[3]==='baseline').length===baseline,'unexpected baseline')
  }else if(objects.size){
    requireThat(baseline,'untracked schema: explicitly verify and supply --baseline=032, 033, 034, 035, 036, 037, 038, 039, 040, 041, 042, 043, 044, 045, 046, 047, 048, 049 or 050')
    current=baseline
  }else requireThat(!baseline,'cannot baseline an empty database')
  await inspect(query,config,bundle,current,objects)
  const pending=bundle.slice(current)
  if(pending.some(s=>s.name==='005_contract_review.sql'))await checkManualSyntax(query)
  if(action==='check')requireThat(objects.has(history) && !pending.length,'migration required')
  if(action==='apply'){
    if(!objects.has(history)){
      await query(createHistory)
      if(current)await query('INSERT INTO campus_schema_history VALUES '+bundle.slice(0,current).map(s=>record(s,true)).join(',')+';')
    }
    for(const script of pending){
      // MySQL DDL implicitly commits. A crash leaves "running" and must never be
      // retried automatically, even if every statement happened to succeed.
      console.log('Applying '+script.name)
      await query('INSERT INTO campus_schema_history VALUES '+record(script,false)+';')
      await query(script.sql)
      await inspect(query,config,bundle,script.version,await inventory(query))
      const [count]=await query(`UPDATE campus_schema_history SET state='applied',finished_at=UTC_TIMESTAMP(3)
        WHERE version_no=${script.version} AND state='running'; SELECT ROW_COUNT();`)
      requireThat(count==='1','journal update failed')
    }
  }
  const [released]=await query(`SELECT RELEASE_LOCK('school-migrate:${db}');`)
  requireThat(released==='1','lost migration lock')
  return {action,initial:current,latest:bundle.length,applied:action==='apply'?pending.length:0,
    pending:action==='apply'?[]:pending.map(s=>s.name)}
}

async function main(){
  const config=options(process.argv.slice(2),process.env),bundle=scripts()
  if(config.tlsWarning)console.error('School migration warning: '+config.tlsWarning)
  const db=session(config)
  let result
  try{result=await run(config,bundle,db.query)}
  finally{requireThat(await db.close()===0 || !result,'MySQL client failed')}
  console.log(JSON.stringify(result))
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(error=>{
    console.error('School migration refused: '+(error instanceof Refusal?error.message:'verify client and migration files'))
    process.exitCode=1
  })
}

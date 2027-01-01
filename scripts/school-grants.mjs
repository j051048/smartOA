// New schools: prepare and activate. Existing installations: audit first, then
// explicitly harden only standard direct table grants, or add missing table
// grants with regrant. Never reset credentials or migrate in this tool.
import {resolve} from 'node:path'
import {isIP} from 'node:net'
import {fileURLToPath} from 'node:url'
import {expected,options,Refusal,requireThat,run,scripts,session} from './school-migrate.mjs'

const identifier=name=>'`'+name+'`'
const quote=value=>"'"+value.replaceAll('\\','\\\\').replaceAll("'","''")+"'"
const roles=['DB','BACKUP','MIGRATION']
const appendOnly=new Set([
  'campus_payment_policy','campus_pay_dispatch','campus_meal_rotation',
  'campus_audit','campus_approval_record','campus_archive','campus_archive_evidence','campus_archive_part','campus_budget_entry',
  'campus_flow_history','campus_flow_snapshot','campus_flow_requirement','campus_finance_handover','campus_voucher_edit','campus_rule_version',
  'campus_material_release','campus_risk_policy','campus_risk_basis','campus_agent_change',
  'campus_point_plan','campus_point_event',
  'campus_credit_order','campus_credit_review','campus_license_grant','campus_point_statement',
  'campus_travel_policy','campus_travel_claim','campus_travel_entry','campus_travel_fund','campus_travel_event',
  'campus_purchase_allocation','campus_purchase_credit_part','campus_stock_item','campus_stock_move',
  'campus_office_file','campus_meeting_minutes','campus_meeting_event','campus_minute_request',
  'campus_repair_event','campus_leave_event','campus_leave_file','campus_leave_policy','campus_leave_work','campus_booking_event','campus_food_event',
  'campus_meal_event','campus_purchase_event','campus_model_policy','campus_quality_charge',
  'campus_pay_reference','campus_pay_receipt','campus_pay_voucher','campus_pay_event'
])
const noDelete=new Set(['campus_desk_preference','campus_travel','campus_travel_money','campus_purchase_paper','campus_purchase_credit','campus_meeting_task','campus_ai_advice','campus_ai_feedback','campus_model_call',
  'campus_quality_sample','campus_quality_run','campus_flow_rule','campus_pay_batch','campus_pay_item','campus_leave_plan','campus_leave_step','campus_leave_rule','campus_meal_requirement'])
const rights=table=>appendOnly.has(table)?'INSERT':noDelete.has(table)?'INSERT,UPDATE':'INSERT,UPDATE,DELETE'
const writeTables=bundle=>[...expected(bundle,bundle.length)].filter(([,type])=>type==='InnoDB').map(([name])=>name)
const tableScope=(db,name)=>identifier(db)+'.'+identifier(name)
// Schema wildcards are escaped only for database-level grants.
const scopeFor=(db,partialRevokes)=>identifier(partialRevokes?db:db.replaceAll('_','\\_'))+'.*'

function ipv4Number(value){
  const parts=value.split('.')
  if(parts.length!==4)return null
  let result=0
  for(const part of parts){
    if(!/^(?:0|[1-9][0-9]{0,2})$/.test(part))return null
    const octet=Number(part)
    if(octet>255)return null
    result=((result<<8)|octet)>>>0
  }
  return result
}

function dotted(number){
  return [24,16,8,0].map(shift=>(number>>>shift)&255).join('.')
}

// Account source passed to CREATE USER and matched against SHOW GRANTS.
// MySQL treats CIDR input as an IP/netmask account; normalize it ourselves so
// malformed masks fail before touching the database and the stored account has
// one deterministic spelling.
export function accountHost(value=envAccountHost()){
  const host=typeof value==='string'?value:''
  const fail=reason=>{throw new Refusal('CAMPUS_SCHOOL_DB_ACCOUNT_HOST: '+reason)}
  if(host==='%')return host
  if(host==='')fail('set %, a hostname, an IPv4 address, or an IPv4 network such as 10.0.1.0/24 or 10.0.1.0/255.255.255.0')
  if(host.includes('/')){
    const match=/^(\d{1,3}(?:\.\d{1,3}){3})\/([0-9]{1,2}|(?:\d{1,3}\.){3}\d{1,3})$/.exec(host)
    if(!match)fail('use an IPv4 CIDR or dotted netmask such as 10.0.1.0/24 or 10.0.1.0/255.255.255.0')
    const address=ipv4Number(match[1])
    if(address===null)fail('address must be a valid IPv4 address with no leading zero octets')
    let mask
    if(/^[0-9]{1,2}$/.test(match[2])){
      if(!/^(?:[1-9]|[12][0-9]|3[0-2])$/.test(match[2]))fail('CIDR prefix length must be 1..32')
      const prefix=Number(match[2])
      if(prefix===32)return dotted(address)
      mask=(0xffffffff<<(32-prefix))>>>0
    }else{
      mask=ipv4Number(match[2])
      if(mask===null)fail('netmask must be four decimal octets from 0 to 255 with no leading zeros')
      if(mask===0)fail('netmask must contain at least one network bit')
      if(mask===0xffffffff)return dotted(address)
      const inverse=(~mask)>>>0
      if((((inverse+1)>>>0)&inverse)!==0)fail('netmask must be contiguous from the most significant bit, for example 255.255.255.0')
    }
    if(((address&mask)>>>0)!==address)fail('host bits must be zero; use the network address such as 10.0.1.0/24')
    return dotted(address)+'/'+dotted(mask)
  }
  if(/^[0-9.]+$/.test(host)){
    const address=ipv4Number(host)
    if(address===null)fail('IPv4 addresses must have four octets from 0 to 255 with no leading zeros')
    return dotted(address)
  }
  if(isIP(host)===6)return host
  if(!/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(host))fail('invalid hostname, IPv4/IPv6 address, or wildcard; use % only as the complete host')
  if(host.split('.').some(label=>!label||label.length>63||label.startsWith('-')||label.endsWith('-')))
    fail('hostname labels must be 1..63 characters, contain only letters, digits and hyphens, and not start or end with a hyphen')
  return host
}

function envAccountHost(){
  return process.env.CAMPUS_SCHOOL_DB_ACCOUNT_HOST??'127.0.0.1'
}

export function setup(args,env){
  const [action]=args
  requireThat((args.length===1 && ['prepare','activate','audit'].includes(action)) ||
    ((action==='harden' || action==='regrant') && args.length===2 && args[1]==='--confirm=campus_'+env.CAMPUS_SCHOOL_CODE),
    'usage: prepare | activate | audit | harden --confirm=campus_<school code> | regrant --confirm=campus_<school code>')
  const host=accountHost(env.CAMPUS_SCHOOL_DB_ACCOUNT_HOST??'127.0.0.1')
  const users=roles.map(role=>env['CAMPUS_SCHOOL_'+role+'_USER']??'')
  const admin=env.CAMPUS_SCHOOL_DB_ADMIN_USER??'',secret=env.CAMPUS_SCHOOL_DB_ADMIN_PASSWORD??''
  requireThat(/^[a-z][a-z0-9_]{0,31}$/i.test(admin) && secret,'missing administrator credentials')
  requireThat(users.every(name=>/^[a-z][a-z0-9_]{2,31}$/i.test(name)&&name.toLowerCase()!=='root')
    && new Set([admin,...users].map(n=>n.toLowerCase())).size===4,'use separate dedicated accounts')
  const passwords=roles.map(role=>env['CAMPUS_SCHOOL_'+role+'_PASSWORD']??'')
  requireThat(passwords.every(s=>s.length>=16&&s.length<=255&&!/[\u0000-\u001f\u007f]/.test(s))
    && new Set([secret,...passwords]).size===4,'supply distinct strong passwords')
  const config=options(['check'],env)
  const conn={...config,secret,args:config.args.map(arg=>arg.startsWith('--user=')?'--user='+admin:arg)}
  const accounts=users.map(user=>quote(user)+'@'+quote(host))
  return {action,conn,accounts,users,passwords,host}
}

export function grants({action,conn:{db},accounts,passwords},bundle,partialRevokes){
  const scope=scopeFor(db,partialRevokes)
  const [app,,migrate]=accounts
  if(action==='prepare'){
    return [
      'CREATE USER '+accounts.map((account,i)=>account+' IDENTIFIED BY '+quote(passwords[i])).join(', ')+' REQUIRE SSL;',
      'GRANT CREATE,SELECT,INSERT,UPDATE,REFERENCES,CREATE VIEW,DROP,SHOW VIEW,INDEX,ALTER ON '+scope+' TO '+migrate+';'
    ]
  }
  requireThat(action==='activate','fresh activation required')
  return [
    'GRANT SELECT,SHOW VIEW ON '+scope+' TO '+accounts.slice(0,2).join(',')+';',
    ...writeTables(bundle).map(name=>'GRANT '+rights(name)+' ON '+tableScope(db,name)+' TO '+app+';')
  ]
}

// SHOW GRANTS output is treated as untrusted. This accepts only the shape
// provisioned above. Unknown scopes, roles, delegated grants and column grants
// require DBA review. Only constants from the verified bundle enter REVOKE.
export function review(settings,bundle,partialRevokes,granted){
  const {conn:{db},accounts,users,host}=settings
  requireThat(granted.length===2,'application and backup grants required')
  const scope=scopeFor(db,partialRevokes)
  const tables=new Map(writeTables(bundle).map(name=>[tableScope(db,name),name]))
  const revokes=[]
  for(const [i,rows] of granted.entries()){
    const recipient=identifier(users[i])+'@'+identifier(host)
    const refused='unexpected '+(i?'backup':'application')+' grants, manual review required'
    let schema=false
    const seen=new Set()
    for(const row of rows){
      const match=/^GRANT ([A-Z, ]+) ON (\S+) TO (.+)$/.exec(row)
      requireThat(match && match[3]===recipient,refused)
      const [,list,target]=match
      if(target==='*.*' && list==='USAGE')continue
      if(target===scope && list==='SELECT, SHOW VIEW'){schema=true;continue}
      const name=tables.get(target)
      requireThat(i===0 && name && !seen.has(name),refused)
      seen.add(name)
      const actual=list.split(', ')
      const wanted=rights(name).split(',')
      requireThat(actual.every(p=>['SELECT','INSERT','UPDATE','DELETE'].includes(p)),refused)
      if(appendOnly.has(name) || noDelete.has(name)){
        requireThat(wanted.every(p=>actual.includes(p)),'missing required writes on '+name)
        const excess=['UPDATE','DELETE'].filter(p=>actual.includes(p) && !wanted.includes(p))
        if(excess.length)revokes.push('REVOKE '+excess.join(',')+' ON '+tableScope(db,name)+' FROM '+accounts[0]+';')
      }
    }
    requireThat(schema,refused)
    if(!i)for(const name of [...appendOnly,...noDelete])
      requireThat(seen.has(name),'missing required writes on '+name)
  }
  return revokes
}

// Existing installations may be missing table grants for migrations that ran
// after their account was activated. Only the application account is changed:
// add missing writes, never revoke excess writes and never touch schema-wide
// writes. Unsafe or unrecognised SHOW GRANTS shapes still require DBA review.
export function missingGrants(settings,bundle,partialRevokes,rows){
  const {conn:{db},accounts,users,host}=settings
  const scope=scopeFor(db,partialRevokes)
  const tables=new Map(writeTables(bundle).map(name=>[tableScope(db,name),name]))
  const recipient=identifier(users[0])+'@'+identifier(host)
  const refused='unexpected application grants, manual review required'
  let schema=false
  const held=new Map()
  for(const row of rows){
    const match=/^GRANT ([A-Z, ]+) ON (\S+) TO (.+)$/.exec(row)
    requireThat(match && match[3]===recipient,refused)
    const [,list,target]=match
    if(target==='*.*' && list==='USAGE')continue
    if(target===scope && list==='SELECT, SHOW VIEW'){schema=true;continue}
    const name=tables.get(target)
    requireThat(name,refused)
    const actual=list.split(', ')
    requireThat(actual.every(p=>['SELECT','INSERT','UPDATE','DELETE'].includes(p)),refused)
    const have=held.get(name)??new Set()
    for(const privilege of actual)have.add(privilege)
    held.set(name,have)
  }
  requireThat(schema,'application schema read grants missing, manual review required')
  const statements=[]
  for(const name of tables.values()){
    const have=held.get(name)??new Set()
    const missing=rights(name).split(',').filter(privilege=>!have.has(privilege))
    if(missing.length)statements.push('GRANT '+missing.join(',')+' ON '+tableScope(db,name)+' TO '+accounts[0]+';')
  }
  return statements
}

async function audit(settings,bundle,partial,query){
  const [mandatory]=await query('SELECT LENGTH(@@GLOBAL.mandatory_roles);')
  requireThat(mandatory==='0','mandatory roles require manual review')
  const granted=[]
  for(const account of settings.accounts.slice(0,2))
    granted.push(await query('SHOW GRANTS FOR '+account+';'))
  return review(settings,bundle,partial,granted)
}

async function provision(settings,bundle,query){
  const {conn,action,accounts,users,passwords,host}=settings
  const [identity,lock,partial]=await query("SET SESSION sql_mode='STRICT_ALL_TABLES';\n"+
    "SELECT DATABASE(),@@version; SELECT GET_LOCK('school-migrate:"+conn.db+"',0); SELECT @@GLOBAL.partial_revokes;")
  requireThat(identity.startsWith(conn.db+'\t8.4.') && lock==='1' && ['0','1'].includes(partial),'check school identity or lock')
  if(action==='prepare'){
    const [count]=await query('SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE();')
    requireThat(count==='0','prepare requires an empty database')
  }else{
    // MySQL GET_LOCK is recursive. The inner check releases its lock only.
    await run(conn,bundle,query)
    if(action==='activate'){
      const [count]=await query('SELECT COUNT(*) FROM campus_school;')
      requireThat(count==='0','activate must precede school initialization')
      for(const account of accounts.slice(0,2)){
        const rows=await query('SHOW GRANTS FOR '+account+';')
        requireThat(rows.length===1 && rows[0].startsWith('GRANT USAGE ON *.* TO '),'expected fresh app and backup users')
      }
    }
    // Verify the intended account/host and passwords before granting access.
    for(const [i,user] of users.entries()){
      if(i===2 && action!=='activate')continue
      const args=conn.args.filter(arg=>!arg.startsWith('--database=')).map(arg=>arg.startsWith('--user=')?'--user='+user:arg)
      const client=session({...conn,args,secret:passwords[i]})
      try{
        const [current]=await client.query('SELECT CURRENT_USER();')
        requireThat(current===user+'@'+host,'account source mismatch')
      }finally{await client.close()}
    }
  }
  if(action==='regrant'){
    const [mandatory]=await query('SELECT LENGTH(@@GLOBAL.mandatory_roles);')
    requireThat(mandatory==='0','mandatory roles require manual review')
    const grantsFor=()=>query('SHOW GRANTS FOR '+accounts[0]+';')
    const plan=missingGrants(settings,bundle,partial==='1',await grantsFor())
    for(const sql of plan)console.error('School grants diff: + '+sql)
    try{
      for(const sql of plan)await query(sql)
    }catch(error){
      const reason=error instanceof Refusal?error.message:(error?.code?'client error '+error.code:'unexpected client failure')
      throw new Refusal('GRANT statement failed: '+reason)
    }
    requireThat(!missingGrants(settings,bundle,partial==='1',await grantsFor()).length,'post-regrant verification failed')
    return {checked:1,grantsAdded:plan.length}
  }
  if(action==='audit' || action==='harden'){
    const plan=await audit(settings,bundle,partial==='1',query)
    if(action==='audit'){
      requireThat(!plan.length,'excess writes on '+plan.length+' protected tables, review before hardening')
    }else{
      for(const sql of plan)await query(sql)
      requireThat(!(await audit(settings,bundle,partial==='1',query)).length,'post-hardening audit failed')
    }
    return {checked:2,tablesHardened:plan.length}
  }
  for(const sql of grants(settings,bundle,partial==='1')){
    try{await query(sql)}
    catch(error){
      const reason=error instanceof Refusal?error.message:(error?.code?'client error '+error.code:'unexpected client failure')
      throw new Refusal('GRANT/REVOKE statement failed: '+reason)
    }
  }
  if(action==='activate')requireThat(!(await audit(settings,bundle,partial==='1',query)).length,'activation audit failed')
  return {accounts:3}
}

async function main(){
  const settings=setup(process.argv.slice(2),process.env),bundle=scripts()
  if(settings.conn.tlsWarning)console.error('School grants warning: '+settings.conn.tlsWarning)
  const client=session(settings.conn)
  let exitCode,result
  try{result=await provision(settings,bundle,client.query)}
  finally{exitCode=await client.close()}
  requireThat(exitCode===0,'administrator session failed')
  console.log(JSON.stringify({action:settings.action,...result}))
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(error=>{
    const reason=error instanceof Refusal?error.message:(error?.code?'MySQL client error '+error.code:'check client and account configuration')
    console.error('School grants refused: '+reason)
    process.exitCode=1
  })
}

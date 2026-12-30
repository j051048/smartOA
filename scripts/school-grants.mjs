// New schools: prepare and activate. Existing installations: audit first, then
// explicitly harden only standard direct table grants. Never reset credentials.
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expected,options,Refusal,requireThat,run,scripts,session} from './school-migrate.mjs'

const identifier=name=>'`'+name+'`'
const quote=value=>"'"+value.replaceAll('\\','\\\\').replaceAll("'","''")+"'"
const roles=['DB','BACKUP','MIGRATION']
const appendOnly=new Set([
  'campus_audit','campus_approval_record','campus_archive','campus_budget_entry',
  'campus_flow_history','campus_flow_snapshot','campus_finance_handover','campus_voucher_edit','campus_rule_version',
  'campus_material_release','campus_risk_policy','campus_risk_basis','campus_agent_change',
  'campus_repair_event','campus_leave_event','campus_booking_event','campus_food_event',
  'campus_meal_event','campus_purchase_event','campus_model_policy','campus_quality_charge'
])
const noDelete=new Set(['campus_ai_advice','campus_ai_feedback','campus_model_call',
  'campus_quality_sample','campus_quality_run','campus_flow_rule'])
const rights=table=>appendOnly.has(table)?'INSERT':noDelete.has(table)?'INSERT,UPDATE':'INSERT,UPDATE,DELETE'
const writeTables=bundle=>[...expected(bundle,bundle.length)].filter(([,type])=>type==='InnoDB').map(([name])=>name)
const tableScope=(db,name)=>identifier(db)+'.'+identifier(name)
// Schema wildcards are escaped only for database-level grants.
const scopeFor=(db,partialRevokes)=>identifier(partialRevokes?db:db.replaceAll('_','\\_'))+'.*'

export function setup(args,env){
  const [action]=args
  requireThat((args.length===1 && ['prepare','activate','audit'].includes(action)) ||
    (action==='harden' && args.length===2 && args[1]==='--confirm=campus_'+env.CAMPUS_SCHOOL_CODE),
    'usage: prepare | activate | audit | harden --confirm=campus_<school code>')
  const host=env.CAMPUS_SCHOOL_DB_ACCOUNT_HOST??'127.0.0.1'
  requireThat(host==='%' || /^[a-z0-9][a-z0-9.\-/:]{0,254}$/i.test(host),'invalid account source')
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
  for(const sql of grants(settings,bundle,partial==='1'))await query(sql)
  if(action==='activate')requireThat(!(await audit(settings,bundle,partial==='1',query)).length,'activation audit failed')
  return {accounts:3}
}

async function main(){
  const settings=setup(process.argv.slice(2),process.env),bundle=scripts()
  const client=session(settings.conn)
  let exitCode,result
  try{result=await provision(settings,bundle,client.query)}
  finally{exitCode=await client.close()}
  requireThat(exitCode===0,'administrator session failed')
  console.log(JSON.stringify({action:settings.action,...result}))
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(error=>{
    console.error('School grants refused: '+(error instanceof Refusal?error.message:'check client and account configuration'))
    process.exitCode=1
  })
}

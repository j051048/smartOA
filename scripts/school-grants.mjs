// One-time provisioning on a new, dedicated school database. Never alters an
// existing login, accepts a raw SQL argument or writes a password to stdout.
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expected,options,Refusal,requireThat,run,scripts,session} from './school-migrate.mjs'

const identifier=name=>'`'+name+'`'
const quote=value=>"'"+value.replaceAll('\\','\\\\').replaceAll("'","''")+"'"
const roles=['DB','BACKUP','MIGRATION']

export function setup(args,env){
  const [action]=args
  requireThat(args.length===1 && ['prepare','activate'].includes(action),'usage: prepare | activate')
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
  // A schema-level underscore is a wildcard when partial_revokes is OFF.
  // Table-level grants always address the literal name, with no escape.
  const scope=identifier(partialRevokes?db:db.replaceAll('_','\\_'))+'.*'
  const [app,backup,migrate]=accounts
  if(action==='prepare'){
    return [
      'CREATE USER '+accounts.map((account,i)=>account+' IDENTIFIED BY '+quote(passwords[i])).join(', ')+' REQUIRE SSL;',
      'GRANT CREATE,SELECT,INSERT,UPDATE,REFERENCES,CREATE VIEW,DROP,SHOW VIEW,INDEX,ALTER ON '+scope+' TO '+migrate+';'
    ]
  }
  const tables=[...expected(bundle,bundle.length)].filter(([,type])=>type==='InnoDB')
  const qualityWrites=new Map([
    ['campus_quality_sample','INSERT,UPDATE'],
    ['campus_quality_run','INSERT,UPDATE'],
    ['campus_quality_charge','INSERT']
  ])
  return [
    'GRANT SELECT,SHOW VIEW ON '+scope+' TO '+app+','+backup+';',
    ...tables.map(([name])=>'GRANT '+(qualityWrites.get(name)??'INSERT,UPDATE,DELETE')+
      ' ON '+identifier(db)+'.'+identifier(name)+' TO '+app+';')
  ]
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
    const [count]=await query('SELECT COUNT(*) FROM campus_school;')
    requireThat(count==='0','activate must precede school initialization')
    for(const account of accounts.slice(0,2)){
      const rows=await query('SHOW GRANTS FOR '+account+';')
      requireThat(rows.length===1 && rows[0].startsWith('GRANT USAGE ON *.* TO '),'expected fresh app and backup users')
    }
    // Verify the intended account/host and passwords before granting access.
    for(const [i,user] of users.entries()){
      const args=conn.args.filter(arg=>!arg.startsWith('--database=')).map(arg=>arg.startsWith('--user=')?'--user='+user:arg)
      const client=session({...conn,args,secret:passwords[i]})
      try{
        const [current]=await client.query('SELECT CURRENT_USER();')
        requireThat(current===user+'@'+host,'account source mismatch')
      }finally{await client.close()}
    }
  }
  for(const sql of grants(settings,bundle,partial==='1'))await query(sql)
}

async function main(){
  const settings=setup(process.argv.slice(2),process.env),bundle=scripts()
  const client=session(settings.conn)
  let exitCode
  try{await provision(settings,bundle,client.query)}
  finally{exitCode=await client.close()}
  requireThat(exitCode===0,'administrator session failed')
  console.log(JSON.stringify({action:settings.action,accounts:3}))
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(error=>{
    console.error('School grants refused: '+(error instanceof Refusal?error.message:'check client and account configuration'))
    process.exitCode=1
  })
}

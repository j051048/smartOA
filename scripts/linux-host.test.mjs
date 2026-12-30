import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {mysql} from './linux-host-mysql.mjs'

const school='offline_k12'
const image='sha256:'+'1'.repeat(64)
const slashes=s=>s.replaceAll('\\','/')
const openssl=process.platform==='win32'&&existsSync('C:/Program Files/Git/usr/bin/openssl.exe')?'C:/Program Files/Git/usr/bin/openssl.exe':'openssl'

function fixture(t){
  const tmp=mkdtempSync(join(tmpdir(),'oa-mysql-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:3}))
  const path=(...a)=>join(tmp,school,...a)
  for(const dir of [path(),path('config'),path('trust')])mkdirSync(dir,{mode:0o700})
  const write=(file,data)=>writeFileSync(file,data,{mode:0o600})
  const plan=path('site.json'),runtime=path('config','runtime.env'),jobs=path('config','jobs.env')
  const site={format:1,school,mode:'compose',dbHost:'mysql.school.internal',dbPort:3306,port:18080,
    network:'school-private',sha256:'b'.repeat(64),admin:'school_admin'}
  const stem='oa_'+createHash('sha256').update(school).digest('hex').slice(0,12)
  write(plan,JSON.stringify(site))
  const render=fields=>Object.entries(fields).map(([k,v])=>'CAMPUS_'+k+'='+v+'\n').join('')
  write(runtime,render({SCHOOL_CODE:school,SCHOOL_DB_HOST:site.dbHost,SCHOOL_DB_PORT:3306,SCHOOL_DB_USER:stem+'_api',
    SCHOOL_DB_PASSWORD:'hidden_app_password',DB_NETWORK:site.network,WEB_PORT:18080,
    DB_CA_FILE:"'"+slashes(path('trust','db-ca.pem'))+"'",LICENSE_PUBLIC_KEY_FILE:"'"+slashes(path('trust','license.pub'))+"'",
    SCHOOL_BACKUP_USER:stem+'_bk',SCHOOL_BACKUP_PASSWORD:'hidden_backup_password',
    SCHOOL_BACKUP_KEY:Buffer.alloc(32,12).toString('base64'),AI_ENABLED:'0'}))
  const original=render({SCHOOL_NAME:"'测试学校'",SCHOOL_ADMIN:site.admin,SCHOOL_ADMIN_NAME:'李老师',SCHOOL_MIGRATION_USER:stem+'_ddl',
    SCHOOL_MIGRATION_PASSWORD:'hidden_migration_password',SCHOOL_INITIAL_PASSWORD:'Hidden-Init8!',
    SCHOOL_DB_ADMIN_USER:'',SCHOOL_DB_ADMIN_PASSWORD:'',SCHOOL_DB_ACCOUNT_HOST:''})
  write(jobs,original)
  const calls=[],sql=[]
  const state={net:'',volume:'',container:'',blocked:false,wrong:false,nonempty:false,remote:false}
  const name='smartoa-'+school+'-mysql'
  const run=(file,args,input)=>{
    if(file==='openssl'){
      const r=spawnSync(openssl,args,{encoding:'utf8',windowsHide:true})
      if(r.status!==0)throw Error('openssl failure')
      return r.stdout.trim()
    }
    calls.push(args)
    if(args[0]==='context')return state.remote?'tcp://not-allowed.invalid':'unix:///var/run/docker.sock'
    assert.deepEqual(args.slice(0,2),['--host','unix:///var/run/docker.sock'])
    const a=args.slice(2)
    const cmd=a.slice(0,2).join(' ')
    const label=()=>a[a.indexOf('--label')+1].split('=')[1]
    if(cmd==='image inspect')return 'linux/amd64 '+image+' '+(state.wrong?'9.0':'8.4')
    if(cmd==='container ls')return state.container?name:''
    if(cmd==='network ls')return state.net?site.network:''
    if(cmd==='volume ls')return state.volume?name+'-data':''
    if(cmd==='network create'){assert.ok(a.includes('--internal')); state.net=label();return state.net}
    if(cmd==='volume create'){state.volume=label();return name+'-data'}
    if(cmd==='network inspect')return state.net+' bridge true 172.20.0.0/16'
    if(cmd==='volume inspect')return state.volume+' local 0'
    if(cmd==='container inspect')return [state.container,image,'true',site.network,'0',name+'-data'].join(' ')
    if(a[0]==='run'){
      assert.ok(a.includes(image)&&a.includes('never'))
      assert.ok(!a.includes('-p')&&!a.includes('--publish'))
      if(a.includes('--entrypoint')){
        assert.ok(a.includes('--ssl-mode=VERIFY_IDENTITY'))
        return state.blocked?'':'campus_'+school+'\t1\t0'
      }
      assert.ok(a.includes('--require-secure-transport=ON'))
      if(a.includes('--rm')){
        assert.ok(a.includes('MYSQL_ROOT_HOST=localhost')&&a.includes('none'))
      }else{
        state.container=label()
        assert.doesNotMatch(a.join(' '),/root\.secret|root\.cnf|MYSQL_ROOT_PASSWORD/)
      }
      return 'c'.repeat(64)
    }
    if(a[0]==='stop'){assert.equal(a.at(-1),'c'.repeat(64));return ''}
    if(a[0]==='exec'){
      sql.push(input)
      if(input.startsWith('SELECT @@version'))return '8.4.6\t0'
      if(input.startsWith('SELECT COUNT'))return state.nonempty?'1':'0'
      if(input.startsWith('CREATE USER'))return ''
    }
    throw Error('unexpected docker command')
  }
  const args=['--plan',plan,'--image',image]
  const deps={run,own:()=>{},pause:async()=>{}}
  const apply=()=>mysql([...args,'--apply','--confirm',school],deps)
  return {args,apply,deps,path,jobs,site,write,plan,runtime,original,state,calls,sql}
}

test('Ubuntu bootstrap has a read-only mode, explicit write gate, offline refusal, signed-by and no remote script pipeline',()=>{
  const src=readFileSync(new URL('linux-host-bootstrap.sh',import.meta.url),'utf8')
  assert.doesNotMatch(src,/\r|curl[^\n]*\|\s*(?:sudo|bash|sh)|--allow-unauthenticated|trusted=yes/)
  assert.match(src,/Signed-By: \$key/)
  assert.match(src,/--confirm/)
  const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'/bin/bash'
  if(existsSync(bash)){
    assert.equal(spawnSync(bash,['-n'],{input:src,windowsHide:true}).status,0)
    assert.equal(spawnSync(bash,['-s','--','--school',school,'--apply','--confirm','other'],{input:src,windowsHide:true}).status,2)
    // Exercise both supported inspection paths without contacting Docker, systemd or the package manager.
    for(const version of ['22.04','24.04']){
      const input=src.replace('. /etc/os-release','ID=ubuntu; VERSION_ID='+version)
        .replace('[[ $(uname -s)', 'uname(){ if [[ $1 == -s ]]; then echo Linux; else echo x86_64; fi; }\ndocker(){ return 1; }\nnode(){ echo 24.0.0; }\n[[ $(uname -s)')
        .replace('-r /etc/os-release','-d /')
      const r=spawnSync(bash,['-s','--','--school',school,'--offline'],{input,encoding:'utf8',windowsHide:true})
      assert.equal(r.status,1)
      assert.match(r.stdout,/Local Docker Engine not ready/)
      assert.equal(r.stdout.includes('inspection only'),version==='22.04')
    }
  }
})
test('MySQL preview refuses wrong school, occupied resources, invalid settings, remote daemon and incompatible images',async t=>{
  const f=fixture(t)
  await assert.rejects(mysql([...f.args,'--apply','--confirm','another'],f.deps))
  f.write(f.jobs,f.original.replace('李老师',''))
  await assert.rejects(f.apply(),/ADMIN_NAME/)
  f.write(f.jobs,f.original.replace('DB_ADMIN_USER=','DB_ADMIN_USER=root'))
  await assert.rejects(f.apply(),/接管/)
  assert.equal(f.calls.length,0)
  f.write(f.jobs,f.original)
  f.state.remote=true
  await assert.rejects(f.apply(),/本机/)
  f.state.remote=false
  f.state.wrong=true
  await assert.rejects(f.apply(),/8.4/)
  f.state.wrong=false
  f.state.volume='foreign'
  await assert.rejects(f.apply(),/接管/)
  f.state.volume=''
  assert.equal((await mysql(f.args,f.deps)).result,'plan_only')
  assert.ok(!existsSync(f.path('mysql')))
  assert.equal(readFileSync(f.jobs,'utf8'),f.original)
  assert.ok(!f.calls.some(c=>c.includes('create')||c.includes('run')))
})
test('MySQL validates real local CA and server SAN, confines bootstrap secrets, resumes after TLS failure and refuses identity drift',async t=>{
  const f=fixture(t)
  f.state.blocked=true
  await assert.rejects(f.apply(),/TLS/)
  assert.equal(readFileSync(f.jobs,'utf8'),f.original)
  assert.ok(f.sql.some(s=>s.includes("REQUIRE SSL")&&s.includes("172.20.0.0/255.255.0.0")&&!s.includes("'%'")))
  f.state.blocked=false
  const result=await f.apply()
  assert.equal(result.result,'ready')
  const material=JSON.parse(readFileSync(f.path('mysql','state.json'),'utf8'))
  const root=readFileSync(f.path('mysql','root.secret'),'utf8')
  const visible=JSON.stringify([result,f.calls])
  for(const secret of [material.password,root,'hidden_app_password','hidden_backup_password'])assert.ok(!visible.includes(secret))
  const updated=readFileSync(f.jobs,'utf8')
  assert.ok(updated.includes('DB_ADMIN_PASSWORD='+material.password)&&!updated.includes(root))
  assert.ok(updated.includes('DB_ACCOUNT_HOST=172.20.0.0/255.255.0.0'))
  assert.ok(!readFileSync(f.runtime,'utf8').includes(material.password))
  f.calls.length=0
  assert.equal((await f.apply()).result,'already_ready')
  assert.ok(!f.calls.some(c=>c.includes('create')||c.includes('run')||c.includes('exec')))
  f.state.volume='wrong'
  await assert.rejects(f.apply(),/卷/)
  assert.equal(readFileSync(f.jobs,'utf8'),updated)
})
test('MySQL stops only its temporary container and does not grant access on a non-empty database',async t=>{
  const f=fixture(t)
  f.state.nonempty=true
  await assert.rejects(f.apply(),/空库/)
  assert.ok(!f.sql.some(s=>s.includes('CREATE USER')))
  assert.ok(f.calls.some(c=>c.includes('stop')))
  assert.ok(!f.calls.some(c=>c.includes('rm')||c.includes('prune')))
  assert.equal(readFileSync(f.jobs,'utf8'),f.original)
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {columns,expected,options,scripts,validateHistory} from './school-migrate.mjs'
import {setup,grants} from './school-grants.mjs'

const bundle=scripts()
const env={
  CAMPUS_SCHOOL_CODE:'test_01',CAMPUS_SCHOOL_DB_PORT:'3306',CAMPUS_SCHOOL_DB_HOST:'mysql.internal',
  CAMPUS_SCHOOL_MIGRATION_USER:'schema_editor',CAMPUS_SCHOOL_MIGRATION_PASSWORD:'synthetic&!secret'
}
const history=bundle.map(s=>[s.version,s.name,s.sha,s.version<=32?'baseline':'applied','1'].join('\t'))

test('bundle is contiguous, Windows and Linux digests agree, legacy schemas are distinct',()=>{
  for(const [i,s] of bundle.entries()){
    assert.equal(s.version,i+1)
    assert.equal(s.sql.includes('\r\n'),false)
    const roundtrip=s.sql.replaceAll('\n','\r\n').replaceAll('\r\n','\n')
    assert.equal(s.sha,createHash('sha256').update(roundtrip).digest('hex'))
  }
  for(const [v,count,fields] of [[32,98,854],[33,100,859],[34,101,869],[35,102,883],[36,105,915],[37,108,946]]){
    assert.equal(expected(bundle,v).size,count)
    assert.equal(columns(bundle,v).size,fields)
    assert.equal(options(['apply','--baseline=0'+v],env).baseline,v)
  }
})

test('refuse bad arguments, unsafe credentials, shared database names and isolated ports',()=>{
  for(const args of [[],['up'],['apply','--baseline=031'],['apply','--baseline=038'],['apply','--force'],['apply','--baseline=032','extra']]){
    assert.throws(()=>options(args,env),/usage/)
  }
  for(const [name,values] of Object.entries({
    CODE:['office','pilot','campus_pilot','../data','A','foo;use db'],
    DB_PORT:['0','65536','13306','13376','13386','13396','03306'],
    MIGRATION_USER:['root','ROOT','--force'],MIGRATION_PASSWORD:[''],
    DB_USER:[env.CAMPUS_SCHOOL_MIGRATION_USER],BACKUP_USER:[env.CAMPUS_SCHOOL_MIGRATION_USER],
    DB_HOST:['','bad host','db;port','localhost:13306','https://db','db..test'],
    DB_TLS:['DISABLED','PREFERRED','VERIFY_IDENTITY'],DB_CA:['./ca.pem']
  })){
    for(const value of values)assert.throws(()=>options(['apply'],{...env,['CAMPUS_SCHOOL_'+name]:value}))
  }
})

test('mysql session uses TLS, explicit schema and no reconnect or password argument',()=>{
  const {args}=options(['check'],env)
  assert.ok(args.includes('--database=campus_test_01'))
  assert.ok(args.includes('--ssl-mode=REQUIRED'))
  assert.ok(args.includes('--skip-reconnect'))
  assert.equal(args.join(' ').includes(env.CAMPUS_SCHOOL_MIGRATION_PASSWORD),false)
  const ca=resolve('server-ca.pem')
  const secure={...env,CAMPUS_SCHOOL_DB_CA:ca}
  const strict=options(['plan'],secure).args
  assert.ok(strict.includes('--ssl-mode=VERIFY_IDENTITY'))
  assert.ok(strict.includes('--ssl-ca='+ca))
  assert.throws(()=>options(['apply'],{...secure,CAMPUS_SCHOOL_DB_TLS:'REQUIRED'}))
})

test('journal refuses gaps, changed names or checksums, interrupted migrations and downgrades',()=>{
  assert.equal(validateHistory([],bundle),0)
  assert.equal(validateHistory(history,bundle),bundle.length)
  assert.equal(validateHistory(history.slice(0,32),bundle),32)
  assert.throws(()=>validateHistory(history.slice(1),bundle),/mismatch/)
  assert.throws(()=>validateHistory([...history,history[0]],bundle),/newer/)
  for(const [field,value] of [[1,'001_other.sql'],[2,'0'.repeat(64)],[3,'running'],[4,'0']]){
    const first=history[0].split('\t')
    first[field]=value
    assert.throws(()=>validateHistory([first.join('\t')],bundle))
  }
})

test('new-school accounts cannot grant schema-wide writes or match adjacent school codes',()=>{
  const admin={...env,CAMPUS_SCHOOL_DB_ADMIN_USER:'root',CAMPUS_SCHOOL_DB_ADMIN_PASSWORD:'synthetic_admin',
    CAMPUS_SCHOOL_DB_USER:'school_app',CAMPUS_SCHOOL_DB_PASSWORD:'synthetic_application',
    CAMPUS_SCHOOL_BACKUP_USER:'school_backup',CAMPUS_SCHOOL_BACKUP_PASSWORD:'synthetic_backup'}
  const config=setup(['prepare'],admin)
  const initial=grants(config,bundle,false)
  assert.match(initial[0],/REQUIRE SSL;/)
  assert.ok(initial[1].includes('campus\\_test\\_01'))
  assert.ok(grants(config,bundle,true)[1].includes('campus_test_01'))
  const [read,...write]=grants(setup(['activate'],admin),bundle,false)
  assert.ok(read.startsWith('GRANT SELECT,SHOW VIEW ON '))
  assert.equal(write.length,101)
  const rights=name=>write.find(sql=>sql.includes('`campus_quality_'+name+'`'))
  assert.match(rights('sample'),/^GRANT INSERT,UPDATE ON /)
  assert.match(rights('run'),/^GRANT INSERT,UPDATE ON /)
  assert.match(rights('charge'),/^GRANT INSERT ON /)
  for(const sql of write){
    assert.ok(sql.includes('school_app') && sql.includes('campus_test_01'))
    assert.doesNotMatch(sql,/school_backup|campus_schema_history|\.\*/)
  }
  assert.throws(()=>setup(['prepare'],{...admin,CAMPUS_SCHOOL_DB_USER:'school_backup'}))
  assert.throws(()=>setup(['activate'],{...admin,CAMPUS_SCHOOL_DB_ACCOUNT_HOST:"x' OR 1"}))
})

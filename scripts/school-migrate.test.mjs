import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {checkManualSyntax,columns,expected,options,scripts,validateHistory} from './school-migrate.mjs'
import {setup,grants,review,missingGrants} from './school-grants.mjs'

test('005 preflight parses without running any DDL and distinguishes other client errors',async()=>{
  const sent=[]
  await checkManualSyntax(async text=>sent.push(text))
  assert.equal(sent.length,2)
  assert.match(sent[0],/^PREPARE campus_005 FROM 'CREATE TABLE campus_syntax_probe \(manual BOOLEAN NOT NULL\)';$/)
  assert.equal(sent[1],'DEALLOCATE PREPARE campus_005;')
  const fail=code=>checkManualSyntax(async()=>{throw Error('MySQL client stopped (error '+code+')')})
  await assert.rejects(fail(1064),/MySQL parser incompatible with migration 005/)
  await assert.rejects(fail(1045),/error 1045/)
})

const bundle=scripts()
const env={
  CAMPUS_SCHOOL_CODE:'test_01',CAMPUS_SCHOOL_DB_PORT:'3306',CAMPUS_SCHOOL_DB_HOST:'127.0.0.1',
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
  for(const [v,count,fields] of [[32,98,854],[33,100,859],[34,101,869],[35,102,883],[36,105,915],[37,108,946],[38,110,968],[39,116,1034],[40,117,1038],[41,119,1049],[42,127,1094],[43,132,1138],[44,139,1197],[45,146,1281],[46,148,1312],[47,152,1352],[48,154,1364],[49,156,1389],[50,157,1394]]){
    assert.equal(expected(bundle,v).size,count)
    assert.equal(columns(bundle,v).size,fields)
    assert.equal(options(['apply','--baseline=0'+v],env).baseline,v)
  }
})

test('refuse bad arguments, unsafe credentials, shared database names and isolated ports',()=>{
  for(const args of [[],['up'],['apply','--baseline=031'],['apply','--baseline=051'],['apply','--force'],['apply','--baseline=032','extra']]){
    assert.throws(()=>options(args,env),/usage/)
  }
  for(const [name,values] of Object.entries({
    CODE:['office','pilot','campus_pilot','../data','A','foo;use db'],
    DB_PORT:['0','65536','13306','13376','13386','13396','13406','13416','03306'],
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
  const remote={...env,CAMPUS_SCHOOL_DB_HOST:'mysql.internal'}
  for(const flag of [undefined,'0','true'])
    assert.throws(()=>options(['check'],{...remote,CAMPUS_ALLOW_TEST_DB_TLS:flag}),error=>
      /trusted CA/.test(error.message) && /CAMPUS_SCHOOL_DB_CA=\/path\/to\/ca\.pem/.test(error.message) &&
      /CAMPUS_SCHOOL_DB_TLS=VERIFY_IDENTITY/.test(error.message) && /mount the CA file/.test(error.message))
  assert.ok(options(['plan'],{...remote,CAMPUS_ALLOW_TEST_DB_TLS:'1'}).args.includes('--ssl-mode=REQUIRED'))
  const secure={...remote,CAMPUS_SCHOOL_DB_CA:ca}
  const strict=options(['plan'],secure).args
  assert.ok(strict.includes('--ssl-mode=VERIFY_IDENTITY'))
  assert.ok(strict.includes('--ssl-ca='+ca))
  const legacy=options(['apply'],{...secure,CAMPUS_SCHOOL_DB_TLS:'REQUIRED'})
  assert.ok(legacy.args.includes('--ssl-mode=VERIFY_IDENTITY') && legacy.args.includes('--ssl-ca='+ca))
  assert.match(legacy.tlsWarning,/deprecated/)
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
  assert.equal(write.length,149)
  const rights=name=>write.find(sql=>sql.includes('`campus_quality_'+name+'`'))
  assert.match(write.find(sql=>sql.includes('`campus_flow_rule`')),/^GRANT INSERT,UPDATE ON /)
  assert.match(rights('sample'),/^GRANT INSERT,UPDATE ON /)
  assert.match(rights('run'),/^GRANT INSERT,UPDATE ON /)
  assert.match(rights('charge'),/^GRANT INSERT ON /)
  for(const table of ['credit_order','credit_review','license_grant','point_statement','point_plan','point_event','audit','archive','archive_evidence','archive_part','approval_record','budget_entry','model_policy','finance_handover','flow_snapshot','flow_requirement',
      'meal_rotation','leave_policy','leave_work','leave_file','payment_policy','pay_dispatch','pay_event','pay_receipt','pay_reference','pay_voucher'])
    assert.match(write.find(sql=>sql.includes('`campus_'+table+'`')),/^GRANT INSERT ON /)
  for(const table of ['meal_requirement','pay_batch','pay_item','leave_plan','leave_step'])
    assert.match(write.find(sql=>sql.includes('`campus_'+table+'`')),/^GRANT INSERT,UPDATE ON /)
  for(const sql of write){
    assert.ok(sql.includes('school_app') && sql.includes('campus_test_01'))
    assert.doesNotMatch(sql,/school_backup|campus_schema_history|\.\*/)
  }
  assert.throws(()=>setup(['prepare'],{...admin,CAMPUS_SCHOOL_DB_USER:'school_backup'}))
  assert.throws(()=>setup(['activate'],{...admin,CAMPUS_SCHOOL_DB_ACCOUNT_HOST:"x' OR 1"}))
})

test('existing schools require a matching database confirmation and only lose excess direct rights',()=>{
  const admin={...env,CAMPUS_SCHOOL_DB_ADMIN_USER:'root',CAMPUS_SCHOOL_DB_ADMIN_PASSWORD:'synthetic_admin',
    CAMPUS_SCHOOL_DB_USER:'school_app',CAMPUS_SCHOOL_DB_PASSWORD:'synthetic_application',
    CAMPUS_SCHOOL_BACKUP_USER:'school_backup',CAMPUS_SCHOOL_BACKUP_PASSWORD:'synthetic_backup'}
  for(const args of [['harden'],['audit','--yes'],['harden','--confirm=campus_test_02']])
    assert.throws(()=>setup(args,admin),/usage/)
  const settings=setup(['harden','--confirm=campus_test_01'],admin)
  const app='`school_app`@`127.0.0.1`',backup='`school_backup`@`127.0.0.1`'
  const scope='`campus_test_01`'
  const rows=who=>['GRANT USAGE ON *.* TO '+who,'GRANT SELECT, SHOW VIEW ON '+scope+'.* TO '+who]
  const write=grants(setup(['activate'],admin),bundle,true).slice(1).map(line=>
    line.split(' TO ')[0].replaceAll(',',', ')+' TO '+app)
  const assess=(a,b=rows(backup))=>review(settings,bundle,true,[a,b])
  const fresh=[...rows(app),...write]
  assert.deepEqual(assess(fresh),[])
  const legacy=fresh.map(row=>row.includes('`campus_audit`')?row.replace('INSERT','INSERT, UPDATE, DELETE'):row)
  assert.deepEqual(assess(legacy),["REVOKE UPDATE,DELETE ON `campus_test_01`.`campus_audit` FROM 'school_app'@'127.0.0.1';"])
  for(const extra of [
    'GRANT UPDATE ON *.* TO '+app,
    'GRANT INSERT, UPDATE, DELETE ON '+scope+'.* TO '+app,
    'GRANT `school_role`@`%` TO '+app,
    'GRANT UPDATE (`actor_id`) ON '+scope+'.`campus_audit` TO '+app,
    'GRANT DELETE ON '+scope+'.`campus_schema_history` TO '+app,
    'GRANT ALL PRIVILEGES ON `campus_test_02`.* TO '+app
  ])assert.throws(()=>assess([...legacy,extra]),/manual review/)
  assert.throws(()=>assess(legacy,[...rows(backup),'GRANT INSERT ON '+scope+'.`campus_audit` TO '+backup]),/backup/)
  assert.throws(()=>assess(fresh.filter(r=>!r.includes('campus_model_policy'))),/missing required/)
})

test('existing schools can regrant only missing direct writes without revoking anything',()=>{
  const admin={...env,CAMPUS_SCHOOL_DB_ADMIN_USER:'root',CAMPUS_SCHOOL_DB_ADMIN_PASSWORD:'synthetic_admin',
    CAMPUS_SCHOOL_DB_USER:'school_app',CAMPUS_SCHOOL_DB_PASSWORD:'synthetic_application',
    CAMPUS_SCHOOL_BACKUP_USER:'school_backup',CAMPUS_SCHOOL_BACKUP_PASSWORD:'synthetic_backup'}
  for(const args of [['regrant'],['regrant','--yes'],['regrant','--confirm=campus_test_02']])
    assert.throws(()=>setup(args,admin),/usage/)
  const settings=setup(['regrant','--confirm=campus_test_01'],admin)
  const app='`school_app`@`127.0.0.1`',scope='`campus_test_01`'
  const read='GRANT SELECT, SHOW VIEW ON '+scope+'.* TO '+app
  const full=['GRANT USAGE ON *.* TO '+app,read,
    ...grants(setup(['activate'],admin),bundle,true).slice(1).map(line=>
      line.split(' TO ')[0].replaceAll(',',', ')+' TO '+app)]
  assert.deepEqual(missingGrants(settings,bundle,true,full),[])
  const missingTables=new Set(['campus_audit','campus_flow_rule','campus_quality_sample','campus_quality_run'])
  const missing=full.filter(row=>![...missingTables].some(name=>row.includes('.'+ '`'+name+'`')))
  const plan=missingGrants(settings,bundle,true,missing)
  assert.equal(plan.length,4)
  assert.ok(plan.some(sql=>sql==='GRANT INSERT ON '+scope+'.`campus_audit` TO '+"'school_app'@'127.0.0.1';"))
  assert.ok(plan.some(sql=>sql==='GRANT INSERT,UPDATE ON '+scope+'.`campus_flow_rule` TO '+"'school_app'@'127.0.0.1';"))
  assert.ok(plan.every(sql=>sql.startsWith('GRANT ') && !sql.includes('REVOKE')))
  const legacy=full.map(row=>row.includes('`campus_audit`')?row.replace('INSERT','INSERT, UPDATE, DELETE'):row)
  assert.deepEqual(missingGrants(settings,bundle,true,legacy),[])
  const partial=full.map(row=>row.includes('`campus_quality_run`')?row.replace('INSERT, UPDATE','SELECT, INSERT'):row)
  assert.deepEqual(missingGrants(settings,bundle,true,partial),
    ["GRANT UPDATE ON `campus_test_01`.`campus_quality_run` TO 'school_app'@'127.0.0.1';"])
  for(const extra of [
    'GRANT UPDATE ON *.* TO '+app,
    'GRANT INSERT, UPDATE, DELETE ON '+scope+'.* TO '+app,
    'GRANT `school_role`@`%` TO '+app,
    'GRANT UPDATE (`actor_id`) ON '+scope+'.`campus_audit` TO '+app,
    'GRANT DELETE ON '+scope+'.`campus_schema_history` TO '+app,
    'GRANT ALL PRIVILEGES ON `campus_test_02`.* TO '+app
  ])assert.throws(()=>missingGrants(settings,bundle,true,[...full,extra]),/manual review/)
  assert.throws(()=>missingGrants(settings,bundle,true,full.filter(row=>!row.includes('SELECT, SHOW VIEW'))),/manual review/)
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {createCompany} from './company-core.mjs'
import {approvedExample,demoStaff} from './company-sample.mjs'
import {companyServer} from './company-http.mjs'
import {operate} from './company-server.mjs'
import {verifyLicense} from './school-license.mjs'

const {privateKey:key,publicKey}=generateKeyPairSync('ed25519')
const clock=()=>new Date('2026-11-30T16:20:00Z')
const schoolCode='school_a', school={schoolCode,name:'示例学校',owner:'林老师'}
const contract={schoolCode,contract:'HT-A',fromMonth:'2026-03',toMonth:'2026-12',amountCents:390000,
  plan:'标准版',amount:100,priceVersion:'T1',inputPrice:5,outputPrice:12,guide:1,invoice:2,receipt:3,contractPrice:4}
const month='2026-12',ref={schoolCode,month}
function fixture(t){
  const app=createCompany({path:':memory:',key,clock})
  t.after(()=>app.close())
  const p=demoStaff(app)
  const ops=(a,d)=>app.perform('ops',a,d)
  ops('school',school)
  ops('contract',contract)
  return {app,ops,p}
}
function random(){return randomBytes(18).toString('hex')}
const passwords=()=>['ops','admin','finance','reviewer'].map(role=>({username:role,name:'用户'+role,role,password:random(),allSchools:true,schoolCodes:[]}))

test('客户档案校码固定、编辑防覆盖，停用后停止签发，财务和售后不可发放',t=>{
  const {app,ops}=fixture(t)
  assert.throws(()=>ops('school',school))
  assert.throws(()=>ops('school',{...school,schoolCode:'pilot'}))
  assert.throws(()=>app.perform('finance','plan',ref))
  assert.throws(()=>app.perform('support','contract',contract))
  const change={...school,enabled:false,version:1}
  ops('updateSchool',change)
  assert.throws(()=>ops('updateSchool',change))
  assert.throws(()=>ops('plan',ref))
  ops('updateSchool',{...change,enabled:true,version:2})
  const plan=approvedExample(app,'plan',ref)
  assert.equal(verifyLicense(app.license(plan.serial,'ops'),publicKey).amount,100)
  assert.throws(()=>app.license(plan.serial,'support'))
  assert.equal(app.view('ops').audit.find(a=>a.action==='review').username,'reviewer')
  assert.equal(app.view('support').contracts.length,0)
  assert.equal(app.view('support').licenses.length,0)
})
test('北京时间到期前 30 天提醒、跟进与衔接续约，拒绝重叠及合同外签发',t=>{
  const {app,ops}=fixture(t)
  assert.equal(app.view('ops').renewals[0].daysLeft,30)
  ops('follow',{schoolCode,contract:'HT-A',note:'已联系'})
  assert.equal(app.view('ops').renewals[0].followNote,'已联系')
  assert.throws(()=>ops('contract',{...contract,contract:'HT-B'}))
  assert.throws(()=>ops('plan',{schoolCode,month:'2027-01'}))
  ops('contract',{...contract,contract:'HT-B',fromMonth:'2027-01',toMonth:'2028-12'})
  assert.equal(app.view('finance').renewals.length,0)
  assert.equal(ops('plan',{schoolCode,month:'2027-01'}).contract,'HT-B')
  assert.throws(()=>ops('plan',{schoolCode,month:'2028-01'}))
})
test('版本接管、升级、同结构回退、跨结构拒绝，工单关联学校并留存关闭重开历史',t=>{
  const {app,ops}=fixture(t)
  const support=(a,d)=>app.perform('support',a,d)
  const first={schoolCode,action:'adopt',sequence:1,schema:47,revision:'a'.repeat(40),release:'1.0.0-rc.3'}
  const newer={...first,action:'upgrade',sequence:2,revision:'b'.repeat(40),backup:'B02'}
  support('delivery',first)
  assert.throws(()=>support('delivery',{...newer,backup:''}))
  support('delivery',newer)
  support('delivery',{...first,action:'rollback',backup:'B03'})
  assert.throws(()=>support('delivery',newer))
  support('delivery',{...newer,sequence:3,schema:48})
  assert.throws(()=>support('delivery',{...first,action:'rollback',backup:'B04'}))
  ops('school',{schoolCode:'school_b',name:'另一学校'})
  const {id}=support('ticket',{schoolCode,title:'打印异常',owner:'小林',priority:'high',note:'已受理'})
  const state={schoolCode,id,state:'closed',note:'已验收'}
  assert.throws(()=>support('progress',{...state,schoolCode:'school_b'}))
  support('progress',{...state,state:'working'})
  support('progress',state)
  assert.throws(()=>support('progress',state))
  ops('progress',{...state,state:'open',note:'复现'})
  assert.deepEqual(app.view('support').tickets[0].history.map(e=>e.state),['open','working','closed','open'])
})
test('同源接口保护、角色、登录限速、过期、登出及下载权限',async t=>{
  const {app,p}=fixture(t)
  const plan=approvedExample(app,'plan',ref)
  assert.throws(()=>app.provision([{username:'admin',name:'一',role:'admin',password:'weak'}]))
  let now=Date.now()
  const server=companyServer(app,{demo:true,clock:()=>now})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const origin='http://127.0.0.1:'+server.address().port
  let cookie='',csrf=''
  const call=(path,data,headers={})=>fetch(origin+'/ops/'+path,{method:data?'POST':'GET',
    headers:{origin,cookie,'x-csrf-token':csrf,'content-type':'application/json',...headers},
    body:data?JSON.stringify(data):undefined})
  const login=async role=>{
    const res=await call('login',{username:role,password:p[role]})
    assert.equal(res.status,200)
    assert.match(res.headers.get('set-cookie'),/HttpOnly/)
    cookie=res.headers.get('set-cookie').split(';')[0]
    const view=await res.json()
    csrf=view.csrf
    assert.equal(view.role,role)
    assert.ok(!JSON.stringify(view).includes('BEGIN PRIVATE'))
    return view
  }
  assert.equal((await call('view')).status,401)
  assert.equal((await call('login',{}, {origin:'http://localhost:8888'})).status,403)
  for(let i=0;i<6;i++)assert.equal((await call('login',{username:'support',password:'x'})).status,i===5?429:401)
  now+=61000
  const data=await login('support')
  assert.deepEqual(data.audit,[])
  assert.equal((await call('license?serial='+plan.serial)).status,403)
  const payload={action:'follow',data:{schoolCode,contract:'HT-A',note:'已联系'}}
  assert.equal((await call('action',payload)).status,403)
  await login('ops')
  assert.equal((await call('action',payload,{'x-csrf-token':'bad'})).status,403)
  assert.equal((await call('action',payload)).status,200)
  const res=await call('license?serial='+plan.serial)
  assert.equal(verifyLicense(await res.text(),publicKey).serial,plan.serial)
  assert.equal((await call('logout',{})).status,200)
  assert.equal((await call('view')).status,401)
  await login('finance')
  assert.equal((await call('license?serial='+plan.serial)).status,403)
  now+=20*60000
  assert.equal((await call('view')).status,401)
})
test('独立运营库初始化、备份与隔离恢复，拒绝错误摘要、换密钥及覆盖原库',async t=>{
  const root=mkdtempSync(join(tmpdir(),'co-test-'))
  t.after(()=>rmSync(root,{force:true,recursive:true}))
  const data=join(root,'primary'),other=join(root,'restore'),out=join(root,'backup.db')
  const passphrase=random()
  const put=(name,text)=>{writeFileSync(join(root,name),text,{mode:0o600});return join(root,name)}
  const roster=passwords()
  const args=['--passwords',put('staff',JSON.stringify(roster)),'--pass-file',put('pass',passphrase),
    '--key',put('sign.pem',key.export({format:'pem',type:'pkcs8',passphrase,cipher:'aes-256-cbc'}))]
  await operate(['init','--data',data,...args])
  const path=join(data,'operations.sqlite')
  const first=createCompany({path,key,clock})
  for(const u of roster)first.change(u.username,u.password,random())
  first.perform('ops','school',school)
  first.perform('ops','contract',contract)
  const signed=approvedExample(first,'plan',ref)
  const saved=first.license(signed.serial,'ops')
  first.close()
  assert.throws(()=>createCompany({path,key:generateKeyPairSync('ed25519').privateKey}))
  const backup=await operate(['backup','--data',data,'--out',out])
  assert.equal(backup.grants,1)
  await assert.rejects(operate(['backup','--data',data,'--out',out]))
  const restore=['restore',...args,'--source',out,'--sha256']
  await assert.rejects(operate([...restore,'f'.repeat(64),'--data',other]))
  const wrong=put('wrong.pem',generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8',passphrase,cipher:'aes-256-cbc'}))
  await assert.rejects(operate([...restore.map(x=>x===args.at(-1)?wrong:x),backup.sha256,'--data',other]),/签发密钥不匹配/)
  await assert.rejects(operate([...restore,backup.sha256,'--data',data]))
  await operate([...restore,backup.sha256,'--data',other])
  const app=createCompany({path:join(other,'operations.sqlite'),key,clock})
  try{
    assert.throws(()=>app.license(signed.serial,'ops'))
    app.change('ops',roster[0].password,random())
    assert.equal(app.license(signed.serial,'ops'),saved)
  }finally{app.close()}
})

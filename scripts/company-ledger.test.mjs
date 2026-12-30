import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {generateKeyPairSync,createHash} from 'node:crypto'
import {initLedger,ledgerAction,ledgerView,licenseFile,statementFile} from './company-ledger.mjs'
import {verifyLicense,issueLicense} from './school-license.mjs'

const {privateKey:key,publicKey}=generateKeyPairSync('ed25519')
const month='2026-12', now='2026-12-10T05:30:00Z', after='2027-01-15T07:30:00Z'
const assurance='已核对校方审批回执和银行收款凭证'
function open(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF')
  initLedger(db)
  initLedger(db)
  return db
}
function school(db,schoolCode='school01'){
  const period={schoolCode,month}
  const contract={schoolCode,contract:'HT-'+schoolCode,fromMonth:'2026-01',toMonth:'2028-12',
    plan:'标准版',amount:100,amountCents:59000,priceVersion:'01',inputPrice:5,outputPrice:15,
    guide:7,invoice:1,receipt:3,contractPrice:4}
  const ensure=(ok,message)=>{if(!ok)throw Error(message)}
  const call=(action,data,params={})=>ledgerAction({
    db,key,actor:['receive','statement'].includes(action)?'finance':'ops',month,now,contract,ensure,...params
  },action,{...period,...data})
  const plan=call('plan')
  const order=(orderNo,amount=15)=>({...period,serial:plan.serial,orderNo,amount,amountCents:4500})
  const paid=(orderNo,paymentRef)=>({orderNo,amountCents:4500,paymentRef,note:assurance})
  const next={month:'2027-01',now:after,contract:null}
  const settle=(doc,opts={})=>call('statement',{...upload(doc),...opts},next)
  const buy=(no,paymentRef)=>{
    call('order',{order:order(no)})
    call('receive',paid(no,paymentRef))
    return call('credit',{orderNo:no})
  }
  return {period,contract,plan,call,order,paid,buy,settle,next}
}
const upload=doc=>{
  const bytes=Buffer.from(JSON.stringify(doc))
  return {sha256:createHash('sha256').update(bytes).digest('hex'),bytes}
}
function invoice(db,grants){
  const {schoolCode,month,amount:base}=grants[0]
  let extra=0
  const plans=grants.map(({serial,amount,guide,invoice,receipt,inputPrice,outputPrice,contractPrice},i)=>{
    if(i)extra+=amount
    return {version:i+1,action:i?'add':'plan',base,amount,extra,guide,invoice,receipt,
      inputPrice,outputPrice,contract:contractPrice,serial,signedFile:licenseFile(db,serial)}
  })
  const events=[{source:'agent',service:'guide',version:1,state:'success',inputTokens:0,outputTokens:0,
    id:'9007199254740997',settled:'7'}]
  const totals={calls:1,success:1,running:0,released:0,inputTokens:0,outputTokens:0,settled:'7',reserved:'0',
    available:String(base+extra-7),overage:'0',agentPoints:'7',modelPoints:'0'}
  return {format:1,schoolCode,month,version:plans.length,licensed:true,plans,events,totals,
    frozenAt:'2026-12-31T16:00:02Z'}
}

test('学校套餐只能从有效合同签发，跨年窗口、幂等、密钥隔离和只追加保护',t=>{
  const db=open(t)
  const {plan,call,contract}=school(db)
  assert.deepEqual(call('plan'),plan)
  assert.equal(ledgerView(db).licenses.length,1)
  const g=verifyLicense(licenseFile(db,plan.serial),publicKey)
  assert.equal(g.contract,contract.contract)
  assert.equal(g.amountCents,0)
  assert.equal(g.amount,100)
  assert.equal(g.inputPrice,5)
  assert.equal(licenseFile(db,'unknown'),null)
  assert.throws(()=>call('plan',{amount:1000}),/字段/)
  assert.throws(()=>call('plan',{month:'2027-01'},{actor:'finance'}),/无权/)
  assert.throws(()=>call('plan',{month:'2026-11'}),/十二个月/)
  assert.throws(()=>call('plan',{month:'2028-01'}),/十二个月/)
  assert.equal(call('plan',{month:'2027-12'}).month,'2027-12')
  assert.throws(()=>call('plan',{},{contract:{...contract,amount:200}}),/不同/)
  assert.throws(()=>call('plan',{},{contract:{...contract,toMonth:'2026-11'}}),/合同/)
  assert.throws(()=>call('plan',{},{key:generateKeyPairSync('ed25519').privateKey}),/验签失败/)
  assert.throws(()=>db.exec("UPDATE issuer_license SET file='x'"),/append-only/)
  assert.throws(()=>db.exec('DELETE FROM issuer_license'),/append-only/)
})

test('校方订单、实收与签发职责分离，校码、套餐、实收金额及跨校流水均需核实',t=>{
  const db=open(t),a=school(db),b=school(db,'school02')
  const orderNo='CZ-001',order=a.order(orderNo),paid=a.paid(orderNo,'PAY-001')
  for(const bad of [{month:'2027-01'},{serial:'wrong'},{schoolCode:'school02'},{amount:-1},{amountCents:'4500'},
    {state:'approved'},{amountCents:100000001},{orderNo:'CZ/1'}]){
    assert.throws(()=>a.call('order',{order:{...order,...bad}}))
  }
  const pending=a.call('order',{order})
  assert.equal(pending.state,'pending')
  assert.deepEqual(a.call('order',{order}),pending)
  assert.throws(()=>a.call('order',{order:{...order,amount:19}}),/已登记/)
  assert.throws(()=>b.call('order',{order:b.order(orderNo)}),/已登记/)
  assert.throws(()=>a.call('credit',{orderNo}),/尚未确认/)
  assert.throws(()=>a.call('receive',paid,{actor:'ops'}),/无权/)
  assert.throws(()=>a.call('receive',paid,{month:'2027-01'}),/仅限当月/)
  assert.throws(()=>a.call('receive',{...paid,amountCents:4499}),/金额/)
  assert.throws(()=>a.call('receive',{...paid,note:' '}),/依据/)
  assert.throws(()=>b.call('receive',paid),/未找到/)
  assert.equal(a.call('receive',paid).state,'paid')
  assert.equal(a.call('receive',paid).state,'paid')
  assert.throws(()=>a.call('receive',{...paid,paymentRef:'PAY-002'}),/已核收/)
  b.call('order',{order:b.order('CZ-002')})
  assert.throws(()=>b.call('receive',b.paid('CZ-002','PAY-001')),/已核收/)
  assert.throws(()=>a.call('credit',{orderNo},{actor:'finance'}),/无权/)
  const signed=a.call('credit',{orderNo})
  assert.deepEqual(a.call('credit',{orderNo}),signed)
  assert.equal(a.call('receive',paid).state,'issued')
  assert.equal(a.call('order',{order}).state,'issued')
  const g=verifyLicense(licenseFile(db,signed.serial),publicKey)
  for(const k of ['orderNo','amount','amountCents','month','schoolCode'])assert.equal(g[k],order[k])
  assert.equal(g.paymentRef,paid.paymentRef)
  assert.equal(g.baseSerial,a.plan.serial)
  assert.doesNotMatch(JSON.stringify(ledgerView(db)),/signedFile|signature|payload|PRIVATE KEY/)
  assert.equal(ledgerView(db).licenses.length,3)
})

test('月度上限包含已收款待签发的额度，回滚不会留下半笔发放',t=>{
  const db=open(t),a=school(db)
  for(let i=0;i<=10;i++){
    const no='CZ-'+i
    a.call('order',{order:a.order(no,100_000_000)})
    if(i<10)a.call('receive',a.paid(no,'TX-'+i))
    else assert.throws(()=>a.call('receive',a.paid(no,'TX-'+i)),/上限/)
  }
  db.exec('BEGIN IMMEDIATE')
  const {serial}=a.call('credit',{orderNo:'CZ-1'})
  db.exec('ROLLBACK')
  assert.equal(licenseFile(db,serial),null)
  assert.throws(()=>a.settle(invoice(db,[a.plan])),/未完成签发/)
})

test('月结复核原件、完整签发集合、计费结果和不可替换的历史原件',t=>{
  const db=open(t),a=school(db)
  const one=a.buy('CZ-101','PAY-101'),two=a.buy('CZ-102','PAY-102')
  const doc=invoice(db,[a.plan,two,one]) // 校方实际导入顺序可以不同
  assert.throws(()=>a.call('statement',upload(doc)),/已结束/)
  assert.throws(()=>a.call('statement',upload(doc),{...a.next,actor:'ops'}),/无权/)
  assert.throws(()=>a.settle(invoice(db,[a.plan,one])),/数量/)
  assert.throws(()=>a.settle(doc,{sha256:'0'.repeat(64)}),/摘要/)
  assert.throws(()=>a.settle({...doc,frozenAt:'2027-02-04T00:00:00Z'}),/冻结时间/)
  assert.throws(()=>a.settle({...doc,totals:{...doc.totals,available:'122'}}),/合计/)
  const mismatch=structuredClone(doc),p=mismatch.plans[2]
  p.signedFile=issueLicense({...verifyLicense(p.signedFile,publicKey),paymentRef:'PAY-X'},key)
  assert.throws(()=>a.settle(mismatch),/原件/)
  const preliminary=structuredClone(doc)
  preliminary.licensed=false
  for(const plan of preliminary.plans)plan.signedFile=plan.serial=''
  assert.throws(()=>a.settle(preliminary),/试算/)
  const saved=a.settle(doc)
  assert.equal(saved.totals.available,'123')
  assert.deepEqual(saved,a.settle(doc))
  assert.deepEqual(ledgerView(db).statements,[saved])
  assert.equal(saved.sha256,upload(doc).sha256)
  assert.deepEqual(statementFile(db,doc.schoolCode,doc.month),upload(doc).bytes)
  assert.equal(statementFile(db,'school02',doc.month),null)
  assert.throws(()=>a.settle({...doc,frozenAt:'2027-01-01T05:00:00Z'}),/不可覆盖/)
})

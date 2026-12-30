import test from 'node:test'
import { strict as assert } from 'node:assert'
import { approvalInput, creditInput, grantFile, orderReceipt } from '../src/commercial.ts'
import { billingDraft, billingInput, poolStatus, statementCsv, usageCsv } from '../src/school-billing.ts'
import { downloadStatement, setToken } from '../src/api.ts'

const month='2027-01',requestId=crypto.randomUUID()
const data={amount:'5000',yuan:'10.29',reason:'  教研材料  ',actor:'管理员',amountCents:1}
test('充值按分精确换算，校方只能申请金额和积分，客户端不传操作者和状态',()=>{
  assert.deepEqual(creditInput(month,data,requestId),{month,requestId,amount:5000,amountCents:1029,reason:'教研材料'})
  for(const [yuan,cents] of [['0.01',1],['0.1',10],['10',1000],['1000000.00',100000000]])
    assert.equal(creditInput(month,{...data,yuan},requestId).amountCents,cents)
  for(const yuan of ['0','0.00','1.000','1e5','-0.01','+3','1000000.01','¥ 3.00','0.1.2'])
    assert.throws(()=>creditInput(month,{...data,yuan},requestId))
  for(const amount of ['0','-1','1.0','1e2','100000001'])assert.throws(()=>creditInput(month,{...data,amount},requestId))
  for(const reason of ['  ','长'.repeat(201)])assert.throws(()=>creditInput(month,{...data,reason},requestId))
})
test('审批及签发交接资料使用精简字段，仅已批准未入账的订单可导出',()=>{
  const fields={serial:'BASE-v1',month,orderNo:'PO-12345',amount:5000,amountCents:1029}
  const item={...fields,creator:'校管理员',state:'pending',reason:'不应被导出',paymentRef:'线下'}
  assert.deepEqual(approvalInput(item,'approve',' 同意 '),{orderNo:item.orderNo,action:'approve',note:'同意'})
  assert.throws(()=>approvalInput({...item,state:'granted'},'approve','再次通过'))
  assert.throws(()=>approvalInput(item,'reject','  '))
  for(const state of ['pending','rejected','granted'])assert.throws(()=>orderReceipt('test',{...item,state}))
  assert.deepEqual(orderReceipt('test',{...item,state:'approved'}),{schoolCode:'test',...fields})
})
test('签名外层检查防止误传无关 JSON、密钥、损坏编码或超限文件',async()=>{
  const json='{"payload":"xx_x9","signature":"y-y"}'
  assert.equal(await grantFile(new Blob([json])),json)
  for(const value of ['', 'x'.repeat(16385), new Uint8Array([0xff]), 'not-json', 'null',
    '{"payload":"a","signature":"x="}', '{"payload":"p","signature":"s","privateKey":"reject"}',
    '{"privateKey":"redacted"}','{"payload":[],"signature":"x"}'])
    await assert.rejects(grantFile(new Blob([value])))
})
test('已有授权时禁止继续试算，CSV 提示与额度信息区分正式、试算和未续期',()=>{
  const b={month,currentMonth:month,managed:true,licensed:true,enabled:true,base:5000,extra:0,version:3,
    totals:{reserved:'0',settled:'5000',available:'0',overage:'0',agentPoints:'5000',modelPoints:'0',
      calls:1,success:1,running:0,released:0,inputTokens:0,outputTokens:0}}
  const draft={...billingDraft({...b,enabled:false},'plan'),reason:'试算',amount:'100'}
  assert.throws(()=>billingInput(b,draft,requestId),/签发文件/)
  assert.throws(()=>billingInput({...b,licensed:false},draft,requestId),/签发文件/)
  assert.match(poolStatus(b).alert,/授权额度/)
  assert.equal(poolStatus({...b,enabled:false,licensed:false}).alert,'本月未授权')
  assert.doesNotMatch(statementCsv(b),/试算|模拟/)
  assert.doesNotMatch(usageCsv({month,group:'event',events:[]},true),/试算|模拟/)
})
test('冻结文件要求有效月份，以原始字节交付，拒绝错误类型',async()=>{
  const oldFetch=globalThis.fetch,doc=globalThis.document
  const signal=new AbortController().signal
  setToken('temporary-test')
  try{
    const payload='{ "value":123, "statement":"保留空格" }\n'
    const anchor={click(){}}
    globalThis.document={createElement:()=>anchor}
    globalThis.fetch=async(url,options)=>{
      assert.equal(url,'/api/v1/admin/commercial/statement/export?month='+month)
      assert.equal(options.method,'GET')
      return new Response(payload,{headers:{'Content-Type':'application/json; charset=UTF-8'}})
    }
    await assert.rejects(downloadStatement('2027-01&school=other',signal))
    const timer=globalThis.setTimeout
    try{
      globalThis.setTimeout=(fn,t)=>timer(fn,t).unref()
      await downloadStatement(month,signal)
    }finally{globalThis.setTimeout=timer}
    assert.equal(await (await oldFetch(anchor.href)).text(),payload)
    URL.revokeObjectURL(anchor.href)
    globalThis.fetch=async()=>new Response('<html/>',{headers:{'Content-Type':'text/html'}})
    await assert.rejects(downloadStatement(month,signal))
  }finally{
    globalThis.document=doc
    globalThis.fetch=oldFetch
    setToken()
  }
})

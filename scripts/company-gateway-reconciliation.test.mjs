import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {createCompany} from './company-core.mjs'
import {approvedExample,demoStaff,sha} from './company-sample.mjs'

test('公司月结 · 先复算校方签名套餐和本地业务，再逐笔比对模型，同总额错流水不能对平', async t=>{
  const month='2027-01',key=generateKeyPairSync('ed25519').privateKey
  let now=new Date('2027-01-16T00:00:00Z'),fail=false
  const app=createCompany({path:':memory:',key,clock:()=>now,gateway:{
    routes:{primary:{model:'offline'}},infer:async()=>{
      if(fail)throw Object.assign(new Error(),{code:'INVALID_ADVICE',inputTokens:100,outputTokens:20})
      return {advice:{CATEGORY:'CONFIRM_POLICY'},inputTokens:100,outputTokens:20}
    }
  }})
  t.after(()=>app.close())
  demoStaff(app)
  const docs=[]
  for(const schoolCode of ['alpha','bravo']){
    const ref={schoolCode,month},note='合成月结测试'
    app.perform('ops','school',{schoolCode,name:'实验学校'+schoolCode})
    app.perform('ops','contract',{schoolCode,contract:'HT-'+schoolCode,plan:'月结套餐',priceVersion:'P1',
      fromMonth:month,toMonth:month,amount:10,amountCents:1000,inputPrice:5,outputPrice:15,
      guide:1,invoice:2,receipt:2,contractPrice:3})
    const {serial}=approvedExample(app,'plan',ref)
    app.gatewayAction('ops',{schoolCode,action:'configure',note,version:0,route:'primary',enabled:true,
      unitPriceCents:20,inputCostCents:100,outputCostCents:300})
    const {secret}=app.gatewayAction('ops',{schoolCode,action:'issue',note,version:1})
    const ask=requestId=>app.advise(secret,{...ref,serial,requestId,scene:'guide',
      evidence:{task:'CLAIM_GUIDE',facts:{CATEGORY:'REQUIRED'},signals:{CATEGORY:['procurement']}}})
    fail=false
    const {inputTokens,outputTokens,settled}=await ask('1')
    fail=true
    await assert.rejects(ask('2'),{status:502})
    const row={source:'model',service:'guide',version:1,state:'released',inputTokens:0,outputTokens:0,settled:'0'}
    docs.push({...ref,format:1,version:1,licensed:true,frozenAt:'2027-02-01T00:00:00Z',
      plans:[{version:1,action:'plan',base:10,amount:10,extra:0,inputPrice:5,outputPrice:15,guide:1,
        invoice:2,receipt:2,contract:3,serial,signedFile:app.license(serial,'ops')}],
      events:[{...row,source:'agent',service:'invoice',id:'1',state:'success',settled:'2'},
        {...row,id:schoolCode==='alpha'?'1':'9',state:'success',inputTokens,outputTokens,settled},
        {...row,id:'2'},{...row,id:'3'}],
      totals:{calls:4,success:2,running:0,released:2,inputTokens,outputTokens,settled:'2.0008',
        reserved:'0',available:'7.9992',overage:'0',agentPoints:'2',modelPoints:'0.0008'}})
  }
  now=new Date('2027-02-02T00:00:00Z')
  for(const doc of docs){
    const {schoolCode}=doc
    const report=()=>app.gatewayReport('finance',schoolCode,month)
    assert.equal(report().reconciliation,'pending')
    const submit=()=>{
      const bytes=Buffer.from(JSON.stringify(doc))
      app.perform('finance','statement',{schoolCode,month,bytes,sha256:sha(bytes)})
    }
    submit()
    submit()
    const {reconciliation,differences,settled}=report()
    assert.equal(settled,'0.0008')
    assert.equal(reconciliation,schoolCode==='alpha'?'matched':'mismatch')
    assert.equal(differences.length,schoolCode==='alpha'?0:2)
    const history=app.view('finance').statements.find(s=>s.schoolCode===schoolCode)
    assert.equal(history.gatewayStatus,reconciliation)
    doc.events[1].id='10'
    assert.throws(submit,/已留档/)
    assert.deepEqual(report().differences,differences)
  }
})

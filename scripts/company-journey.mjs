// Only loaded by the isolated Windows rehearsal. The company file sits outside the school
// installation and survives its restore. The key, in contrast, only lives in the test process.
import assert from 'node:assert/strict'
import {createHash,createPublicKey} from 'node:crypto'
import {existsSync,writeFileSync,rmSync} from 'node:fs'
import {relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {grantFile,orderReceipt} from '../apps/web/src/commercial.ts'
import {demoStaff} from './company-sample.mjs'
import {createCompany} from './company-core.mjs'
import {verifyLicense} from './school-license.mjs'
import {reconcileStatement} from './statement-check.mjs'
import {release} from './school-release.mjs'
import {deliveryFixture} from './school-delivery-fixture.mjs'
import {deliver} from './school-delivery.mjs'
import {acceptSchool,licenseStatus} from './school-acceptance.mjs'
import {simulatedGateway,schoolInference,checkModels} from './company-ai-journey.mjs'

export function openCompany(key,restored,step,gateway){
  const root=fileURLToPath(new URL('../.local/verification/school/',import.meta.url))
  assert.match(relative(root,process.cwd()).replaceAll('\\','/'),/^[a-f0-9]{32}\/pilot$/)
  const path=resolve('../issuer.sqlite')
  assert.equal(existsSync(path),!!(restored||gateway))
  const publicKey=createPublicKey(key)
  let earlier
  const company=createCompany({path,key,clock:()=>earlier??new Date(),gateway:gateway?simulatedGateway():undefined})
  if(!restored&&!gateway)demoStaff(company)
  const ops=(action,data)=>company.perform('ops',action,data)
  function approve(request){
    const {id,schoolCode}=request
    assert.equal(request.state,'pending')
    assert.ok(!request.serial)
    const command={id,schoolCode,decision:'approve',note:'复核套餐、校码与收款凭据'}
    assert.throws(()=>ops('review',command))
    const approved=company.perform('reviewer','review',command)
    assert.equal(company.perform('reviewer','review',command).serial,approved.serial)
    assert.ok(approved.serial)
    return approved
  }
  const finance=(action,data)=>company.perform('finance',action,data)
  const read=async row=>{
    const file=await grantFile(new Blob([company.license(row.serial,'ops')]))
    const grant=verifyLicense(file,publicKey)
    assert.equal(grant.serial,row.serial)
    return {file,grant}
  }
  async function plan(schoolCode,month,contract,plan,priceVersion,amount){
    ops('contract',{schoolCode,contract,fromMonth:month,toMonth:month,plan,priceVersion,amount,
      amountCents:50000,inputPrice:5,outputPrice:15,guide:7,invoice:2,receipt:3,contractPrice:4})
    return read(approve(ops('plan',{schoolCode,month})))
  }
  async function credit(order,paymentRef){
    const {schoolCode,month,orderNo,amountCents}=order
    const ref={schoolCode,month,orderNo}
    const receipt={...ref,paymentRef,amountCents,note:'隔离演练已核对模拟收款记录'}
    ops('order',{schoolCode,month,order})
    assert.throws(()=>ops('credit',ref))
    assert.throws(()=>ops('receive',receipt))
    assert.throws(()=>finance('receive',{...receipt,amountCents:amountCents+1}))
    finance('receive',receipt)
    const request=ops('credit',ref)
    assert.equal(ops('credit',ref).id,request.id)
    const issued=approve(request)
    return read(issued)
  }
  return {
    close:()=>company.close(),
    runModels:(api,month)=>schoolInference(company,gateway,api,step,month),
    checkModels:(usage,month)=>checkModels(company,usage,month),
    async enroll(schoolCode,name,month,prior){
      step('company customer and historical contract')
      earlier=new Date(prior+'-02T00:00:00Z')
      if(!gateway)ops('school',{schoolCode,name,contact:'',phone:'',owner:'运营员',note:'隔离验收'})
      const old=await plan(schoolCode,prior,'QA-OLD','Annual','QA-001',85)
      const extra=await credit({schoolCode,month:prior,orderNo:'CZ-HISTORY',serial:old.grant.serial,
        amount:15,amountCents:1000},'QA-OLD-REF')
      earlier=undefined
      step('company renewal and current license')
      const active=await plan(schoolCode,month,'HT-2026','标准月度套餐','P1',7)
      return {grant:active.grant,initial:{file:active.file},
        history:{grant:old.grant,credit:extra.grant,signed:old.file,topUp:extra.file}}
    },
    async deliver(schoolCode,api,finishTransfer,screenReceipt){
      step('signed delivery fixture')
      const f=await deliveryFixture(schoolCode)
      const pub=resolve(f.dir,'license.pub')
      try{
        writeFileSync(pub,publicKey.export({type:'spki',format:'pem'}),{flag:'wx'})
        for(const action of ['install','upgrade']){
          step('signed school package '+action)
          const bundle=action==='install'?f.bundle:await f.pack(2)
          const target=await release(['verify',...f.flags,'--bundle',bundle])
          const {id,sha256}=ops('dispatch',{schoolCode,action,target,mode:'files_only'})
          const handoff=company.dispatch(id,'ops'),path=resolve(f.dir,id+'.json')
          writeFileSync(path,handoff,{flag:'wx'})
          const proof=await deliver(['deploy',...f.flags,'--handoff',path,'--sha256',sha256,'--license-public',pub,
            '--root',f.root,'--bundle',bundle,'--files-only',...f.execute,'--proof',path+'.proof'])
          const opts={api,handoff,proof,sha256,school:schoolCode,publicKey}
          if(action==='install'){
            step('incomplete school must not be accepted')
            await assert.rejects(acceptSchool(opts),/审批路线/)
            await finishTransfer()
          }
          step('school delivery preflight '+action)
          assert.equal((await acceptSchool(opts)).imported,action==='upgrade')
          step('school delivery acceptance '+action)
          const accepted=await acceptSchool({...opts,apply:true,confirm:schoolCode,isolated:true})
          assert.equal(accepted.result,'rehearsed')
          assert.ok(licenseStatus(await api('admin/commercial/license'),schoolCode).valid)
          step('school receipt and idempotency '+action)
          const returned=screenReceipt&&action==='upgrade'?
            await screenReceipt({handoff,proof,schoolCode,sha256}):accepted
          const input={schoolCode,id,receipt:returned.receipt.toString('utf8'),sha256:returned.sha256}
          for(let i=0;i<2;i++)assert.equal(company.perform('support','acceptDispatch',input).state,'accepted')
          if(action==='upgrade'){
            const perform=(key,data)=>company.perform('support',key,{schoolCode,...data})
            const {ticket}=perform('serviceDispatch',{id,owner:'售后员',note:'隔离升级后复核套餐',priority:'normal'})
            perform('progress',{id:ticket,state:'working',note:'核实本月套餐及版本'})
            perform('progress',{id:ticket,state:'closed',note:'校方已确认升级后授权未重复入账'})
          }
        }
      }finally{rmSync(f.dir,{recursive:true,force:true})}
    },
    async recharge(schoolCode,approved,expected){
      step('school export and company collection')
      const order=orderReceipt(schoolCode,approved)
      assert.deepEqual(order,expected)
      const {file,grant}=await credit(order,'BANK-REF-01')
      return {top:grant,signed:{file}}
    },
    reconcile(data){
      step('company reconciliation')
      if(!restored){
        // An apparently balanced document with the last credit omitted passes standalone
        // arithmetic. Only the issuer's independent ledger reveals the missing grant.
        const short=JSON.parse(data.bytes)
        short.plans.pop()
        short.version=1
        short.totals.available='78'
        const bytes=Buffer.from(JSON.stringify(short))
        const sha256=createHash('sha256').update(bytes).digest('hex')
        assert.ok(reconcileStatement(bytes,{publicKey,sha256}).matched)
        assert.throws(()=>finance('statement',{...data,bytes,sha256}))
        assert.equal(company.view('ops').statements.length,0)
      }else{
        assert.equal(company.view('ops').statements[0].sha256,data.sha256)
      }
      const report=finance('statement',data)
      assert.equal(report.sha256,data.sha256)
      assert.deepEqual(finance('statement',data),report)
      assert.deepEqual(company.statement(data.schoolCode,data.month,'finance'),data.bytes)
    },
    checkSchool(grants,order,digest){
      step('company school ledger comparison')
      const {licenses,orders,statements,dispatches,tickets,deliveries}=company.view('ops')
      assert.deepEqual(dispatches.map(d=>[d.action,d.state]),[['upgrade','accepted'],['install','accepted']])
      assert.equal(deliveries.length,0)
      assert.equal(tickets.find(t=>t.id===dispatches[0].ticket)?.state,'closed')
      assert.equal(licenses.length,4)
      assert.equal(orders.length,2)
      assert.equal(statements.length,1)
      assert.equal(statements[0].sha256,digest)
      for(const item of grants){
        const original=verifyLicense(company.license(item.serial,'ops'),publicKey)
        for(const field of ['schoolCode','contract','kind','month','amount','amountCents','orderNo','paymentRef'])
          assert.equal(item[field],original[field])
      }
      const paid=orders.find(row=>row.orderNo===order.orderNo)
      assert.equal(paid.state,'issued')
      for(const field of ['amount','amountCents','month','serial','paymentRef'])assert.equal(paid[field],order[field])
    }
  }
}

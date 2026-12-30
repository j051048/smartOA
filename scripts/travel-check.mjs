// Start the dedicated WechatTest fixture only. Both clients use the loopback API and synthetic documents.
import {strict as assert} from 'node:assert'
import {randomUUID as key} from 'node:crypto'
import {existsSync,mkdirSync,realpathSync,symlinkSync} from 'node:fs'
import {resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {runWechatPilot} from './wechat-check.mjs'
import {validate} from './validate-samples.mjs'
import {travelPilot} from './travel-ui.mjs'
import {verifySettlement} from './settlement-archive-check.mjs'

const tag=key().slice(0,8),stages=['head','finance','leader','principal']
const booked=50000,ceiling=100000
const accounts={expenseAccount:'差旅支出',bankAccount:'银行存款',advanceAccount:'其他应收款'}
const path=id=>'travels/'+id
let step='setup'

function verifyWorkbook(file,trip){
  // As in payment-check, inspect the exported numbers independently of the API projection.
  const check=String.raw`
from openpyxl import load_workbook
from io import BytesIO
from decimal import Decimal
import sys,json
t=json.loads(sys.stdin.buffer.readline())
book=load_workbook(BytesIO(sys.stdin.buffer.read()),read_only=True)
assert book.sheetnames==['差旅记账凭证','收付明细']
def rows(sheet):
    for index,row in enumerate(sheet.rows):
        assert not any(cell.data_type=='f' for cell in row)
        if index: yield [cell.value for cell in row]
vouchers,receipts=[list(rows(s)) for s in book.worksheets]
assert len(vouchers)==len(t['entries']) and len(receipts)==len(t['money'])
for e,row in zip(t['entries'],vouchers):
    assert row[0]==e['no'] and row[3]==e['debit'] and row[5]==e['credit']
    assert Decimal(str(row[4]))*100==e['amountCents']==Decimal(str(row[6]))*100
    assert (row[9] or '')==t['claimNo'] and (row[10] or '')==t['archiveNo']
for m,row in zip(t['money'],receipts):
    assert row[0]==t['no'] and row[4]==m['reference'] and Decimal(str(row[3]))*100==m['amountCents']
`
  execFileSync('python',['-B','-c',check],{input:Buffer.concat([Buffer.from(JSON.stringify(trip)+'\n'),file]),
    windowsHide:true,stdio:['pipe','inherit','inherit']})
}

async function until(read,done){
  for(let i=0;i<120;i++){
    const value=await read()
    if(done(value))return value
    await wait(500)
  }
  throw Error('OCR did not finish')
}

async function verify(pilot){
  const {origin,call,sessions,login,people}=pilot
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  for(const user of ['root','teacher','otherhead','other','vendor',...stages])await login(user)
  const credentials={},temporary=[]
  // Only create ephemeral accounts in the pilot. Never change a pre-existing user on reruns.
  async function user(alias,role,prefix,name){
    const profile={unitId:(await call(role,'auth/me')).unitId,roles:[role],name}
    const account={username:prefix+'_'+tag,password:'QA9!'+key()}
    const result=await call('root','admin/users',{...account,...profile,enabled:true})
    temporary.push({id:result.id,profile})
    credentials[alias]=account
    sessions[alias]=(await call(null,'auth/login',account)).token
    people[alias]=result.id
  }
  let finished=false
  try{
    const today=(await call('teacher','workbench')).today
    await user('cashier','finance','trc','差旅联调出纳')
    await user('teacher','teacher','trt','差旅联调教师')
    const board=await call('finance','travels')
    await travelPilot(pilot,today,tag,assets=>journey({...pilot,credentials,today,board,...assets}))
    finished=true
  }finally{
    for(const {id,profile} of temporary){
      const disabled=await fetch(origin+'admin/users/'+id,{method:'PUT',redirect:'error',
        headers:{Authorization:'Bearer '+sessions.root,'Content-Type':'application/json'},
        body:JSON.stringify({...profile,enabled:false})})
      await disabled.arrayBuffer()
      if(finished)assert.equal(disabled.status,200,'release temporary travel role after ledger posting')
      else if(!disabled.ok)console.warn('WechatTest only: pending travel duties blocked temporary account deactivation',id)
    }
  }
}

async function journey({origin,call,compiledClient,credentials,today,board,people,sessions,files,invoice,receipt,ui}){
  const {sampleBudget}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  const clients={}
  for(const role of ['teacher','cashier']){
    const {api}=compiledClient(name=>files[name])
    const phone=api.api??api
    const user=credentials[role]
    await phone.login(user.username,user.password)
    clients[role]=phone
  }
  const api=clients.teacher
  assert.equal(typeof api.getTravels,'function','Compile the WeChat build with travel pages')
  const cases=[]
  const sample=(route,body,result)=>{cases.push([route,body,result]);return result}
  const auth=role=>({Authorization:'Bearer '+sessions[role]})
  const send=(role,route,body)=>fetch(origin+route,{method:body?'POST':'GET',redirect:'error',
    headers:{...auth(role),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)})
  const denied=async(role,route,body,codes=[403,404])=>{
    const response=await send(role,route,body)
    await response.arrayBuffer()
    assert.ok(codes.includes(response.status),role+' '+route+' '+(body?.action??'')+' unexpected HTTP '+response.status)
  }
  const reject=async(role,r,action,fields={},codes=[400,403,409])=>denied(role,path(r.id)+'/actions',
    {version:r.version,action,note:'检查失败保护',...fields},codes)
  const create=async input=>sample('travels',input,await api.createTravel(input))
  const get=async id=>sample('travels/{id}',null,await api.getTravel(id))
  const act=async(role,r,action,fields={},race=false)=>{
    const payload={action,version:r.version,note:'已核对审批手续、实际行程和本次结算凭据。',...fields}
    const route=path(r.id)+'/actions'
    let next
    if(race){
      const results=await Promise.all([send(role,route,payload),send(role,route,payload)])
      assert.deepEqual(results.map(v=>v.status).sort(),[200,409],action+' concurrency')
      await results.find(v=>!v.ok).arrayBuffer()
      next=await results.find(v=>v.ok).json()
    }else next=role==='teacher'?await api.travelAction(r.id,payload):await call(role,route,payload)
    assert.ok(next.version>r.version)
    return sample('travels/{id}/actions',payload,next)
  }
  const task=async(role,id)=>sample('workbench',null,await call(role,'workbench')).travels.find(t=>t.id===id)
  const policy=async input=>sample('travels/policy',input,await call('finance','travels/policy',input))
  step='policy and identity'
  assert.ok(sample('travels',null,board).canConfigure)
  await call(null,'travels',null,401)
  await denied('vendor','travels')
  const configured={version:board.policy.version,lodgingCents:35000,mealCents:10000,localCents:8000,maxDays:20,advancePercent:80,note:'差旅隔离验收 '+tag}
  await denied('teacher','travels/policy',configured)
  await denied('finance','travels/policy',{...configured,advancePercent:101},[400])
  let rule=await policy(configured)
  assert.equal(rule.version,configured.version+1)
  await denied('finance','travels/policy',configured,[409])
  const mobile=sample('travels',null,await api.getTravels())
  assert.ok(mobile.canApply&&!mobile.canConfigure)
  const options=await api.getBudgetOptions()
  if(!options.version)await call('finance','budgets',{year:options.year,baseVersion:0,limitCents:50000000,reason:'差旅隔离联调',warningPercent:80,
    units:[{unitId:options.unitId,limitCents:50000000,projects:[{code:'TEST-01',name:'差旅经费',limitCents:50000000}]}]})
  const budget=await sampleBudget(api,ceiling+booked*4)
  assert.ok(budget.projectCode)
  const balance=async()=>(await api.getBudgetOptions()).projects.find(p=>p.code===budget.projectCode).balance
  const base=await balance()
  let spent=0
  const check=async held=>{
    const actual=await balance()
    assert.equal(actual.heldCents,base.heldCents+held,'travel reservation')
    assert.equal(actual.spentCents,base.spentCents+spent,'gross expense once')
    assert.equal(actual.availableCents,base.availableCents-spent-held,'project availability')
  }
  const apply=advanceCents=>({requestId:key(),origin:'厦门',destination:'泉州',start:today,end:today,reason:'参加校际教研交流 '+tag,
    amountCents:ceiling,advanceCents,policyVersion:rule.version,...budget})
  const issue=async(role,amountCents,kind)=>{
    const reference='TR-'+key()
    const name=await receipt(amountCents,reference,kind),uploadId=(await clients[role].uploadAttachment(name)).id
    return {amountCents,reference,date:today,uploadId}
  }
  const decision=async(c,decision='approved')=>call(stages[c.stage-1],'claims/'+c.id+'/decisions',{
    stage:c.stage,decision,opinion:decision==='approved'?'逐段核实行程和差旅金额。':'请补充往返车次与实际出发时段。'})
  const legs=[{date:today,from:'厦门',to:'泉州',mode:'动车',amountCents:25000},{date:today,from:'泉州',to:'厦门',mode:'动车',amountCents:25000}]
  const expense={legs,lodgingCents:0,mealCents:0,localCents:0}
  const payment=async(id,state)=>{
    const result=sample('payments',null,await call('finance','payments'))
    const item=result.claims.find(q=>q.id===id)
    assert.equal(item?.status,state)
    if(state==='posted')assert.deepEqual([item.budgetCents,item.amountCents,item.paidCents,item.voucherCents],Array(4).fill(booked))
    await denied('finance','payments/batches',{requestId:key(),cashierId:people.cashier,revisionIds:[id],note:'禁止差旅单再次全额出款'},[400,409])
  }
  const later=new Date(Date.parse(today+'T12:00:00Z')+86400000).toISOString().slice(0,10)
  step='pre-application validation'
  for(const fields of [{destination:'厦门'},{advanceCents:80001},{amountCents:base.availableCents+1}]){
    await denied('teacher','travels',{...apply(0),...fields},[400,409])
  }
  let test=await create(apply(0))
  await check(ceiling)
  await reject('otherhead',test,'approve')
  await denied('other',path(test.id))
  assert.equal((await act('head',test,'reject')).state,'rejected')
  await check(0)
  test=await create(apply(0))
  assert.equal((await act('teacher',test,'cancel')).state,'cancelled')
  await check(0)
  console.log('PASS scoped school policy, stale version, budget, loan cap, rejection and cancellation')

  const book=async trip=>{
    const result=await call('finance',path(trip.id))
    assert.equal(result.state,'closed')
    assert.equal(result.canExport,true)
    assert.ok(result.history.length>=6)
    const accountBalance=name=>result.entries.reduce((n,row)=>n+row.amountCents*((row.debit===name)-(row.credit===name)),0)
    assert.equal(accountBalance(accounts.advanceAccount),0,'all personal advances cleared')
    assert.equal(accountBalance(accounts.expenseAccount),result.claimCents,'only gross cost expensed')
    assert.equal(accountBalance(accounts.bankAccount),0-result.claimCents,'net cash equals gross cost')
    assert.ok(result.entries.every(e=>e.no&&e.date===today&&e.amountCents>0))
    const paid=result.money.filter(row=>row.confirmed).reduce((sum,row)=>sum+(row.kind==='refund'?-1:1)*row.amountCents,0)
    assert.equal(paid,result.claimCents)
    if(result.claimCents)await payment(result.claimId,'posted')
    const exportPath=path(trip.id)+'/entries.xlsx'
    await denied('teacher',exportPath)
    const exported=await send('finance',exportPath)
    assert.equal(exported.status,200)
    assert.match(exported.headers.get('Content-Type'),/spreadsheetml\.sheet/)
    const file=Buffer.from(await exported.arrayBuffer())
    assert.equal(file.subarray(0,2).toString(),'PK')
    verifyWorkbook(file,result)
    return result
  }
  async function report(r,probe){
    const input=await invoice(booked)
    const uploadId=(await api.uploadAttachment(input.name)).id
    const {ruleVersion}=await api.precheck('travel',booked)
    const request={...expense,ruleVersion,materialCodes:['voucher'],attachmentIds:[uploadId]}
    if(probe){
      for(const invalid of [
        {lodgingCents:1},{mealCents:10001},{localCents:8001},{legs:[legs[0]]},
        {legs:[{...legs[0],date:later},legs[1]]},{legs:[legs[0],{...legs[1],from:'福州'}]},
        {legs:[{...legs[0],to:'福州'},{...legs[1],from:'福州'}]},
        {legs:[legs[0],{...legs[1],amountCents:75001}]},{amountCents:100}])
        await reject('teacher',r,'claim',{...request,...invalid},[400,409])
      await reject('other',r,'claim',request)
    }
    r=await act('teacher',r,'claim',request)
    assert.equal(r.state,'reviewing')
    assert.equal(r.claimCents,booked)
    await check(ceiling)
    await reject('teacher',r,'claim',request)
    let c=await call('teacher','claims/'+r.claimId)
    assert.equal(c.category,'travel')
    assert.equal(c.amountCents,booked)
    assert.equal(c.budget.state,'held')
    if(probe){
      const returned=await decision(await decision(c),'rejected')
      assert.equal(returned.budget.state,'released')
      r=await get(r.id)
      assert.equal(r.state,'returned')
      await check(ceiling)
      await denied('teacher','claims',{...budget,ruleVersion,requestId:key(),previousId:c.id,resubmissionNote:'测试来源锁定',
        category:'travel',title:'拦截脱离差旅单的补交',description:'不可绕过借款抵扣',amountCents:booked,
        materialCodes:request.materialCodes,attachmentIds:request.attachmentIds},[400,403,409])
      const changes=legs.map(l=>({...l,mode:'高铁二等座'}))
      r=await act('teacher',r,'claim',{...request,legs:changes,note:'已逐段核实往返车次与座席。'})
      assert.notEqual(r.claimId,c.id)
      assert.equal(r.claimNo,c.claimNo)
      assert.equal(r.expense.legs[0].mode,'高铁二等座')
      c=await call('teacher','claims/'+r.claimId)
      assert.equal(c.revision,2)
      await check(ceiling)
      console.log('PASS itinerary, per-diem and ceiling guards, correction after finance return, linked revision and reservation')
    }
    c=await decision(c)
    const review=await until(()=>call('finance','claims/'+c.id+'/review'),v=>v.documents.length>0&&v.documents.every(d=>d.state==='ready'||d.state==='failed'))
    const doc=review.documents.find(d=>d.id===uploadId)
    assert.equal(doc?.state,'ready')
    assert.equal(doc.kind,'invoice')
    assert.equal(doc.totalCents,booked)
    assert.equal(review.invoiceTotalCents,booked)
    for(let i=2;i<=4;i++){
      assert.equal(c.stage,i)
      c=await decision(c)
    }
    assert.equal(c.state,'archived')
    assert.equal(c.budget.state,'spent')
    r=await get(r.id)
    assert.equal(r.archiveNo,c.archiveNo)
    assert.equal(r.heldCents,0)
    spent+=booked
    await check(0)
    await payment(c.id,'blocked')
    return r
  }
  let firstRef
  for(const [name,loan] of [['supplement',30000],['refund',70000],['equal',50000],['zero',0],['abandoned',20000]]){
    step=name+' approval'
    const probe=name==='supplement',cancelled=name==='abandoned'
    const form=apply(loan)
    let r
    if(ui&&probe){
      const {body,row}=await ui.apply(form)
      form.requestId=body.requestId
      r=sample('travels',body,row)
    }else r=await create(form)
    assert.equal(r.state,'pending')
    if(probe){
      assert.equal((await create(form)).id,r.id)
      await denied('teacher','travels',{...form,amountCents:ceiling+1},[409])
      await denied('teacher','travels',{...form,requestId:key()},[409])
      assert.ok((await task('head',r.id)).todo)
      rule=await policy({...rule,localCents:9000,note:'新标准不改动已申请的差旅 '+tag})
      assert.equal((await get(r.id)).policy.version,form.policyVersion)
    }
    await check(ceiling)
    if(probe&&ui){
      const {body,row}=await ui.approve(r)
      r=sample('travels/{id}/actions',body,row)
    }else r=await act('head',r,'approve')
    assert.equal(r.state,'finance')
    assert.ok((await task('finance',r.id)).todo)
    await reject('finance',r,'approve',{cashierId:people.finance})
    r=await act('finance',r,'approve',{cashierId:people.cashier})
    if(loan){
      assert.equal(r.state,'leader')
      await reject('head',r,'approve')
      r=await act('principal',r,'approve')
      assert.equal(r.state,'advance')
      step=name+' advance'
      const payout=await issue('cashier',loan,'出差借款')
      await reject('finance',r,'payAdvance',payout)
      await reject('cashier',r,'payAdvance',{...payout,amountCents:loan-1})
      if(firstRef)await reject('cashier',r,'payAdvance',{...payout,reference:firstRef},[409])
      firstRef??=payout.reference
      r=await act('cashier',r,'payAdvance',payout,probe)
      assert.equal(r.paidCents,loan)
      await reject('cashier',r,'payAdvance',payout)
      await denied('other','attachments/'+payout.uploadId)
      await denied('head','attachments/'+payout.uploadId)
      const scope=await call('head',path(r.id))
      assert.equal(scope.money[0].file,null)
      assert.equal(scope.money[0].reference,'')
      const proof=await send('teacher','attachments/'+payout.uploadId)
      assert.equal(proof.status,200)
      assert.deepEqual(Buffer.from(await proof.arrayBuffer()),files[r.money[0].file.name])
    }
    assert.equal(r.state,'active')
    await check(ceiling)
    step=name+' travel reimbursement'
    if(cancelled)r=await act('teacher',r,'cancelTrip')
    else{
      if(probe&&ui)await ui.claim(r)
      r=await report(r,probe)
    }
    step=name+' clearing'
    const archiveRoute='claims/'+r.claimId+'/archive-evidence'
    const seal=cancelled?null:await call('finance',archiveRoute)
    const cost=cancelled?0:booked
    assert.deepEqual([r.claimCents,r.offsetCents,r.supplementCents,r.refundCents],
      [cost,Math.min(loan,cost),Math.max(cost-loan,0),Math.max(loan-cost,0)])
    if(cost>loan){
      assert.equal(r.state,'supplement')
      const supplement=await issue('cashier',cost-loan,'差旅报销补付')
      await reject('cashier',r,'payBalance',{...supplement,amountCents:supplement.amountCents+1})
      r=await act('cashier',r,'payBalance',supplement)
    }else if(cost<loan){
      assert.equal(r.state,'refund')
      const refund=await issue('teacher',loan-cost,'归还借款')
      await reject('teacher',r,'returnMoney',{...refund,amountCents:refund.amountCents-1})
      r=await act('teacher',r,'returnMoney',refund)
      assert.equal(r.state,'verifyRefund')
      assert.equal(r.returnedCents,0)
      await reject('teacher',r,'confirmRefund')
      if(!cancelled){
        r=await act('cashier',r,'denyRefund',{note:'请补充完整的回单。'})
        assert.equal(r.state,'refund')
        r=await act('teacher',r,'returnMoney',await issue('teacher',loan-cost,'重新提交归还凭证'))
      }
      r=await act('cashier',r,'confirmRefund')
      assert.equal(r.returnedCents,loan-cost)
    }
    assert.equal(r.state,'posting')
    step=name+' posting'
    const posting={...accounts,date:today}
    await reject('cashier',r,'post',posting)
    await reject('finance',r,'post',{...posting,expenseAccount:accounts.advanceAccount})
    r=await act('finance',r,'post',posting,probe)
    await reject('finance',r,'post',posting)
    assert.equal(r.state,'closed')
    const final=await book(r)
    if(seal){
      const posted=sample('claims/{id}/archive-evidence',null,await call('finance',archiveRoute))
      assert.equal(posted.sha256,seal.sha256)
      assert.deepEqual(posted.reviews,seal.reviews)
      assert.deepEqual(posted.payments,[])
      assert.equal(posted.purchase,null)
      assert.equal(posted.travel.state,'closed')
      assert.equal(posted.travel.no,r.no)
      assert.equal(posted.travel.netPaidCents,cost)
      assert.equal(posted.travel.offsetCents,r.offsetCents)
      assert.equal(posted.travel.entries.length,final.entries.length)
      assert.equal(posted.travel.money.length,final.money.length)
      assert.ok(posted.travel.money.every(m=>m.state==='confirmed'&&m.file?.sha256&&m.reference))
      await denied('teacher',archiveRoute+'/package')
      await verifySettlement({origin,sessions},r.claimId,seal.sha256)
    }
    await check(0)
    assert.ok(!(await task('finance',r.id))?.todo)
    if(probe&&ui)await ui.finish(final)
    console.log('PASS',name,final.no,final.archiveNo||'cancelled','advance',loan,'cost',cost,'offset',r.offsetCents,
      'supplement',r.supplementCents,'refund',r.returnedCents,'entries',final.entries.length)
  }
  assert.equal(spent,4*booked)
  if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
    validate(cases)
    console.log('PASS',cases.length,'OpenAPI travel, policy, workbench and settlement samples')
  }
}

// Expose only the installed OCR modules and models. All DB state, temporary files and test accounts stay in the pilot.
{
  const pilot=resolve('.local/verification/wechat/pilot')
  mkdirSync(resolve(pilot,'.local/ocr-runtime'),{recursive:true})
  for(const path of ['services','.local/ocr-venv','.local/ocr-runtime/official_models']){
    const source=realpathSync(resolve(path)),dest=resolve(pilot,path)
    if(!existsSync(dest))symlinkSync(source,dest,'junction')
    assert.equal(realpathSync(dest),source)
  }
}
runWechatPilot({verify}).catch(error=>{
  console.error('Travel step',step,error.message,error.stack?.split('\n').filter(s=>s.includes('travel-')).slice(0,4))
  process.exitCode=1
})

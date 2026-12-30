import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import * as audit from '../src/finance-audit.ts'
import * as contracts from '../src/contracts.ts'
import * as office from '../src/office.ts'
import * as domain from '../src/domain.ts'
import * as flow from '../../shared/claim-flow.ts'
import { original, editFields, correction } from '../src/material-previews.ts'

const codes = ['imbalance','exemption','payment','acceptance','warranty','jurisdiction']
const contract = { id:8, taskId:12, attempt:1, state:'ready', review:null, analysis:{ findings:codes.map(code=>({code,title:code})) } }
const report = { scope:'full',canReview:true,complete:false,documents:[contract] }
const claim = { id:5,amountCents:120000, stage:2, revision:1, state:'in_review', canDecide:true,
  attachments:[{id:7,code:'receipt'}],records:[],submitterId:1 }
const row = { name:'桌子', amountCents:120000, unitPriceCents:60000, unitPrice:'600', quantity:'2',
  page:1, line:3, evidence:'桌子 × 2', box:[.1,.2,.6,.4], confidence:.95 }
const doc = { id:7, state:'ready', kind:'receipt', pages:1, totalCents:120000, lines:[row], evidence:[] }
const policy = { thresholdBasis:'line_amount',thresholdCents:100000 }
const review = { ...policy, claimAmountCents:120000, status:'warning', requiresManualReview:true,
  history:[],issues:[],documents:[doc],editVersion:1,canEdit:true,sourceToken:'snapshot' }
const receipt = { key:'receipt-7',token:'t1',level:'explain',attachmentId:7 }
const check = { ...policy, canReview:true,formal:true,waiting:false,late:false,outstanding:1,items:[receipt],history:[] }

test('合同二审手动逐项选择，纠正或排除须有依据。不允许未分派、已处置或重复类别',()=>{
  const draft=audit.newContractDraft()
  draft.summary='  核对原文  '
  const body=()=>audit.contractBody(report,contract,draft)
  assert.throws(body,/逐项/)
  for(const code of codes)draft.decisions[code].decision='confirmed'
  draft.decisions.payment.decision='corrected'
  draft.decisions.exemption.decision='dismissed'
  assert.throws(body,/处置依据/)
  draft.decisions.payment.note='  付款日以第七条为准  '
  draft.decisions.exemption.note='原件不含单方免责条款'
  assert.equal(body().decisions.length,6)
  assert.equal(body().decisions[2].note,'付款日以第七条为准')
  assert.equal(body().manual,false)
  for(const changes of [{scope:'preview'},{canReview:false},{documents:[]}])
    assert.throws(()=>audit.contractBody({...report,...changes},contract,draft))
  for(const changes of [{review:{}},{state:'not_run'},{taskId:0},{analysis:{findings:codes.map(()=>({code:'payment'}))}}]){
    const other={...contract,...changes}
    assert.throws(()=>audit.contractBody({...report,documents:[other]},other,draft))
  }
})

test('识别中或失败允许按原件核对，任务变化后不能沿用人工兜底',()=>{
  const draft={...audit.newContractDraft(),summary:'已按原件逐项复核'}
  for(const state of ['running','failed']){
    const file={...contract,state,analysis:null}
    const submit=manual=>audit.contractBody({...report,documents:[file]},file,{...draft,manual})
    assert.throws(()=>submit(false),/勾选/)
    assert.deepEqual(submit(true),{manual:true,attempt:1,taskId:12,summary:draft.summary,decisions:[]})
  }
  assert.throws(()=>audit.contractBody(report,contract,{...draft,manual:true}),/更新/)
})

test('票据按提交时口径标红，等于阈值也预警，缺失值或识别失败不显示通过',()=>{
  assert.equal(audit.thresholdState(row,policy),'alert')
  assert.equal(audit.thresholdState({...row,amountCents:100000},policy),'alert')
  assert.equal(audit.thresholdState(row,{...policy,thresholdBasis:'unit_price'}),'below')
  assert.equal(audit.billState(doc,review).tone,'red')
  assert.equal(audit.billState({...doc,lines:[],state:'failed'},review).tone,'grey')
  assert.equal(audit.billState({...doc,lines:[{...row,amountCents:null}]},review).tone,'grey')
  const page=original({id:doc.id,pages:doc.pages,name:'签收单',voucher:doc,contract:null},policy)
  const mark=contracts.pageMarks(page,1)[0]
  assert.equal(mark.finding.level,'high')
  assert.equal(mark.evidence.text,row.evidence)
  assert.equal(mark.style.top,'20%')
})

test('手机试算及保存携带票据版本和来源，校验当前报账金额、附件和核对记录',()=>{
  for(const data of [review,check])assert.equal(audit.authorizedReport(data,claim),data)
  for(const data of [{...review,claimAmountCents:1},{...review,documents:[]},{...review,documents:[doc,doc]},
    {...check,outstanding:0},{...check,items:[{...receipt,attachmentId:8}]},{...check,history:[{item:{attachmentId:99}}]}])
    assert.throws(()=>audit.authorizedReport(data,claim),/不符/)
  const fields=editFields(doc)
  assert.throws(()=>audit.editBody(review,doc,correction(1,'核对',fields)))
  fields.find(r=>r.field==='amountCents').text='999.99'
  const edit=correction(1,'核对原件',fields)
  assert.deepEqual(audit.editBody(review,doc,edit),{
    sourceToken:'snapshot',baseVersion:1,attachmentId:7,reason:'核对原件',changes:[{field:'amountCents',lineIndex:0,value:'99999'}]})
  assert.throws(()=>audit.editBody({...review,editVersion:2},doc,edit))
  assert.throws(()=>audit.editBody({...review,canEdit:false},doc,edit))
})

test('错分合同和错版申请单不能普通确认，延迟跟进必须最后提交，原意见按证据失效',()=>{
  const block={key:'contract-4',token:'t2',level:'block'}
  const follow={key:'followup',token:'t3',level:'explain'}
  const late={...check,items:[follow,receipt,block],late:true,outstanding:3}
  assert.deepEqual(audit.checkRows(late,'in_review').map(x=>x.item.key),['contract-4','receipt-7','followup'])
  assert.deepEqual(audit.checkChoices(late,block,'in_review'),['dismissed'])
  assert.deepEqual(audit.checkChoices(late,block,'archived'),['dismissed','escalated'])
  assert.deepEqual(audit.checkChoices(late,follow,'archived'),[])
  const done={...late,history:[{item:receipt},{item:block}],outstanding:1}
  assert.deepEqual(audit.checkChoices(done,follow,'archived'),['followed'])
  assert.deepEqual(audit.checkChoices(done,receipt,'archived'),[])
  assert.deepEqual(audit.checkChoices({...late,canReview:false},receipt,'archived'),[])
  const newer={...receipt,token:'new'}
  assert.ok(audit.checkChoices({...done,items:[newer]},newer,'archived').includes('manual'))
})

function detail(api){
  const app={}
  const script=readFileSync(new URL('../src/pages/detail/index.vue',import.meta.url),'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const {outputText}=ts.transpileModule(script+'\nid=5\nexport { claim, approvalBlocked, finance, checkClearance, submitReview, auditError, pause, reviewing, revisionKey, opinion, addPhrase, editing, suspended, agreement, act, sign, toggleSign, adding, signError }',
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}})
  const noop=()=>{}
  const modules={vue,'@/domain':domain,'../../../../shared/claim-flow':flow,'@/routing':{confirmAction:async()=>true},
    '@/finance-audit':audit,'@/contracts':contracts,'@/office':office,'@/api':{
    getClaim:async()=>claim,requireUser:()=>true,currentUser:()=>({id:3,roles:['finance']}),errorText:e=>e.message,...api},
    '@dcloudio/uni-app':{onLoad:noop,onShow:cb=>{app.onShow=cb},onHide:noop,onUnload:noop,onPullDownRefresh:noop}}
  runInNewContext(outputText,{exports:app,require:k=>modules[k],uni:{showToast:noop},setTimeout:noop,clearTimeout:noop})
  app.claim.value=claim
  return app
}

test('手机发起加签不代替本人审批，保留已写意见，重复点击只提交一次', async () => {
  const first={...claim,stage:1,flow:{version:0,steps:[{stage:1,state:'pending'},{stage:2,state:'waiting'}]}}
  const updated={...first,flow:{version:1,steps:[...first.flow.steps,{stage:1,state:'pending',kind:'added'}]}}
  const body={stage:1,version:0,userId:8,reason:'核对数量'}
  const calls=[]
  const app=detail({
    currentUser:()=>({id:3,roles:['department_head']}),
    addSigner:async (...args)=>{calls.push(args);return updated},
    decide:async (...args)=>{calls.push(args);return {...updated,canDecide:false}},
  })
  app.claim.value=first
  app.opinion.value='意见已核对'
  app.toggleSign(true)
  await app.act('approved')
  await app.sign({...body,version:1},{id:8})
  assert.equal(calls.length,0)
  const send=()=>app.sign(body,{id:8,name:'测试',unitName:'本部'})
  await Promise.all([send(),send()])
  assert.equal(app.adding.value,false)
  assert.equal(app.opinion.value,'意见已核对')
  assert.match(app.agreement.value.message,/另有 1 人待签/)
  assert.deepEqual(calls,[[5,body]])
  await app.act('approved')
  assert.deepEqual(calls[1],[5,1,'approved','意见已核对',1])
  assert.equal(app.claim.value.canDecide,false)
})

test('手机加签冲突不自动重试，切入后台时清理加签选择', async () => {
  let count=0
  const app=detail({addSigner:async()=>{count++;throw new Error('单据已变化')}})
  app.claim.value={...claim,flow:{version:0,steps:[{stage:2,state:'pending'}]}}
  app.toggleSign(true)
  await app.sign({stage:2,version:0,userId:8,reason:'复核'},{id:8})
  assert.equal(count,1)
  assert.match(app.signError.value,/刷新/)
  app.pause()
  assert.equal(app.adding.value,false)
})

test('正式二审先核对，双击仅提交一次。刷新进度后解锁，不重复提交',async()=>{
  let writes=0
  let data=check
  const app=detail({request:async(path,body)=>{
    if(!body)return path.endsWith('/clearance')?data:review
    writes++
    data={...check,outstanding:0,history:[{item:receipt}]}
    return {ok:true}
  }})
  assert.equal(app.approvalBlocked.value,true)
  await app.checkClearance()
  assert.equal(app.approvalBlocked.value,true)
  await Promise.all([app.submitReview('clearance',{}),app.submitReview('clearance',{})])
  assert.equal(writes,1)
  assert.equal(app.approvalBlocked.value,false)
  assert.equal(app.revisionKey.value,1)
})

test('处理失败不回放。离开页面后迟到的核对结果和无权限角色都不能解锁审批',async()=>{
  const pending=Promise.withResolvers()
  let calls=0
  const app=detail({request:async(path,body)=>{
    calls++
    if(body)throw new Error('识别报告已变化')
    return pending.promise
  }})
  const action=app.submitReview('clearance',{})
  await Promise.resolve()
  app.pause()
  pending.resolve({...check,outstanding:0,items:[]})
  await action
  assert.equal(app.approvalBlocked.value,true)
  assert.equal(app.finance.value,undefined)
  assert.ok(calls<=2)
  const teacher=detail({currentUser:()=>({id:1,roles:['teacher']}),request:()=>assert.fail()})
  await teacher.checkClearance()
  assert.equal(teacher.reviewing.value,false)
})

test('常用意见追加去重。原件返回后保留同一用户的意见，切换用户清除编辑状态',async()=>{
  let user={id:3,roles:['finance']}
  const app=detail({currentUser:()=>user,request:async p=>p.endsWith('/clearance')?check:review})
  app.opinion.value='已核对数量'
  app.addPhrase('请补传签收单')
  app.addPhrase('请补传签收单')
  app.addPhrase('长'.repeat(500))
  assert.equal(app.opinion.value,'已核对数量\n请补传签收单')
  app.editing.value=true
  app.pause()
  assert.equal(app.suspended.value,true)
  app.onShow()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(app.suspended.value,false)
  assert.equal(app.editing.value,true)
  assert.equal(app.opinion.value,'已核对数量\n请补传签收单')
  app.pause()
  user={id:4,roles:['teacher']}
  app.onShow()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(app.opinion.value,'')
  assert.equal(app.editing.value,false)
})

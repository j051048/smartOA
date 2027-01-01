// Run only inside material-preview-check.mjs --formal --web-review, which provisions the isolated FormalTest API.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { template } from './formal-clearance-check.mjs'

export async function verifyWeb({raw,page,photo,post,autoSave,api,ready,sampleBudget}) {
  const policy='admin/material-policies'
  const publish=async rules=>raw('root',policy,{name:'隔离验收五类报账材料',basis:'合成数据',formal:true,confirmFormal:true,
    baseVersion:(await raw('root',policy))[0].version,rules})
  const rules=template()
  rules[0].requirements=rules[0].requirements.filter(r=>r.code!=='voucher')
  const version=(await publish(rules)).version
  const number=Date.now().toString()
  const tag='日常办公 '+number.slice(-6)
  const finance=async(id,path,body)=>raw('finance','claims/'+id+'/'+path,body)
  const make=async(i,amount=11300)=>{
    const key=number+i
    const docs=JSON.parse(execFileSync('python',['-B','-c',[
      'import json,base64,sys',
      'from services.risk.tests.digital_invoice_fixture import native_pdf',
      'from services.risk.tests.test_finance_fields import INVOICE,RECEIPT',
      'n=sys.argv[1]',
      'invoice=INVOICE.replace("26123456789012345678","269004"+n)',
      'receipt=RECEIPT.replace("QS-20261210-01","QS-"+n).replace("品名","签收日期：2026年12月11日\\n收货单位：实验学校\\n供货单位：文具有限公司\\n品名")',
      'print(json.dumps([base64.b64encode(native_pdf([(40,780-i*50,line) for i,line in enumerate(s.splitlines())])).decode() for s in (invoice,receipt)]))',
    ].join('\n'),key],{windowsHide:true,env:{...process.env,PYTHONUTF8:'1'}}))
    const attachmentIds=[]
    for(const [index,data] of docs.entries()){
      const form=new FormData()
      form.append('file',new Blob([Buffer.from(data,'base64')],{type:'application/pdf'}),index?'签收单.pdf':'办公用品发票.pdf')
      attachmentIds.push((await raw('teacher','attachments',form)).id)
    }
    const body={attachmentIds,amountCents:amount,materialCodes:['invoice','receipt']}
    await ready(body)
    const c=await raw('teacher','claims',{...body,title:tag+' · '+['教研组打印纸','美术室耗材','校办资料印制','学科活动用品','教研资料印制'][i],
      description:'教学材料采购',category:'procurement',requestId:randomUUID(),ruleVersion:version,...await sampleBudget(api,amount)})
    await raw('head','claims/'+c.id+'/decisions',{stage:1,decision:'approved'})
    let checks
    for(let attempt=0;attempt<90;attempt++){
      checks=await finance(c.id,'clearance')
      if(!checks.waiting) break
      await delay(500)
    }
    assert.equal(checks.waiting,false)
    return {...c,checks}
  }
  const first=await make(0),second=await make(1)
  const decide=c=>'claims/'+c.id+'/decisions'
  const full=await finance(first.id,'brief')
  assert.ok(full.receiptPages.length)
  assert.deepEqual(await finance(first.id,'brief?compact=true'),{...full,receiptPages:[]})
  const queue=(role,page=1,extra='')=>raw(role,'claims?scope=pending&page='+page+'&size=1&keyword='+encodeURIComponent(tag)+extra)
  const front=await queue('finance'),back=await queue('finance',2)
  assert.equal(front.total,2)
  assert.equal(front.totalCents,'22600')
  assert.equal(front.items[0].id,second.id)
  assert.equal(back.items[0].id,first.id)
  assert.deepEqual(Object.keys(back.briefs),[String(first.id)])
  assert.deepEqual(back.briefs[first.id],{...full,receiptPages:[]})
  assert.equal(back.board.counts.receipt,2)
  assert.equal((await queue('head')).total,0)
  await raw('teacher','claims?scope=pending&page=1',undefined,403)
  await raw('finance','claims?scope=pending&page=1&size=51',undefined,400)
  await raw('other','claims/'+first.id+'/brief?compact=true',undefined,403)
  const batch={stage:2,decision:'approved',opinion:'核实有效',batch:true}
  await raw('finance',decide(first),batch,400)
  const snapshot=await raw('finance','claims/'+first.id)
  await raw('finance',decide(first),{...batch,version:snapshot.flow.version+1},409)
  await raw('finance',decide(first),{...batch,version:snapshot.flow.version},409)
  for(const c of [first,second]){
    for(const item of c.checks.items.filter(r=>r.level!=='info')){
      await finance(c.id,'clearance',{key:item.key,token:item.token,decision:'manual',note:'已对照材料核对品名、数量和金额。'})
    }
    const b=await finance(c.id,'brief?compact=true')
    console.log('Reviewed',c.claimNo,'pending checks',b.pendingChecks,'verification',b.needsVerification)
    if(b.needsVerification) {
      const review=await finance(c.id,'review')
      console.log('Test document issues',review.issues.map(i=>i.code))
    }
  }
  console.log('PASS compact scope, unfinished receipts and stale batch refusal')
  const third=await make(2,11301)
  const changed=await queue('finance',3)
  assert.equal(changed.total,3)
  assert.deepEqual(changed.briefs[first.id],await finance(first.id,'brief?compact=true'))
  assert.equal(changed.board.focus.id,third.id)
  const redPage=await queue('finance',1,'&tag=risk')
  assert.equal(redPage.total,1)
  assert.equal(redPage.items[0].id,third.id)
  console.log('PASS server paged approval, counts, permissions, evidence refresh and priority across pages')
  const pending=async role=>{
    const p=await page(false,role)
    const requests=[]
    p.on('request',req=>requests.push(new URL(req.url())))
    await p.click('#nav-pending')
    await p.waitForSelector('#review-board')
    const result=p.waitForResponse(r=>{
      const url=new URL(r.url())
      return url.pathname.endsWith('/claims') && url.searchParams.get('scope')==='pending' &&
        url.searchParams.get('keyword')===tag && r.status()===200
    })
    await Promise.all([result,p.fill('#claim-search',tag)])
    await p.waitForSelector('tr[data-claim-id]')
    assert.equal(requests.filter(url=>url.pathname.endsWith('/claims') && url.searchParams.get('keyword')===tag).length,1)
    assert.equal(requests.filter(url=>url.pathname.endsWith('/brief')).length,0,'no per-claim summary requests')
    return p
  }
  // Open through the workbench, keep the original list and its filters in place.
  const inbox=async role=>{
    const p=await page(false,role)
    await p.click('#desk-count-todo')
    await p.fill('#desk-filter',tag)
    return p
  }
  const quick=c=>'[data-quick-claim="'+c.id+'"]'
  const red=await inbox('finance')
  await red.click(quick(third))
  await red.waitForSelector('#approval-brief [data-section]')
  assert.ok(await red.isDisabled('#approve'))
  await red.click('#quick-opinion')
  await red.waitForSelector('#opinion:focus')
  await red.click('.el-drawer:visible .el-drawer__close-btn')
  await red.waitForSelector('#opinion',{state:'hidden'})
  assert.equal(await red.inputValue('#desk-filter'),tag)
  await red.close()
  console.log('PASS quick finance review preserves the red gate, opinion focus and inbox filter')
  const board=await pending('finance')
  const pick=c=>'#batch-pick-'+c.id
  const green=c=>'[data-claim-id="'+c.id+'"] .flag.green'
  const go=async(p,action,amount)=>{
    await p.click('#batch-'+action)
    await p.waitForSelector('#batch-preview')
    assert.equal(await p.isEnabled('#batch-confirm'),false)
    await p.fill('#batch-note',action==='approve'?'已逐笔核实原件、金额与经费项目。':'请逐笔补充采购用途说明。')
    await p.check('#batch-checked')
    await p.click('#batch-confirm')
    await p.waitForSelector('#batch-success')
    assert.match(await p.innerText('#batch-success'),new RegExp('成功 '+amount+' 笔'))
    await photo(p,'web-'+(p===board?'finance-':'')+action+'-receipts')
    await p.click('#batch-close')
    await p.waitForSelector('#batch-preview',{state:'hidden'})
  }
  await board.waitForSelector(green(first))
  await board.waitForSelector(green(second))
  await board.waitForSelector('[data-claim-id="'+third.id+'"] .flag.red')
  await board.click('#board-risk')
  await board.waitForSelector(pick(first),{state:'hidden'})
  await board.waitForSelector(pick(third))
  await board.click('#board-all')
  await board.check(pick(first))
  await board.check(pick(second))
  await board.check(pick(third))
  await board.click('#batch-approve')
  await board.fill('#batch-note','混合风险清单不可直接同意')
  await board.check('#batch-checked')
  assert.equal(await board.isEnabled('#batch-confirm'),false)
  await board.getByRole('button',{name:'取消',exact:true}).last().click()
  await board.waitForSelector('#batch-preview',{state:'hidden'})
  await board.uncheck(pick(third))
  await photo(board,'web-finance-desk')
  await go(board,'approve',2)
  await board.waitForSelector('[data-claim-id="'+third.id+'"] .claim-open')
  await board.click('[data-claim-id="'+third.id+'"] .claim-open')
  await board.click('#return-item-add')
  await board.selectOption('#return-file','1')
  const target=board.locator('#return-point option').filter({hasText:'价税合计'}).first()
  await target.waitFor({state:'attached'})
  const targetLine=(await target.innerText()).match(/第\s*(\d+)\s*行/)[1]
  await board.selectOption('#return-point',await target.getAttribute('value'))
  await board.fill('#return-item-text','报账金额比原票多 0.01 元，请核对价税合计。')
  await board.click('#return-item-save')
  assert.equal(await board.isEnabled('#approve'),false)
  await photo(board,'web-correction')
  const rejected=await post(board,/\/decisions$/,async()=>{
    await board.click('#reject')
    await board.click('.el-message-box .el-button--primary')
  })
  assert.match(rejected.records.at(-1).opinion,/【补正1·材料1·第\d+页·第\d+行】/)
  await board.waitForSelector('#decision-result')
  await board.close()
  console.log('PASS finance board, red filter, two signatures and positioned return')
  const leader=await pending('leader')
  await leader.waitForSelector(green(first))
  await leader.waitForSelector(green(second))
  await leader.check(pick(first))
  await leader.check(pick(second))
  await photo(leader,'web-leader-desk')
  await leader.click('#batch-approve')
  await leader.fill('#batch-note','两笔均已核实')
  await leader.check('#batch-checked')
  // A separate device signs the older claim after selection. Other votes must still complete.
  const counts=async role=>{
    const {today,reviewDays}=await raw(role,'workbench')
    assert.ok(Array.isArray(reviewDays))
    const day=reviewDays.find(item=>item.date===today)
    return day?.approved||0
  }
  assert.deepEqual((await raw('teacher','workbench')).reviewDays,[])
  const priorLeader=await counts('leader'),priorFinance=await counts('finance')
  const otherDesk=await inbox('leader')
  const stale=await inbox('leader')
  await stale.waitForSelector(quick(first))
  await otherDesk.click(quick(first))
  await otherDesk.waitForSelector('#approve:enabled')
  await photo(otherDesk,'desk-quick-approval')
  await otherDesk.click('#quick-opinion')
  await otherDesk.fill('#opinion','另一终端先签')
  await otherDesk.click('#approve')
  await otherDesk.click('.el-message-box .el-button:not(.el-button--primary)')
  assert.equal(await otherDesk.inputValue('#opinion'),'另一终端先签')
  await otherDesk.waitForSelector('.el-message-box',{state:'hidden'})
  const decision=await post(otherDesk,/\/decisions$/,async()=>{
    await otherDesk.click('#approve')
    await otherDesk.click('.el-message-box .el-button--primary')
  })
  assert.equal(decision.id,first.id)
  assert.equal(decision.records.at(-1).opinion,'另一终端先签')
  await otherDesk.waitForSelector(quick(first),{state:'hidden'})
  assert.equal(await otherDesk.inputValue('#desk-filter'),tag)
  await otherDesk.waitForSelector(quick(second))
  await otherDesk.waitForSelector('#desk-receipt .action-link:enabled')
  assert.ok((await otherDesk.innerText('#desk-receipt')).includes(first.claimNo))
  assert.equal(await counts('leader'),priorLeader+1)
  assert.equal(await counts('finance'),priorFinance)
  assert.ok((await otherDesk.innerText('#desk-receipt .action-link')).includes(second.title))
  await photo(otherDesk,'desk-after-approval')
  await otherDesk.click('#desk-receipt .action-link')
  await otherDesk.waitForSelector('#quick-opinion')
  assert.equal(await otherDesk.inputValue('#opinion'),'')
  assert.equal(await counts('leader'),priorLeader+1)
  await otherDesk.close()
  console.log('PASS actor-scoped daily counts and an explicit next review with fresh opinion')
  await stale.click(quick(first))
  await stale.waitForSelector('#quick-error')
  assert.equal(await stale.locator('#approve,#reject').count(),0)
  await stale.close()
  console.log('PASS cancel and confirm in place, retain the next task and reject stale workbench approvals')
  const expectedResponse=r=>r.status()===409 && r.url().endsWith('/'+decide(first))
  await Promise.all([leader.waitForResponse(expectedResponse),leader.click('#batch-confirm')])
  await leader.waitForSelector('#batch-success')
  assert.match(await leader.innerText('#batch-success'),/成功 1 笔，其他 1 笔/)
  await photo(leader,'web-partial')
  await leader.close()
  const principal=await pending('principal')
  await principal.waitForSelector(green(first))
  await principal.waitForSelector(green(second))
  await principal.check(pick(first))
  await principal.check(pick(second))
  await go(principal,'approve',2)
  await principal.close()
  for (const c of [first,second]){
    const archived=await raw('teacher','claims/'+c.id)
    assert.equal(archived.state,'archived')
    assert.equal(archived.records.length,4)
    assert.equal(archived.budget.state,'spent')
  }
  console.log('PASS leader partial conflict, principal final review, single archive and budget settlement')
  const fourth=await make(3),fifth=await make(4)
  // Hit the cache, then edit a different claim to share the invoice number and undo it.
  // Both the current and the untouched claim must immediately agree with the live single-claim report.
  const warm=await queue('finance',2)
  assert.equal(warm.items[0].id,fourth.id)
  assert.equal(warm.briefs[fourth.id].discrepancies,0)
  const invoice=b=>b.documents.find(d=>d.kind==='invoice')
  const initial=await finance(fifth.id,'review')
  const renumber=(review,value)=>finance(fifth.id,'review/corrections',{baseVersion:review.editVersion,
    sourceToken:review.sourceToken,attachmentId:invoice(review).id,reason:'合成验收核对跨单发票号码',
    changes:[{field:'number',value,lineIndex:null}]})
  const duplicate=await renumber(initial,invoice(await finance(fourth.id,'review')).number)
  const conflicted=await queue('finance',2)
  assert.ok(conflicted.briefs[fourth.id].discrepancies>0)
  assert.deepEqual(conflicted.briefs[fourth.id],await finance(fourth.id,'brief?compact=true'))
  assert.equal(conflicted.board.counts.risk,2)
  await renumber(duplicate,invoice(initial).number)
  assert.deepEqual((await queue('finance',2)).briefs[fourth.id],warm.briefs[fourth.id])
  console.log('PASS correcting another claim rechecks invoice matches and invalidates cached summaries')
  const ret=await pending('finance')
  await ret.check(pick(fourth))
  await ret.check(pick(fifth))
  await go(ret,'return',2)
  await ret.close()
  for(const c of [fourth,fifth]){
    const revision=await raw('teacher','claims/'+c.id)
    assert.equal(revision.state,'rejected')
    assert.equal(revision.budget.state,'released')
    assert.match(revision.records.at(-1).opinion,/用途说明/)
  }
  console.log('PASS batch return, individual records and budget release')
  const teacher=await page()
  const {today}=await raw('teacher','workbench')
  const schedule=await raw('teacher','schedules',{requestId:randomUUID(),title:'核对票据 '+third.claimNo,date:today,
    start:'14:00',end:'14:30',place:'财务处',note:'',inTodo:false})
  await teacher.click('#desk-search')
  await teacher.fill('#desk-query',third.claimNo)
  await teacher.waitForSelector('#desk-results[data-phase=ready]')
  try {
    await teacher.waitForSelector('[data-search-row="task-'+schedule.id+'"]')
    assert.equal(await teacher.locator('[data-search-row]').count(),2)
    await photo(teacher,'web-records')
    await teacher.click('[data-search-kind="claim"]')
    assert.equal(await teacher.locator('[data-search-row]').count(),1)
  } finally { await raw('teacher','schedules/'+schedule.id+'/state',{version:schedule.version,state:'cancelled'}) }
  await teacher.click('[data-search-row="claim-'+third.id+'"]')
  await teacher.click('#draft-resume')
  await teacher.waitForSelector('#draft-corrections')
  await teacher.waitForSelector('#material-previews[data-state="ready"]')
  await teacher.click('#correction-original-1')
  await teacher.waitForSelector('#preview-requirement')
  await teacher.waitForSelector('#preview-detail .annotation[aria-pressed="true"]')
  assert.match(await teacher.innerText('#preview-requirement'),/113\.00/)
  assert.equal((await teacher.innerText('#preview-requirement')).match(/第\s*(\d+)\s*行/)[1],targetLine)
  await photo(teacher,'web-original')
  await teacher.click('#preview-close')
  await teacher.waitForSelector('#preview-requirement',{state:'hidden'})
  await teacher.click('#correction-reply-1')
  await autoSave(teacher,d=>d.resubmissionNote?.includes('原票金额'),async()=>{
    await teacher.fill('#correction-note-1','已核对原票金额')
    await teacher.click('#correction-save-1')
  })
  await photo(teacher,'web-replies')
  await teacher.close()
  const mobile=await page(true)
  await mobile.tap('[aria-label="搜索事项"]')
  await mobile.fill('#task-search input',third.claimNo)
  await mobile.tap('#search-results [data-claim-id="'+third.id+'"]')
  await mobile.tap('#claim-resubmit')
  await mobile.waitForSelector('#correction-1 .reply')
  assert.match(await mobile.innerText('#correction-1'),/已核对原票金额/)
  await mobile.waitForSelector('#preview-open-'+third.attachments[0].id)
  await mobile.tap('#correction-original-1')
  await mobile.locator('.contract-viewer .region.active').first().waitFor()
  assert.match(await mobile.innerText('.contract-viewer .quote'),/113\.00/)
  assert.equal((await mobile.innerText('.contract-viewer .quote')).match(/第\s*(\d+)\s*行/)[1],targetLine)
  await photo(mobile,'web-phone-position')
  await mobile.close()
  console.log('PASS teacher search, linked Web reply and mobile cloud original')
}

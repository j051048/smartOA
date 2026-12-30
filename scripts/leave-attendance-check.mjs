// Run after the offline build with -WechatTest. Uses only the loopback simulator and a new synthetic teacher.
// --ui also exercises the H5 form, Web reviewers and exports against this same isolated API.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { validate } from './validate-samples.mjs'
import { runWechatPilot } from './wechat-check.mjs'
import { samplePdf } from '../apps/miniapp/scripts/sample-pdf.mjs'

const year=2025,month=6,kind='事假'
const leave={kind,start:'2025-06-05T14:00',end:'2025-06-09T12:00'}
const actualEnd='2025-06-07T16:00'
const holiday={date:'2025-06-06',working:false,name:'校庆放假'}
const makeup={date:'2025-06-07',working:true,name:'校庆调班'}
const rule={kind,limitMinutes:null,proofMinutes:480,leaderMinutes:720,principalMinutes:960}
const reason='家庭事务，已与年级组完成课程及值班交接。'
const proof=samplePdf('ATTENDANCE')
let step='start'
async function verify({call,origin,login,passes,sessions,compiledClient}){
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const {api}=compiledClient(()=>proof)
  assert.equal(typeof api.ownAttendance,'function','Rebuild the WeChat bundle before the leave attendance pilot.')
  for(const role of ['root','teacher','admin','head','otherhead','leader','principal','finance','other'])await login(role)
  const {unitId}=await call('teacher','auth/me')
  const worker='leave'+randomUUID().slice(0,8),password=randomUUID(),name='方静宜'
  const staff=await call('root','admin/users',{username:worker,name,password,unitId,roles:['teacher'],enabled:true})
  const samples=[]
  const example=(path,body,row)=>{samples.push([path,body,row]);return row}
  const auth=u=>({Authorization:'Bearer '+sessions[u]})
  const wire=(u,path,body,method='POST')=>fetch(origin+path,{method,headers:{...auth(u),'Content-Type':'application/json'},
    body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(12000)})
  const policy=()=>call('admin','leaves/policy?year='+year)
  const initial=await policy()
  example('leaves/policy',null,initial)
  const oldRule=k=>initial.rules.find(r=>r.kind===k)
  const change=async fields=>{
    const body={year,version:(await policy()).version,...fields}
    return example('leaves/policy',body,await call('admin','leaves/policy',body))
  }
  const quota=(k,limitMinutes)=>change({quota:{userId:staff.id,kind:k,limitMinutes}})
  const monthly='leaves/attendance?year='+year+'&month='+month
  const entry=(data,k)=>data.entries.find(row=>row.userId===staff.id && row.kind===k)
  const balance=async (held,used,remaining,k=kind)=>{
    const totals=await call(worker,monthly+'&mine=true')
    const row=entry(totals,k)
    assert.ok(row,k+' missing from own attendance')
    assert.deepEqual([row.heldMinutes,row.usedMinutes,row.remainingMinutes],[held,used,remaining])
    assert.equal(totals.scope,'self')
    assert.ok(totals.entries.every(r=>r.userId===staff.id))
    return row
  }
  const action=async (user,r,action,extra={})=>{
    const body={version:r.version,action,...extra}
    return example('leaves/{id}/actions',body,await call(user,'leaves/'+r.id+'/actions',body))
  }
  const proofAccess=async (user,id,status)=>{
    const r=await fetch(origin+'attachments/'+id,{headers:auth(user),redirect:'error',signal:AbortSignal.timeout(10000)})
    const data=Buffer.from(await r.arrayBuffer())
    assert.equal(r.status,status,user+' access to proof')
    if(status===200)assert.deepEqual(data,proof)
  }
  let finished=false
  try{
    step='policy isolation'
    passes.set(worker,password)
    await login(worker)
    await api.login(worker,password)
    for(const role of [worker,'head','leader','other','finance']){
      await call(role,'leaves/policy?year='+year,null,403)
      await call(role,'leaves/policy',{year,version:initial.version,rule},403)
    }
    await call('finance',monthly,null,403)
    await change({day:holiday})
    await call('admin','leaves/policy',{year,version:initial.version,day:makeup},409)
    await change({day:makeup})
    await change({rule})
    await quota(kind,960)
    const bridge={kind,start:'2024-12-31T16:00',end:'2025-01-01T10:00'}
    const cross=example('leaves/check',bridge,await call(worker,'leaves/check',bridge))
    assert.deepEqual(cross.estimate.balances.map(r=>[r.year,r.requestedMinutes]),[[2024,120],[2025,120]])
    const input=example('leaves/check',leave,await call(worker,'leaves/check',leave))
    assert.equal(input.estimate.workMinutes,960)
    assert.equal(input.estimate.workDays,3)
    assert.equal(input.estimate.skippedDays,2)
    assert.deepEqual(input.estimate.stages,[1,3,4])
    assert.equal(input.estimate.proofRequired,true)
    const form={...leave,reason,requestId:randomUUID(),policyVersion:input.estimate.policyVersion}
    await call(worker,'leaves',form,400)
    const upload=await api.uploadAttachment('proof.pdf')
    await call('other','leaves',{...form,proofIds:[upload.id]},403)
    await call(worker,'leaves',{...form,proofIds:[upload.id,upload.id]},400)
    await balance(0,0,960)
    console.log('PASS policy authorization, cross-year balances, weekday holiday, working Saturday, proof requirement and ownership')

    step='quota race'
    const raceKind='调休'
    await change({rule:{kind:raceKind,limitMinutes:null,leaderMinutes:null,principalMinutes:null,proofMinutes:null}})
    await quota(raceKind,240)
    await call(worker,'leaves',{...form,proofIds:[upload.id]},409)
    const create=day=>({kind:raceKind,start:day+'T08:00',end:day+'T12:00',reason:'调休额度并发验收',requestId:randomUUID()})
    const requests=['2025-06-02','2025-06-03'].map(create)
    const race=await Promise.all(requests.map(req=>wire(worker,'leaves',req)))
    const replies=await Promise.all(race.map(r=>r.json()))
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
    const won=race.findIndex(r=>r.status===200),winner=replies[won]
    assert.equal((await api.createLeave(requests[won])).id,winner.id)
    await balance(240,0,0,raceKind)
    const returned=await action('head',winner,'return',{note:'请补充课程安排'})
    await balance(0,0,240,raceKind)
    const {start,end}=requests[won]
    const again=await action(worker,returned,'resubmit',{start,end,reason:'已交接课程',kind:raceKind})
    assert.equal(again.revision,2)
    await balance(240,0,0,raceKind)
    await action(worker,again,'withdraw')
    await balance(0,0,240,raceKind)
    console.log('PASS concurrent non-overlapping applications reserve a single allowance, replay, return, resubmit and withdrawal')

    const workflow=async ui=>{
      step='teacher application'
      const check=await api.checkLeave(leave)
      const body={...form,requestId:randomUUID(),proofIds:[upload.id],policyVersion:check.estimate.policyVersion}
      let item=ui?await applyFromPhone(ui):await api.createLeave(body)
      if(!ui)example('leaves',body,item)
      assert.deepEqual([item.stage,item.state,item.workMinutes,item.proofCount],[1,'pending',960,1])
      assert.deepEqual(Array.from(item.route,r=>r.stage),[1,3,4])
      const path='leaves/'+item.id
      const files=item.proofs
      assert.equal(files.length,1)
      await call(worker,'leaves',{...create('2025-06-04'),proofIds:[files[0].id]},409)
      await call(worker,'material-previews',{attachmentIds:[files[0].id],materialCodes:['invoice'],amountCents:0},403)
      await proofAccess(worker,files[0].id,200)
      for(const role of ['otherhead','leader','principal','admin','other']){
        await call(role,path,null,403)
        await proofAccess(role,files[0].id,403)
      }
      await balance(960,0,0)
      step='frozen work schedule'
      if(ui)await changePolicy(ui)
      else {
        await change({day:{...makeup,working:false,name:'调休调整'}})
        await change({rule:{...rule,leaderMinutes:null,principalMinutes:null}})
      }
      const next=await call(worker,'leaves/check',leave)
      assert.equal(next.estimate.workMinutes,480)
      assert.deepEqual(next.estimate.stages,[1])
      const fixed=await call(worker,path)
      assert.deepEqual(fixed.route.map(x=>x.stage),[1,3,4])
      assert.equal(fixed.workMinutes,960)
      const slots=async()=>(await api.listSchedules('2025-06-05','2025-06-09')).filter(s=>s.leaveId===item.id)
      for(const [role,stage] of [['head',1],['leader',3],['principal',4]]){
        step=role+' approval'
        assert.equal((await slots()).length,0)
        const board=example('workbench',null,await call(role,'workbench'))
        const row=board.leaves.find(l=>l.id===item.id)
        assert.ok(row?.todo && row.stage===stage)
        assert.ok(!('reason' in row) && !('proofs' in row))
        const message=(await call(role,'messages')).items.find(m=>m.module==='leave'&&m.objectId===item.id&&m.kind==='todo')
        assert.ok(message?.openable && !JSON.stringify(message).includes(reason))
        await proofAccess(role,files[0].id,200)
        await call(role,path+'/actions',{version:item.version+1,action:'approve'},409)
        item=ui?await webVote(ui,role,item):await action(role,item,'approve',{note:'已核对，同意。'})
        assert.equal(item.state,stage===4?'approved':'pending')
        await proofAccess(role,files[0].id,403)
      }
      await balance(0,960,0)
      assert.ok((await slots()).some(s=>s.date==='2025-06-09'))
      console.log('PASS immutable work schedule and route, three Web approval stages, proof visibility and final-only calendar',item.no)
      step='early return'
      item=ui?await reportFromPhone(ui,item):await api.leaveAction(item.id,{action:'report',version:item.version,actualEnd})
      assert.equal(item.state,'closing')
      await balance(0,960,0)
      assert.ok((await slots()).some(s=>s.date==='2025-06-09'))
      item=ui?await webVote(ui,'head',item,'confirm'):await action('head',item,'confirm')
      assert.equal(item.state,'closed')
      const saved=example('leaves/{id}',null,await call(worker,path))
      assert.equal(saved.actualEnd,actualEnd)
      assert.equal(saved.workMinutes,600)
      assert.deepEqual(saved.events.map(e=>e.action),['create','approve','approve','approve','report','confirm'])
      assert.equal((await balance(0,600,360)).closedMinutes,600)
      const annual=example('leaves/attendance',null,await api.ownAttendance(year,0))
      const yearly=entry(annual,kind)
      assert.deepEqual([yearly.count,yearly.annualHeldMinutes,yearly.annualUsedMinutes,yearly.remainingMinutes],[1,0,600,360])
      const dates=await slots()
      assert.ok(dates.some(s=>s.date==='2025-06-07'&&s.end==='16:00'&&s.state==='done'))
      assert.ok(dates.every(s=>s.date<='2025-06-07'))
      step='attendance scopes'
      for(const [role,scope] of [['admin','school'],['principal','school'],['head','unit'],['leader','unit'],['otherhead','unit']]){
        const stats=example('leaves/attendance',null,await call(role,monthly))
        assert.equal(stats.scope,scope)
        assert.ok(!JSON.stringify(stats).includes(reason))
        if(role==='otherhead')assert.equal(entry(stats,kind),undefined)
        else assert.equal(entry(stats,kind).usedMinutes,600)
      }
      if(ui)await showAttendance(ui,staff)
      console.log('PASS confirmed early return releases 360 minutes, calendar, monthly accounting and school/department/personal isolation')
    }
    if(process.argv.includes('--ui')){
      const {verifyDesk}=await import('./desk-upgrade-ui.mjs')
      const raw=(role,path)=>call(role==='teacher'?worker:role,path)
      await verifyDesk({port:18080,raw,tokens:{...sessions,teacher:sessions[worker]},leavePilot:workflow})
    }else await workflow()
    step='supervisor handover and proxy'
    await verifyHandover({call,wire,passes,login,api,unitId,worker,change,action,proofAccess,balance})
    if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
      step='OpenAPI'
      validate(samples)
      console.log('PASS leave policy, attendance, estimates, details, workbench and actions match OpenAPI')
    }
    finished=true
  }finally{
    // Restore only temporary settings. Never modify or delete any historical leave.
    for(const date of [holiday.date,makeup.date]){
      const day=initial.days.find(d=>d.date===date),current=(await policy()).days.find(d=>d.date===date)
      if(day)await change({day})
      else if(current)await change({removeDate:date})
    }
    for(const k of [kind,'调休']){
      await quota(k,null)
      await change({rule:oldRule(k)})
    }
    const response=await wire('root','admin/users/'+staff.id,{name,unitId,roles:['teacher'],enabled:false},'PUT')
    await response.arrayBuffer()
    // The directory blocks deactivation while a failed run still has a pending leave.
    if(finished)assert.equal(response.status,200)
    else if(response.status!==200)console.warn('Retained isolated teacher after interrupted run, HTTP',response.status)
  }
}

// Change the current signer on one document only. Delegation is scoped to the two new signers,
// so it cannot move the department's other pending work.
async function verifyHandover({call,wire,passes,login,api,unitId,worker,change,action,proofAccess,balance}){
  const center=(path='',body,status)=>call('root','admin/approval-center'+path,body,status)
  const created=[]
  async function supervisor(name){
    const username='temp'+randomUUID().slice(0,8),password=randomUUID()
    const user=await call('root','admin/users',{username,password,name,unitId,roles:['supervising_leader'],enabled:true})
    created.push(user)
    passes.set(username,password)
    await login(username)
    return user
  }
  const kind='调休'
  const shift=(now,minutes)=>new Date(Date.parse(now+':00Z')+minutes*60000).toISOString().slice(0,16)
  let delegated,finished=false
  try{
    const target=await supervisor('林锦华'),proxy=await supervisor('孙雨晴')
    await change({rule:{kind,limitMinutes:null,proofMinutes:60,leaderMinutes:120,principalMinutes:null}})
    const file=await api.uploadAttachment('relay.pdf')
    const createdLeave=await api.createLeave({requestId:randomUUID(),kind,start:'2025-06-10T08:00',end:'2025-06-10T10:00',
      reason:'调休，已完成课程交接',proofIds:[file.id]})
    const id=createdLeave.id,path='leaves/'+id
    const task=board=>board.tasks.find(t=>t.module==='leave'&&t.objectId===id&&t.stage===3)
    const denied=async (role,version)=>{
      await call(role,path,null,403)
      await call(role,path+'/actions',{action:'approve',version},403)
      await proofAccess(role,file.id,403)
    }
    assert.equal(task(await center()).current,false)
    await action('head',createdLeave,'approve',{note:'课程已交接，转分管领导。'})
    const original=await call('leader',path)
    assert.equal(original.stage,3)
    await proofAccess('leader',file.id,200)
    await denied(target.username,original.version)
    const current=task(await center())
    assert.ok(current.current)
    const move={keys:[current.key],toId:target.id,reason:'分管调整，逐单交接'}
    const moved=await center('/handover',move)
    assert.equal(task(moved).effectiveId,target.id)
    assert.ok(moved.history.some(h=>h.detail.includes(original.no)&&h.action==='在途交接'))
    await center('/handover',move,409)
    await denied('leader',original.version)
    const received=await call(target.username,path)
    assert.equal(received.approver,target.name)
    assert.equal(received.version,original.version)
    assert.deepEqual(received.events,original.events)
    await proofAccess(target.username,file.id,200)
    const active=await center('/delegates',{unitId,stage:3,userId:target.id,agentId:proxy.id,
      start:shift(moved.now,-1),end:shift(moved.now,10),reason:'分管领导短时外出'})
    delegated=active.delegates.find(d=>d.agentId===proxy.id&&d.status==='active')
    assert.ok(delegated)
    assert.equal(task(active).effectiveId,proxy.id)
    await denied(target.username,received.version)
    assert.ok((await call(proxy.username,path)).actions.includes('approve'))
    await proofAccess(proxy.username,file.id,200)
    const revoked=await center('/delegates/'+delegated.id+'/revoke',{reason:'已返岗'})
    delegated=null
    assert.equal(task(revoked).effectiveId,target.id)
    await denied(proxy.username,received.version)
    const approved=await action(target.username,received,'approve',{note:'已核对交接情况和调休证明。'})
    assert.equal(approved.state,'approved')
    assert.deepEqual(approved.events.slice(0,-1),original.events)
    assert.equal(approved.events.at(-1).actor,target.name)
    const reported=await action(worker,approved,'report',{actualEnd:approved.end})
    assert.equal((await action('head',reported,'confirm')).state,'closed')
    await balance(0,120,120,kind)
    finished=true
    console.log('PASS handover of pending supervisor, stale key, revoked signer and proxy lose proof and voting rights, immutable prior events',original.no)
  }finally{
    if(delegated)await center('/delegates/'+delegated.id+'/revoke',{reason:'结束测试代理'})
    for(const {id,name,roles} of created){
      const response=await wire('root','admin/users/'+id,{name,unitId,roles,enabled:false},'PUT')
      await response.arrayBuffer()
      if(finished)assert.equal(response.status,200)
    }
  }
}

async function applyFromPhone({page,post,photo}){
  const p=await page(true)
  await p.tap('#desk-leaves')
  await p.tap('#leave-create')
  await p.fill('#leave-start',leave.start)
  await p.fill('#leave-end',leave.end)
  await p.fill('#leave-reason textarea',reason)
  await p.tap('#leave-check')
  await p.waitForSelector('#leave-estimate')
  assert.match(await p.innerText('#leave-estimate'),/16小时/)
  assert.match(await p.innerText('#leave-estimate'),/校领导/)
  assert.match(await p.innerText('#leave-submit'),/证明/)
  await p.locator('#leave-estimate').evaluate(el=>el.scrollIntoView({block:'center'}))
  await photo(p,'leave-mobile-estimate')
  const [picker]=await Promise.all([p.waitForEvent('filechooser'),p.tap('#attachment-pdf')])
  const uploaded=await post(p,/\/attachments$/,()=>picker.setFiles({name:'leave.pdf',mimeType:'application/pdf',buffer:proof}))
  await p.waitForSelector('#remove-'+uploaded.id)
  await p.locator('#leave-submit').evaluate(el=>el.scrollIntoView({block:'center'}))
  await photo(p,'leave-mobile-proof')
  const result=await post(p,/\/leaves$/,async()=>{
    await p.tap('#leave-submit')
    await p.getByText('提交',{exact:true}).last().tap()
  })
  assert.equal(result.proofs[0].id,uploaded.id)
  await p.waitForSelector('#leave-summary')
  await photo(p,'leave-mobile-submitted')
  await p.close()
  return result
}

async function webVote({page,post,photo},role,item,action='approve'){
  const p=await page(false,role)
  await p.click('#nav-leaves')
  await p.fill('#leave-search',item.no)
  await p.click('.case-row[data-leave-id="'+item.id+'"]')
  assert.equal(await p.innerText('#leave-no'),item.no)
  assert.match(await p.innerText('#leave-flow'),/校领导/)
  assert.match(await p.innerText('#leave-work'),/16小时/)
  await p.waitForSelector('.leave-download')
  if(role==='head'&&action==='approve'){
    const [download]=await Promise.all([p.waitForEvent('download'),p.click('.leave-download')])
    const chunks=[]
    for await(const chunk of await download.createReadStream())chunks.push(chunk)
    assert.deepEqual(Buffer.concat(chunks),proof)
  }
  await p.click('#leave-action-'+action)
  await p.fill('#leave-note',action==='approve'?'已核对证明材料和课程安排，同意。':'提前返岗情况已核实，确认销假。')
  await photo(p,'leave-web-'+(action==='approve'?role:'confirm'))
  const saved=await post(p,/\/leaves\/\d+\/actions$/,()=>p.click('#leave-save'))
  assert.equal(saved.version,item.version+1)
  await p.waitForSelector('#leave-save',{state:'hidden'})
  await p.close()
  return saved
}

async function reportFromPhone({page,post,photo},item){
  const p=await page(true)
  await p.tap('#desk-leaves')
  await p.tap('.ticket[data-leave-id="'+item.id+'"]')
  await p.tap('#leave-act-report')
  await p.fill('#leave-actual',actualEnd)
  await p.fill('#leave-note textarea','已提前返岗，下午继续值班。')
  await p.locator('#leave-confirm').evaluate(el=>el.scrollIntoView({block:'center'}))
  await photo(p,'leave-mobile-report')
  const submitted=await post(p,/\/leaves\/\d+\/actions$/,async()=>{
    await p.tap('#leave-confirm')
    await p.getByText('确认',{exact:true}).last().tap()
  })
  await p.waitForSelector('#leave-confirm',{state:'hidden'})
  await p.close()
  return submitted
}

async function adminPeriod(page) {
  const p=await page(false,'admin')
  await p.click('#nav-attendance')
  await p.fill('#attendance-year',String(year))
  await p.selectOption('#attendance-month',String(month))
  await p.click('#attendance-apply')
  await p.waitForSelector('#leave-settings:enabled')
  return p
}

async function changePolicy({page,post,photo}){
  const p=await adminPeriod(page)
  await p.click('#leave-settings')
  await p.selectOption('#rule-kind',kind)
  for(const [id,n] of [['proof',480],['leader',720],['principal',960]])assert.equal(await p.inputValue('#rule-'+id),String(n))
  await p.waitForSelector('[data-leave-day="'+holiday.date+'"]')
  await photo(p,'leave-web-policy')
  await p.fill('#day-date',makeup.date)
  await p.selectOption('#day-type','rest')
  await p.fill('#day-name','调休调整')
  const changed=await post(p,/\/leaves\/policy$/,()=>p.click('#day-save'))
  assert.equal(changed.days.find(d=>d.date===makeup.date).working,false)
  await p.fill('#rule-principal','')
  await p.fill('#rule-leader','')
  const updated=await post(p,/\/leaves\/policy$/,()=>p.click('#rule-save'))
  assert.equal(updated.rules.find(r=>r.kind===kind).leaderMinutes,null)
  await p.close()
}

async function showAttendance({page,photo},staff){
  step='Web attendance and CSV'
  const p=await adminPeriod(page)
  await p.selectOption('#attendance-kind',kind)
  await p.fill('#attendance-search',String(staff.id))
  const row=p.locator('tr[data-att-user="'+staff.id+'"][data-att-kind="'+kind+'"]')
  await row.locator('.att-used').filter({hasText:'10小时'}).waitFor()
  assert.match(await row.locator('.att-remaining').innerText(),/6小时/)
  await photo(p,'leave-web-attendance')
  const [exported]=await Promise.all([p.waitForEvent('download'),p.click('#attendance-export')])
  const chunks=[]
  for await(const chunk of await exported.createReadStream())chunks.push(chunk)
  const csv=Buffer.concat(chunks).toString('utf8')
  assert.ok(csv.includes(',"'+staff.name+'",')&&csv.includes(kind)&&!csv.includes(reason))
  assert.ok(csv.includes(',"事假",1,600,0,600,0,0,960,600,0,360,个人'))
  await p.close()
  step='H5 teacher monthly summary'
  const m=await page(true)
  await m.tap('#desk-leaves')
  await m.tap('#leave-stats-toggle')
  await m.fill('#leave-month','2025-06')
  await m.waitForSelector('#leave-stats-results[data-month="2025-06"]')
  assert.match(await m.innerText('#leave-stats-事假'),/10小时/)
  await photo(m,'leave-mobile-attendance')
  await m.close()
  console.log('PASS H5 application, PDF upload and download, Web approval, early return, filtered CSV and personal report')
}
runWechatPilot({verify}).catch(error=>{
  console.error('Leave step',step,error.message,error.stack?.split('\n').filter(s=>s.includes('leave-attendance-')).slice(0,4))
  process.exitCode=1
})

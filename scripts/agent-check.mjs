// Compile both clients, start scripts/mysql.ps1 -Action start -WechatTest, then run node scripts/agent-check.mjs --ui.
// Reuse the 13316-only pilot, synthetic attachments and loopback WeChat transport. No daily users or records.
import {strict as assert} from 'node:assert'
import {readFileSync,existsSync,mkdirSync,realpathSync,symlinkSync} from 'node:fs'
import {resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {randomUUID as key} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {runWechatPilot} from './wechat-check.mjs'

let step='initialization'
function validate(cases){
  const script=[
    'import sys,json,jsonschema',
    "with open('contracts/campus-api.openapi.json',encoding='utf8') as f: doc=json.load(f)",
    'for path,body,row in json.load(sys.stdin.buffer):',
    "  op=doc['paths']['/api/v1/'+path]['get' if body is None else 'post']",
    "  for spec,data in [(op['responses']['200'],row),(op.get('requestBody'),body)]:",
    "    if data is None: continue",
    "    schema={'components':doc['components'],**spec['content']['application/json']['schema']}",
    "    for issue in jsonschema.Draft202012Validator(schema).iter_errors(data): raise AssertionError((path,issue.json_path,issue.validator))",
  ]
  execFileSync('python',['-B','-c',script.join('\n')],{input:JSON.stringify(cases),windowsHide:true,stdio:['pipe','inherit','inherit']})
  console.log('PASS OpenAPI agent pricing, personal wallet, usage reports and runs')
}

const runs='agents/runs', control='admin/agents', usage='agents/usage'
const input=(price,text='采购实验用品合计 1260 元')=>({agent:'guide',text,price,requestId:key()})
function checkWallet(w) {
  assert.equal(w.balance,w.quota+w.bonus-w.charged+w.refunded)
  assert.ok(w.balance>=0&&w.refunded<=w.charged)
}
function checkTotals(t,rows){
  const sum=name=>rows.reduce((n,r)=>n+r[name],0)
  assert.equal(t.calls,rows.length)
  assert.equal(t.success,rows.filter(r=>r.state==='success').length)
  assert.equal(t.running,0)
  assert.equal(t.charged,sum('charged'))
  assert.equal(t.refunded,sum('refunded'))
  assert.equal(t.net,t.charged-t.refunded)
}
async function verify(pilot){
  const {origin,api,call,login,passes,people,sessions,compiledClient,pixel}=pilot
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const cases=[]
  const sample=(path,request,result)=>{cases.push([path,request,result]);return result}
  for(const u of ['teacher','admin','root','principal','vendor','repairer'])await login(u)
  const fees=()=>call('root',control)
  const first=await fees()
  const info=code=>first.agents.find(a=>a.code===code)
  const price=info('guide').price
  const unitId=(await call('teacher','auth/me')).unitId
  const visitor='agent'+key().slice(0,8),password=key()
  const staff=await call('root','admin/users',{username:visitor,password,name:'苏映雪',unitId,roles:['teacher'],enabled:true})
  const id=staff.id
  const center=()=>call(visitor,'agents')
  // Restore only this pilot's temporary configuration, keeping prior settings intact.
  const restore=[]
  const personal={scope:'user',key:String(id)}
  async function change(fields){
    const body={reason:'智能体联调 · 合成数据',version:(await fees()).version,...fields}
    return sample(control,body,await call('root',control,body))
  }
  async function request(user,route,body){
    const r=await fetch(origin+route,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+sessions[user]},body:body?JSON.stringify(body):undefined})
    return {status:r.status,body:await r.json()}
  }
  async function cleanup(){
    while(restore.length)await change(restore.pop())
  }
  function snapshot(target){
    const existing=first.quotas.find(q=>q.scope===target.scope&&q.key===target.key)
    restore.push(existing?{action:'quota',...target,points:existing.points}:{action:'remove',...target})
  }
  // Same synthetic evidence fixtures as material-preview-check.mjs.
  const evidence={'invoice.pdf':'output/图文财务审核联调/invoice.pdf',
    'receipt.pdf':'output/智能财务复核联调/corrected.pdf','contract.pdf':'output/合同风控联调/original.pdf'}
  let docs
  async function document(name,code,expected){
    if(!docs){
      docs=compiledClient(n=>n==='site.png'?pixel:readFileSync(evidence[n])).api
      await docs.login(visitor,password)
    }
    const attachment=await docs.uploadAttachment(name)
    const body={agent:code,price:info(code).price,requestId:key(),uploadId:attachment.id}
    const balance=(await center()).wallet.balance
    const denied=await request('teacher',runs,{...body,requestId:key()})
    assert.ok([403,404].includes(denied.status),'another teacher cannot run a private attachment')
    const started=sample(runs,body,await docs.runAgent(body))
    for(let n=0;n<220;n++){
      const done=await docs.getAgentRun(started.call.id)
      if(done.call.state==='running'){await wait(650);continue}
      sample(runs+'/{id}',null,done)
      assert.equal(done.call.state,expected,name+' status')
      assert.equal(done.uploadId,attachment.id)
      checkWallet(done.wallet)
      assert.equal(done.wallet.balance,balance-(expected==='refunded'?0:body.price))
      if(expected==='success'){
        assert.ok(done.lines.length)
        const replay=await docs.runAgent({...body,requestId:key()})
        assert.equal(replay.call.id,done.call.id)
        assert.equal((await center()).wallet.balance,done.wallet.balance)
      }else assert.equal(done.call.refunded,body.price)
      return done.call
    }
    throw Error('Timeout waiting for '+name)
  }
  try{
    passes.set(visitor,password)
    await login(visitor)
    assert.equal(people[visitor],id)
    await api.login(visitor,password)
    const context={origin,call,people,sessions,visitor,id,price,unitId}
    if(process.argv.includes('--ui-only'))return await (await import('./agent-ui.mjs')).verifyUi(context)
    step='personal wallet and authorization'
    const initial=sample('agents',null,await api.getAgentCenter())
    sample(control,null,first)
    sample('workbench',null,await call(visitor,'workbench'))
    checkWallet(initial.wallet)
    assert.equal(initial.wallet.charged,0)
    assert.equal(initial.canManage,false)
    assert.equal(initial.canReport,false)
    assert.ok(initial.agents.some(a=>a.code==='guide'&&a.allowed&&a.enabled))
    assert.equal((await call('principal','agents')).canReport,true)
    await call(null,'agents',null,401)
    for(const u of ['principal','admin',visitor]){
      await call(u,control,null,403)
      await call(u,control,{action:'bonus',version:first.version,userId:id,reason:'权限检查',points:3},403)
    }
    for(const u of ['vendor','repairer','root'])await call(u,runs,input(price),403)
    await call(visitor,runs,{...input(price),userId:people.teacher},400)
    await call(visitor,runs,input(price+1),409)
    await call('root',control,{action:'bonus',version:first.version,userId:id,points:-1,reason:'无效补发'},400)
    assert.deepEqual((await center()).wallet,initial.wallet)
    console.log('PASS authorization, price guard and forged charge denial without wallet mutation')

    step='quota precedence and version conflict'
    const defaultQuota=first.defaultQuota
    const role={scope:'role',key:'teacher'},unit={scope:'unit',key:String(unitId)}
    for(const [target,points] of [[role,40001],[unit,40002],[personal,40003]]){
      await change({action:'quota',...target,points})
      snapshot(target)
    }
    assert.equal((await center()).wallet.quota,40003)
    await call('root',control,{version:first.version,action:'bonus',userId:id,points:5,reason:'旧版本重放'},409)
    await change(restore.pop())
    assert.equal((await center()).wallet.quota,40002)
    await change(restore.pop())
    assert.equal((await center()).wallet.quota,first.quotas.find(q=>q.scope==='unit'&&q.key===unit.key)?.points??40001)
    await cleanup()
    assert.equal((await center()).wallet.quota,initial.wallet.quota)
    assert.equal((await fees()).defaultQuota,defaultQuota)
    console.log('PASS personal > unit > teacher role > default and stale admin updates')

    step='last-credit race'
    // Adapted from nexus-ai-kuaiji/test_model_cost_workflow.py's last-budget race
    // and nexus-ai-command/scripts/test_tenant_credit_sql.mjs's unchanged-balance checks.
    await change({action:'quota',...personal,points:price})
    snapshot(personal)
    const a=input(price),b=input(price)
    const race=await Promise.all([a,b].map(body=>request(visitor,runs,body)))
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
    const i=race.findIndex(r=>r.status===200)
    const result=sample(runs,[a,b][i],race[i].body)
    assert.equal(result.call.state,'success')
    assert.equal(result.wallet.balance,0)
    const duplicate=await api.runAgent([a,b][i])
    assert.equal(duplicate.call.id,result.call.id)
    await call(visitor,runs,{...[a,b][i],text:'变更输入 25 元'},409)
    await call(visitor,runs,input(price),409)
    await call('root',control,{version:(await fees()).version,action:'quota',...personal,points:0,reason:'过低额度'},409)
    assert.equal((await center()).wallet.charged,price)
    assert.equal((await center()).wallet.balance,0)
    assert.equal((await call(visitor,usage)).totals.calls,1)
    console.log('PASS only one concurrent call can spend the last credits, replay and overdraft guarded')

    step='monthly school simulation and concurrent credit replay'
    const pool='admin/commercial',ledger=pool+'/usage'
    const school=async()=>sample(pool,null,await call('root',pool))
    const report=async group=>sample(ledger,null,await call('root',ledger+'?group='+group+'&userId='+id))
    const prior=await school()
    const plan={requestId:key(),action:'plan',month:prior.month,version:prior.version,amount:1,
      inputPrice:5,outputPrice:15,guide:7,invoice:3,receipt:4,contract:5,reason:'隔离库 · 模拟计费联调'}
    for(const u of ['principal','admin',visitor]){
      await call(u,pool,null,403)
      await call(u,pool,plan,403)
      await call(u,ledger,null,403)
    }
    await call('root',pool,{...plan,amount:1.5},400)
    const activated=sample(pool,plan,await call('root',pool,plan))
    assert.equal(activated.version,prior.version+1)
    assert.equal(activated.extra,prior.extra)
    assert.equal(activated.totals.settled,prior.totals.settled)
    assert.equal((await report('event')).total,prior.enabled?1:0)
    const top={requestId:key(),action:'add',month:plan.month,version:activated.version,amount:1,reason:'重试不得重复追加'}
    const replies=await Promise.all([call('root',pool,top),call('root',pool,top)])
    for(const row of replies){
      sample(pool,top,row)
      assert.equal(row.version,activated.version+1)
      assert.equal(row.extra,prior.extra+1)
    }
    await call('root',pool,{...top,amount:2},409)
    await call('root',pool,{...top,requestId:key()},409)
    assert.equal((await center()).wallet.balance,0)

    step='manual top-up and charged price snapshot'
    const amount=2*price+info('invoice').price*2+info('receipt').price+info('contract').price+10
    const bonus=await change({action:'bonus',userId:id,points:amount})
    assert.equal(bonus.people.find(p=>p.id===id).wallet.balance,amount)
    const newPrice=price+1
    const changePrice={action:'price',agent:'guide',enabled:true,points:newPrice}
    await change({...changePrice,enabled:false})
    restore.push({...changePrice,points:price,enabled:info('guide').enabled})
    await call(visitor,runs,input(newPrice),409)
    assert.equal((await center()).wallet.balance,amount)
    await change(changePrice)
    await call(visitor,runs,input(price),409)
    const valid=input(newPrice)
    const ok=sample(runs,valid,await api.runAgent(valid))
    assert.equal(ok.call.state,'success')
    assert.equal(ok.call.charged,newPrice)
    assert.ok(ok.lines.length)
    await change(restore.pop())
    const historic=sample(runs+'/{id}',null,await api.getAgentRun(ok.call.id))
    assert.equal(historic.call.charged,newPrice)
    const failed=input(price,'采购实验用品')
    const failure=sample(runs,failed,await api.runAgent(failed))
    checkWallet(failure.wallet)
    assert.equal(failure.call.state,'refunded')
    assert.equal(failure.call.charged,price)
    assert.equal(failure.call.refunded,price)
    assert.ok(failure.error)
    assert.equal(failure.wallet.balance,ok.wallet.balance)
    assert.equal((await api.runAgent(failed)).call.id,failure.call.id)
    assert.deepEqual((await center()).wallet,failure.wallet)
    const desk=await call(visitor,'workbench')
    sample('workbench',null,desk)
    assert.deepEqual(desk.agentWallet,failure.wallet)
    console.log('PASS compiled WeChat charge, historical prices, top-up and one refund for repeated failed input')
    step='isolated school charges by account and department'
    const repriced={...plan,requestId:key(),version:replies[0].version,guide:11}
    const after=sample(pool,repriced,await call('root',pool,repriced))
    assert.equal(Number(after.totals.agentPoints),Number(prior.totals.agentPoints)+7)
    if(prior.extra<5)assert.ok(Number(after.totals.overage)>0)
    const audit=await report('event')
    assert.equal(audit.total,prior.enabled?3:2)
    for(const [run,state,points] of [[ok,'success','7'],[failure,'released','0']]){
      const event=audit.events.find(e=>e.source==='agent'&&e.id===run.call.id)
      assert.deepEqual([event.service,event.state,event.version,event.settled,event.reserved],
        ['guide',state,repriced.version,points,'0'])
    }
    for(const [group,who] of [['user',id],['unit',unitId]]){
      const [row]=(await report(group)).groups
      assert.deepEqual([row.id,row.calls,row.released],[who,audit.total,1])
    }
    console.log('PASS monthly school simulation, permissions, replay, price snapshots, release, non-blocking overage')
    const expected=[result.call,ok.call,failure.call]
    if(!process.argv.includes('--skip-docs')){
      step='synthetic invoice and blank photo'
      const scan=await document('invoice.pdf','invoice','success')
      const receipt=await document('receipt.pdf','receipt','success')
      const contract=await document('contract.pdf','contract','success')
      const blank=await document('site.png','invoice','refunded')
      expected.push(scan,receipt,contract,blank)
      console.log('PASS synthetic invoice, receipt and contract, document reuse and blank image refund',scan.id,receipt.id,contract.id,blank.id)
    }

    step='usage: personal, school reports and summary-only access'
    for(const user of ['teacher','principal','root']){
      const res=await request(user,runs+'/'+ok.call.id)
      assert.ok([403,404].includes(res.status),'run detail for another user '+user+' HTTP '+res.status)
    }
    const mine=sample(usage,null,await api.getAgentUsage({group:'agent'}))
    assert.equal(mine.total,expected.length)
    checkTotals(mine.totals,expected)
    assert.equal(mine.daily.reduce((sum,r)=>sum+r.calls,0),mine.totals.calls)
    assert.equal(mine.daily.reduce((sum,r)=>sum+r.net,0),mine.totals.net)
    assert.deepEqual(mine.rows.map(r=>r.id).sort(),expected.map(r=>r.id).sort())
    assert.ok(!JSON.stringify(mine).includes('采购实验用品'))
    assert.ok(!JSON.stringify(mine).includes('1260 元'))
    const other=await call('teacher',usage)
    assert.ok(other.rows.every(r=>r.userId===people.teacher))
    const privateReport=await call('principal',usage+'?mine=true')
    assert.ok(privateReport.rows.every(r=>r.userId===people.principal))
    assert.equal((await call('teacher',usage+'?group=user&key='+id)).total,0)
    await call('root',usage+'?group=invalid',null,400)
    assert.equal((await call('root',usage+'?mine=true')).total,0)
    assert.equal((await call(visitor,usage+'?group=user&key='+people.teacher)).total,0)
    assert.equal((await call(visitor,usage+'?page=2')).rows.length,0)
    assert.equal((await call('root',usage+'?group=agent&from=2000-01-01&to=2000-01-01')).groups.length,4)
    await call('root',usage+'?from=2021-01-01&to=2024-01-01',null,400)
    let totals
    for(const [group,selector] of [['unit',unitId],['user',id],['agent','guide']]){
      const query='?from='+initial.today+'&to='+initial.today+'&group='+group+'&key='+selector
      const report=sample(usage,null,await call('root',usage+query))
      const item=report.groups.find(g=>g.key===String(selector))
      assert.ok(item,group+' group found')
      assert.equal(item.calls,report.total)
      if(group==='user')checkTotals(item,expected)
      assert.equal(report.daily.reduce((sum,r)=>sum+r.calls,0),report.total)
      assert.ok(report.rows.some(row=>row.id===ok.call.id))
      assert.ok(report.rows.every(row=>String(row[{unit:'unitId',user:'userId',agent:'agent'}[group]])===String(selector)))
      assert.equal(report.totals.net,report.totals.charged-report.totals.refunded)
      for(const field of ['calls','success','running','charged','refunded','net'])
        assert.equal(report.totals[field],report.groups.reduce((sum,g)=>sum+g[field],0))
      if(totals)assert.deepEqual(totals,report.totals)
      totals=report.totals
      assert.ok(!JSON.stringify(report).includes('采购实验用品'))
      assert.deepEqual((await call('principal',usage+query)).totals,totals)
    }
    console.log('PASS personal and school reports reconcile by department, teacher and agent',JSON.stringify(mine.totals))
    await cleanup()
    if(process.argv.includes('--ui')){
      step='built H5 and Web'
      await (await import('./agent-ui.mjs')).verifyUi(context)
    }
    if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
      step='OpenAPI'
      validate(cases)
    }
  }finally{
    await cleanup()
    const current=await fees()
    if(current.quotas.some(q=>q.scope==='user'&&q.key===String(id)))await change({action:'remove',...personal})
    const res=await fetch(origin+'admin/users/'+id,{method:'PUT',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+sessions.root},
      body:JSON.stringify({name:staff.name,unitId,roles:staff.roles,enabled:false})})
    await res.arrayBuffer()
    assert.equal(res.status,200,'Disable temporary teacher '+id)
  }
}
// Expose only the installed OCR modules and models. All DB state, temporary files and test accounts stay in the pilot.
if(!process.argv.includes('--skip-docs')){
  const pilot=resolve('.local/verification/wechat/pilot')
  mkdirSync(resolve(pilot,'.local/ocr-runtime'),{recursive:true})
  for(const path of ['services','.local/ocr-venv','.local/ocr-runtime/official_models']){
    const source=realpathSync(resolve(path)),dest=resolve(pilot,path)
    if(!existsSync(dest))symlinkSync(source,dest,'junction')
    assert.equal(realpathSync(dest),source)
  }
}
runWechatPilot({verify}).catch(error=>{
  console.error('Agent step',step,error.message,error.stack?.split('\n').filter(s=>s.includes('agent-')).slice(0,4))
  process.exitCode=1
})

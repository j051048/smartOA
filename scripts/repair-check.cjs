// Local synthetic records only. run creates and settles a single test expense; verify is read-only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {request,signOut,decision,resultsDir}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const dir=resultsDir+'repairs', state=dir+'/pilot.json', mode=process.argv[2]||'verify'
const data=fs.existsSync(state)?JSON.parse(fs.readFileSync(state)):{}
const keep=patch=>{ Object.assign(data,patch); fs.writeFileSync(state,JSON.stringify(data,null,2)) }
const route=id=>'repairs/'+id
const todo=async (who,id)=>(await request(who,'workbench')).repairs.some(x=>x.id===id && x.todo)
const action=(who,r,action,details={},status=200)=>request(who,route(r.id)+'/actions',{action,version:r.version,note:'',...details},status)
const cases=[]
let api,sampleBudget
async function generate() {
  const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
  const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try {
    const page=await browser.newPage({viewport:{width:1200,height:720}})
    await page.route('**/*',r=>r.abort())
    for(const [file,title,desc] of [['site','教学楼 A302','投影机电源故障'],['quote','现场检修','电源模块损坏'],['done','完工回填','已更换模块，通电测试正常']]) {
      await page.setContent('<body style="font:38px Microsoft YaHei;padding:80px;background:#f0f8f6;color:#084e46">校园维修 · 合成联调材料<h1>'+title+'</h1><p>'+desc+'</p><p>演示图片，仅限本机测试</p>')
      await page.screenshot({path:dir+'/'+file+'.png'})
    }
    await page.setContent('<body style="font:24px Microsoft YaHei;padding:28px">本机联调样张 · 无效票据<h2>电子发票（普通发票）</h2><p>发票号码：'+Date.now()+'</p><p>开票日期：2026年12月29日</p><p>购买方：模拟学校</p><p>销售方：示范维保公司</p><p>项目名称　数量　单价　金额　税率　税额</p><p>设备维修　1　420.00　420.00　0%　0.00</p><p>价税合计（小写）￥420.00</p></body>')
    await page.pdf({path:dir+'/voucher.pdf'})
  } finally {await browser.close()}
}
async function photo(who,file) {
  const form=new FormData()
  form.append('file',new Blob([fs.readFileSync(dir+'/'+file+'.png')],{type:'image/png'}),file+'.png')
  return [(await request(who,'attachments',form)).id]
}
async function start(title,key) {
  if(data[key]) return api.getRepair(data[key])
  const item={title,place:'教学楼 A302',description:'投影机无法通电，请检查供电和电源模块。仅供本机联调。',requestId:randomUUID(),
    attachmentIds:[(await api.uploadAttachment('site.png')).id]}
  const r=await api.createRepair(item)
  keep({[key]:r.id})
  assert.ok(r.no.startsWith('WX-') && r.state==='new' && r.mine)
  assert.equal((await api.createRepair(item)).id,r.id)
  await request('teacher','repairs',{...item,title:'different'},409)
  await request('teacher','repairs',{...item,requestId:randomUUID()},409)
  await request('other',route(r.id),null,403)
  await request('vendor',route(r.id),null,403)
  assert.ok(await todo('admin',r.id))
  cases.push(['RepairCreate',item],['Repair',r])
  return r
}
async function internal(inside,outside) {
  let r=await start('教室投影机 · 校内排查','free')
  if(r.state==='closed')return
  const upload=r.events[0].files[0].id
  const assign=p=>action('admin',r,'assign',{providerId:p.id})
  if(r.state==='new' && r.version===1) {
    r=await assign(outside)
    await request('vendor','attachments/'+upload)
    assert.ok(await todo('vendor',r.id))
    await action('vendor',r,'decline',{},400)
    r=await action('vendor',r,'decline',{note:'当天无法到场'})
    await request('vendor',route(r.id),null,403)
    r=await assign(outside)
    r=await assign(inside)
    await request('vendor','attachments/'+upload,null,403)
    await request('vendor',route(r.id),null,403)
    await action('vendor',r,'accept',{},403)
  }
  if(r.state==='assigned') {
    r=await action('admin',r,'pause',{note:'等待教室空闲'})
    await action('repairer',r,'accept',{},403)
    r=await action('admin',r,'resume')
    r=await action('repairer',r,'accept')
  }
  if(r.state==='checking') r=await action('repairer',r,'free')
  if(r.state==='working') r=await action('repairer',r,'finish',{note:'重新插接电源恢复正常',attachmentIds:await photo('repairer','done')})
  if(r.state==='accepting') r=await action('teacher',r,'confirm')
  assert.equal(r.state,'closed')
  await action('teacher',r,'convert',{},403)
  console.log('PASS decline, reassignment, revocation, pause/resume, free repair and no billing')
}
async function paid(outside) {
  let r=await start('教室投影机 · 电源模块更换','paid')
  const path=route(r.id)
  assert.equal(r.title,'教室投影机 · 电源模块更换')
  if(r.state==='new')r=await action('admin',r,'assign',{providerId:outside.id})
  if(r.state==='assigned')r=await action('vendor',r,'accept')
  const quote=async(cents,note)=>action('vendor',r,'quote',{amountCents:cents,note,
    basis:'现场检测记录及签约维保价目表',attachmentIds:await photo('vendor','quote')})
  if(r.state==='checking') {
    r=await quote(48000,'电源板 360 元，人工费 120 元')
    assert.equal(r.quoteVersion,1)
    keep({old:r.version})
  }
  if(r.state==='pricing' && r.quoteVersion===1) {
    assert.ok(await todo('head',r.id))
    await request('otherhead',path,null,403)
    await request('otherhead','attachments/'+r.events.at(-1).files[0].id,null,403)
    await action('vendor',r,'finish',{},403)
    await action('teacher',r,'approve',{},403)
    r=await action('head',r,'return',{note:'按签约价格重新核对人工费'})
  }
  if(r.state==='returned') r=await quote(42000,'电源板 360 元，人工费 60 元')
  if(r.state==='pricing') {
    assert.ok((await request('head',path)).budgetHint)
    await action('head',{...r,version:data.old},'approve',{},409)
    assert.equal(r.quoteVersion,2)
    r=await action('head',r,'approve',{note:'同意按合同价维修'})
  }
  const finish=async note=>action('vendor',r,'finish',{note,attachmentIds:await photo('vendor','done')})
  if(r.state==='working' && !r.events.some(x=>x.action==='finish')) r=await finish('更换电源模块并开机')
  if(r.state==='accepting' && !r.events.some(x=>x.action==='rework'))r=await action('teacher',r,'rework',{note:'请补充连续运行测试'})
  if(r.state==='working')r=await finish('更换电源模块，连续运行 30 分钟正常')
  if(r.state==='accepting')r=await action('teacher',r,'confirm',{note:'现场试用正常，同意验收'})
  if(r.state==='closed') {
    const pair=await Promise.all([action('teacher',r,'convert'),action('teacher',r,'convert')])
    assert.equal(pair[0].version,pair[1].version)
    r=pair[0]
  }
  if(r.state==='draft') {
    await request('vendor',path+'/draft',null,403)
    const d=await api.getRepairDraft(r.id)
    assert.equal(d.source.files.length,2)
    assert.equal(d.amountCents,42000)
    assert.equal(d.category,'repair')
    assert.equal(d.source.quoteVersion,2)
    assert.ok(await todo('teacher',r.id))
    cases.push(['RepairDraft',d])
    const rule=await api.precheck('repair',42000)
    assert.deepEqual([...rule.requirements.filter(x=>x.min>0).map(x=>x.code)],['voucher'])
    const form={category:d.category,title:d.title,description:d.description,repairId:r.id,amountCents:d.amountCents,
      ruleVersion:rule.ruleVersion,requestId:randomUUID(),materialCodes:['voucher'],attachmentIds:[(await api.uploadAttachment('voucher.pdf')).id],
      ...await sampleBudget(api,d.amountCents)}
    await request('teacher','claims',{...form,amountCents:41999},409)
    await request('teacher','claims',{...form,category:'service'},409)
    await request('other','claims',form,403)
    await request('teacher','claims',{...form,projectCode:'LAB-01'},409)
    assert.equal((await api.getRepair(r.id)).state,'draft')
    keep({form})
    const c=await api.submitClaim(form)
    assert.equal((await api.submitClaim(form)).id,c.id)
    assert.equal(c.budget.state,'held')
    await request('teacher','claims',{...form,requestId:randomUUID()},409)
    keep({first:c.id})
    console.log('PASS V1 480, V2 420, stale quote block, acceptance after rework, idempotent conversion & hold')
  }
  let c=await api.getClaim((await api.getRepair(r.id)).claimId)
  assert.equal(c.repair.id,r.id)
  assert.equal(c.amountCents,42000)
  if(c.revision===1 && c.state==='in_review') {
    if(c.stage===1)c=await decision('head',c)
    assert.equal(c.stage,2)
    await request('finance','attachments/'+c.repair.files[0].id)
    const prior=r.events.find(e=>e.action==='quote')
    await request('finance','attachments/'+prior.files[0].id,null,403)
    c=await decision('finance',c,'请在说明中补充维修后的运行情况')
  }
  if(c.state==='rejected' && c.revision===1) {
    assert.equal(c.budget.state,'released')
    const next={...data.form,description:data.form.description+'。已恢复正常教学使用。',requestId:randomUUID(),previousId:c.id}
    const {repairId,...unlinked}=next
    await request('teacher','claims',unlinked,409)
    await request('teacher','claims',{...next,amountCents:48000},409)
    c=await api.submitClaim(next)
    assert.equal(c.budget.state,'held')
    assert.equal(c.revision,2)
  }
  while(c.state==='in_review' && c.revision===2) c=await decision(['','head','finance','leader','principal'][c.stage],c)
  assert.equal(c.state,'archived')
  keep({last:c.id,no:c.claimNo,archive:c.archiveNo})
}
async function verify() {
  const free=await api.getRepair(data.free),paid=await api.getRepair(data.paid)
  assert.equal(free.state,'closed')
  assert.equal(paid.state,'submitted')
  assert.equal(paid.claimId,data.last)
  assert.equal(paid.claimState,'archived')
  assert.ok(!paid.todo)
  assert.equal((await request('vendor',route(paid.id))).claimId,null)
  const current=await api.getClaim(data.last)
  assert.equal(current.budget.state,'spent')
  assert.equal(current.repair.no,paid.no)
  assert.equal(current.records.length,6)
  const ledger=await request('finance','budgets/ledger?year='+current.budget.year+'&q='+current.claimNo)
  assert.deepEqual(ledger.rows.map(x=>x.kind),['spend','hold','release','hold'])
  await request('vendor','claims/'+current.id,null,403)
  await request('repairer',route(paid.id),null,403)
  await request('other',route(paid.id),null,403)
  cases.push(['Repair',paid],['Repair',free],['Claim',current],['RepairRows',await api.listRepairs()],
    ['Workbench',await api.getWorkbench()],['Providers',await request('admin','repairs/providers')])
  if(process.env.CAMPUS_SCHEMA_CHECK==='1') {
    const code=`import sys,json
from jsonschema import Draft202012Validator
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,body in json.load(sys.stdin.buffer):
    for e in Draft202012Validator({'components':components,'$ref':'#/components/schemas/'+name}).iter_errors(body):
        sys.exit(f'{name} {e.json_path} {e.validator}')
print('PASS repair OpenAPI and responses')`
    require('node:child_process').execFileSync('python',['-B','-c',code],{input:JSON.stringify(cases),stdio:['pipe','inherit','inherit']})
  }
  console.log('PASS linked revision, release, resubmission, four approvals, archive, single spend',paid.no,current.claimNo,current.archiveNo)
}
async function main() {
  assert.equal((await request(null,'status')).mode,'local')
  assert.ok(['run','verify'].includes(mode))
  const client=await import('../apps/miniapp/scripts/compiled-client.mjs')
  sampleBudget=client.sampleBudget
  api=client.compiledClient(name=>fs.readFileSync(dir+'/'+path.basename(name))).api
  await api.login(...client.teacherAccount())
  try {
    // An isolated release starts with an empty budget. Never publish into the ordinary pilot.
    if(mode==='run' && process.env.CAMPUS_RELEASE_QA==='1'){
      const current=await api.getBudgetOptions()
      if(!current.version)await request('finance','budgets',{year:current.year,baseVersion:0,reason:'隔离试点 · 维修经费',
        warningPercent:80,limitCents:5000000,units:[{unitId:current.unitId,limitCents:5000000,
          projects:[{code:'EDU-01',name:'日常维修',limitCents:5000000}]}]})
    }
    if(mode==='run' && !data.last) {
      fs.mkdirSync(dir,{recursive:true})
      await generate()
      const staff=await request('admin','repairs/providers')
      const internalId=(await request('repairer','auth/me')).id,externalId=(await request('vendor','auth/me')).id
      const inside=staff.find(x=>x.id===internalId),outside=staff.find(x=>x.id===externalId)
      assert.ok(inside?.available && outside?.available)
      await request('vendor','repairs/providers',null,403)
      await request('vendor','budgets/options',null,403)
      await request('vendor','claims?scope=mine',null,403)
      await request('repairer','reimbursements/precheck',{category:'repair',amountCents:100},403)
      await internal(inside,outside)
      await paid(outside)
    }
    await verify()
  } finally {await api.logout()}
}
main().catch(e=>{console.error(e.message,e.stack?.split('\n').filter(s=>s.includes('repair-check')).slice(0,3));process.exitCode=1}).finally(signOut)

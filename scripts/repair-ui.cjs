// Local Edge + H5. Preserve one editable example so a teacher can try the invoice step. No budget hold.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {request,signOut,localUsers}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out='.local/verification/repairs',marker=out+'/ui.json',mode=process.argv[2]||'verify'
const first=JSON.parse(fs.readFileSync(out+'/pilot.json')),users=localUsers(),errors=[]
let b,p,step='launch',job=fs.existsSync(marker)?JSON.parse(fs.readFileSync(marker)):null
const row=id=>'[data-repair-id="'+id+'"]'
async function login(user,h5=false) {
  if(p)await p.close()
  const base='http://127.0.0.1:'+(h5?'5174':'5173')+'/'
  p=await b.newPage(h5?{viewport:{width:408,height:920},deviceScaleFactor:1.5,isMobile:true,hasTouch:true}:{viewport:{width:1490,height:1024}})
  p.setDefaultTimeout(8700)
  p.on('pageerror',e=>errors.push(e.message.slice(0,110)))
  p.on('response',r=>{if(r.status()>=400 && r.url().includes('/api/'))errors.push(r.status()+' '+r.url().split('/api/v1/')[1])})
  await p.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort())
  await p.goto(base)
  if(h5) {
    await p.locator('input').first().fill(user);await p.locator('input').last().fill(users.get(user))
    await p.getByText('登录',{exact:true}).last().tap()
    await p.waitForSelector('#desk-repairs')
  } else {
    await p.fill('#username',user);await p.fill('#password',users.get(user));await p.click('#login')
    await p.waitForSelector('#nav-repairs')
  }
}
async function photo(name) {
  await p.waitForTimeout(480)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden',timeout:4600})
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflows')
}
async function accept(label) {
  await p.getByText(label,{exact:true}).last().tap()
}
async function submit(trigger) {
  assert.equal(mode,'run')
  const wait=p.waitForResponse(r=>/\/repairs(\/\d+\/actions)?$/.test(r.url())&&r.request().method()==='POST')
  await trigger()
  const reply=await wait
  assert.equal(reply.status(),200)
  job=await reply.json()
  fs.writeFileSync(marker,JSON.stringify({id:job.id,no:job.no}))
}
async function mobileCreate() {
  step='mobile create'
  await login('teacher',true)
  await p.tap('#desk-repairs');await p.tap('#repair-create')
  await p.fill('#repair-place input','实验楼 205')
  await p.fill('#repair-title input','实训室投影仪散热故障')
  await p.fill('#repair-description textarea','连续使用十分钟后自动关机，需检查风扇和散热通道。校内演示工单。')
  const [chooser]=await Promise.all([p.waitForEvent('filechooser'),p.getByText('选择图片',{exact:true}).tap()])
  await chooser.setFiles(out+'/site.png')
  await p.waitForSelector('.remove')
  await photo('mobile-create')
  await submit(async()=>{await p.tap('#repair-submit');await accept('提交')})
  await p.waitForSelector('#repair-summary')
  await photo('mobile-request')
  console.log('PASS H5 image upload and request',job.no)
}
async function webTask(who) {
  await login(who)
  await p.waitForSelector('[data-row="repair-'+job.id+'"]')
  if(who==='admin')await photo('dispatch-desk')
  if(who==='vendor')await photo('worker-desk')
  await p.click('[data-row="repair-'+job.id+'"]')
  await p.waitForSelector('#repair-no')
  assert.equal(await p.innerText('#repair-no'),job.no)
}
async function webAction(action,note='',file,amount) {
  step=action
  await p.click('#repair-action-'+action)
  if(action==='assign') {
    const provider=(await request('vendor','auth/me')).id
    await p.selectOption('#repair-provider',String(provider))
  }
  if(note)await p.fill('#repair-note',note)
  if(amount) {
    await p.fill('#repair-amount',amount)
    await p.fill('#repair-basis','按签约维保清单计价，原风扇轴承损坏。')
  }
  if(file)await p.setInputFiles('#repair-files',out+'/'+file+'.png')
  if(action==='assign')await photo('dispatch')
  if(action==='approve')await photo('approval-'+job.quoteVersion)
  await submit(()=>p.click('#repair-save'))
  await p.waitForSelector('#repair-save',{state:'hidden'})
}
async function progress() {
  if(job.state==='new') {await webTask('admin');await webAction('assign','请在午间检修，提前联系实验教师。')}
  if(job.state==='assigned'||job.state==='checking') {
    await webTask('vendor')
    if(job.state==='assigned')await webAction('accept')
    await webAction('quote','风扇组件 230 元，安装调试 70 元。','quote','300.00')
    await photo('quotation')
  }
  if(job.state==='pricing'&&job.quoteVersion===1){await webTask('head');await webAction('approve','同意按核定费用检修。')}
  if(job.state==='working'&&job.quoteVersion===1) {
    await webTask('vendor');await webAction('quote','使用库存备件，风扇 190 元，安装调试 70 元。','quote','260')
    assert.ok(!job.actions.includes('finish'))
  }
  if(job.state==='pricing'&&job.quoteVersion===2) {
    await webTask('head');await webAction('approve','核对维修清单，按最新报价办理。')
  }
  if(job.state==='working') {await webTask('vendor');await webAction('finish','已更换风扇并清理风道，连续开机测试通过。','done')}
  if(job.state==='accepting'||job.state==='closed') {
    step='mobile confirm'
    await login('teacher',true)
    await p.tap('.desk-entry'+row(job.id))
    await p.waitForSelector('#repair-summary')
    if(job.state==='accepting') {
      await photo('mobile-accept')
      await p.tap('#repair-act-confirm')
      await submit(async()=>{await p.tap('#repair-confirm');await accept('确认')})
    }
    step='mobile convert'
    await p.tap('#repair-act-convert')
    await submit(async()=>{await p.tap('#repair-confirm');await accept('确认')})
  }
  assert.equal(job.state,'draft')
  console.log('PASS browser assignment, quote, approval, reprice blocks finish, reapproval, completion, acceptance, draft')
}
async function main() {
  assert.equal((await request(null,'status')).mode,'local')
  assert.ok(['run','verify'].includes(mode))
  b=await chromium.launch({channel:'msedge',headless:true})
  if(job) {
    const live=await request('teacher','repairs/'+job.id)
    assert.equal(live.no,job.no)
    assert.equal(live.title,'实训室投影仪散热故障')
    job=live
  }
  if(mode==='run') {
    if(!job)await mobileCreate()
    await progress()
  }
  step='mobile billing'
  await login('teacher',true)
  await p.tap('#desk-repairs')
  await p.tap(row(job.id))
  await p.tap('#repair-bill')
  await p.getByText('维修 · 来自已验收工单').waitFor()
  const amount=p.locator('#claim-amount input')
  assert.equal(Number(await amount.inputValue()),260)
  assert.ok(await amount.isDisabled())
  await photo('mobile-bill')
  step='web bill link'
  await login('teacher')
  await p.click('#nav-mine');await p.click('#mine-repairs')
  await p.waitForSelector(row(first.paid))
  await photo('my-repairs')
  await p.click(row(first.paid));await p.waitForSelector('#repair-claim')
  await photo('closed')
  await p.click('#repair-claim');await p.waitForSelector('#claim-repair')
  assert.ok((await p.innerText('#claim-repair')).includes((await request('teacher','repairs/'+first.paid)).no))
  await photo('claim')
  step='roster'
  await login('admin');await p.click('#nav-repairs');await p.click('#repair-roster')
  await p.waitForSelector('[data-provider-id]')
  await photo('providers')
  assert.deepEqual(errors,[])
  console.log('PASS locked mobile bill, Web application and claim links, provider roster',job.no)
}
main().catch(async e=>{
  console.error('FAIL',step,e.message,errors,e.stack?.split('\n').filter(s=>s.includes('repair-ui')).slice(0,3))
  if(p&&!p.isClosed()&&!await p.locator('input[type="password"]:visible').count()) {
    await p.screenshot({path:out+'/error.png'}).catch(()=>{})
    console.log((await p.locator('body').innerText()).slice(0,320))
  }
  process.exitCode=1
}).finally(async()=>{await b?.close();await signOut()})

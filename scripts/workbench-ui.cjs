// Test against loopback only. Run after building both web and WeChat. No approvals or real records are modified.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {request,localUsers,signOut}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out='.local/verification/workbench'
const web='http://127.0.0.1:5173/',mobile='http://127.0.0.1:5174/'
const users=localUsers(),errors=[]
const desk=()=>request('teacher','workbench')
let browser,w,m,item,step='startup'
async function photo(p,name) {
  await p.waitForTimeout(500)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden',timeout:4500})
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflows')
}
async function login(h5=false,user='teacher') {
  const base=h5?mobile:web
  const p=await browser.newPage(h5?{viewport:{width:404,height:905},isMobile:true,hasTouch:true,deviceScaleFactor:1.5}:{viewport:{width:1480,height:1020}})
  p.setDefaultTimeout(11500)
  p.on('pageerror',e=>errors.push(e.message.slice(0,130)))
  await p.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort())
  await p.goto(base)
  if(h5) {
    await p.locator('input').first().fill(user);await p.locator('input').last().fill(users.get(user))
    await p.getByText('登录',{exact:true}).last().tap()
  } else {
    if(user==='teacher')await photo(p,'login')
    await p.fill('#username',user);await p.fill('#password',users.get(user));await p.click('#login')
  }
  await p.waitForSelector('#desk-todo')
  return p
}
async function main() {
  assert.equal((await request(null,'status')).mode,'local')
  fs.mkdirSync(out,{recursive:true})
  const before=await desk()
  const {compiledClient,teacherAccount}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  const {api}=compiledClient(()=>{},()=>{})
  browser=await chromium.launch({channel:'msedge',headless:true})
  step='web login'
  w=await login()
  assert.equal(await w.locator('#nav-budgets').count(),0)
  await w.waitForSelector('#calendar-add')
  step='web add'
  await w.click('#calendar-add')
  await w.fill('#schedule-title','教研组备课交流')
  await w.fill('#schedule-place','教学楼 A302')
  await w.fill('#schedule-start','14:00')
  await w.fill('#schedule-end','15:30')
  await w.fill('#schedule-note','核对下周教学安排，整理实验材料清单。')
  await w.check('#schedule-todo')
  const save=w.waitForResponse(r=>r.url().endsWith('/schedules') && r.request().method()==='POST')
  await w.click('#schedule-save')
  const result=await save
  assert.equal(result.status(),200)
  item=await result.json()
  assert.equal(item.date,before.today)
  const id=item.id, row='[data-row="task-'+id+'"]', cal='[data-schedule-id="'+id+'"]'
  await w.waitForSelector(row)
  await w.waitForSelector('#desk-calendar '+cal)
  await photo(w,'home')
  console.log('PASS web service visibility, schedule created, todo + calendar')
  step='compiled miniapp'
  await api.login(...teacherAccount())
  try {
    assert.equal((await api.getWorkbench()).tasks.find(x=>x.id===id).title,item.title)
    assert.equal((await api.listSchedules(item.date,item.date)).find(x=>x.id===id).place,item.place)
  } finally {await api.logout()}
  step='H5 home'
  m=await login(true)
  await m.waitForSelector('.desk-entry'+cal)
  await photo(m,'mobile')
  await m.tap('#desk-mine')
  if(before.mine.length)await m.waitForSelector('.desk-entry[data-claim-id="'+before.mine[0].id+'"]')
  await m.tap('#desk-todo')
  await m.tap('#desk-all')
  await m.waitForSelector('#scope-todo')
  await m.tap('.desk-entry'+cal)
  await m.waitForSelector('#schedule-toggle')
  assert.equal(await m.inputValue('#schedule-place input'),'教学楼 A302')
  await m.fill('#schedule-place input','实验楼 205')
  step='H5 update'
  await m.tap('#schedule-save')
  await m.waitForSelector('.schedule-entry'+cal)
  await photo(m,'mobile-calendar')
  console.log('PASS compiled WeChat read, mobile home, tasks & edit')
  step='Web search'
  await w.click('#desk-refresh')
  await w.locator(row).filter({hasText:'实验楼 205'}).waitFor()
  await w.click('#desk-mine')
  if(before.mine.length) {
    const current=before.mine[0]
    await w.waitForSelector('[data-row="claim-'+current.id+'"]')
    await photo(w,'mine')
    await w.click('#desk-search')
    await w.fill('#desk-query',current.claimNo)
    assert.equal(await w.locator('.desk-results button').filter({hasText:current.claimNo}).count(),1)
    await w.locator('.desk-results button').filter({hasText:current.claimNo}).click()
    await w.waitForSelector('.claim-summary')
    assert.ok((await w.innerText('.claim-summary')).includes(current.title))
    await w.keyboard.press('Escape')
    await w.locator('.claim-summary').waitFor({state:'hidden'})
    await w.waitForSelector('#nav-mine.active')
  }
  step='full tasks'
  await w.click('#nav-todo')
  await w.click('[data-filter="task"]')
  await w.fill('#desk-filter','实验楼 205')
  await w.click(row)
  assert.equal(await w.inputValue('#schedule-place'),'实验楼 205')
  await photo(w,'editor')
  await w.click('#schedule-state')
  await w.waitForSelector('#schedule-state',{state:'hidden'})
  await w.waitForSelector('#desk-calendar '+cal)
  await photo(w,'calendar')
  assert.ok(!(await desk()).tasks.find(t=>t.id===id))
  step='mobile reopen'
  await m.close()
  m=await login(true)
  await m.tap('#desk-calendar')
  await m.tap('.schedule-entry'+cal)
  await m.locator('#schedule-toggle').filter({hasText:'重新打开'}).waitFor()
  await m.tap('#schedule-toggle')
  await m.waitForSelector('.schedule-entry'+cal)
  assert.ok((await desk()).tasks.find(t=>t.id===id))
  step='cancel'
  await w.click('#nav-home')
  await w.waitForSelector(row)
  await w.setViewportSize({width:390,height:844})
  await photo(w,'web-narrow')
  await w.setViewportSize({width:1480,height:1020})
  await w.click(row)
  await w.click('#schedule-cancel')
  await w.locator('.el-message-box').getByRole('button',{name:'确认取消'}).click()
  await w.locator('#schedule-cancel').waitFor({state:'hidden'})
  assert.equal((await desk()).todayCount,before.todayCount)
  console.log('PASS application search and routing, list filter, mobile-to-web sync, done/reopen/cancel')
  await w.click('#logout')
  step='finance and admin'
  for(const [role,service,page] of [['finance','budgets','#budget-summary'],['root','policies','#policy-category-procurement']]) {
    const p=await login(false,role)
    assert.equal(await p.locator('#nav-mine').count(),0)
    await p.waitForSelector('#calendar-add')
    await photo(p,role)
    await p.click('#service-'+service)
    await p.waitForSelector(page)
    await p.click('#logout')
    await p.close()
  }
  assert.deepEqual(errors,[])
  console.log('PASS role-specific shortcuts and no UI errors')
}
main().catch(async e=>{
  console.error('FAIL',step,e.message,e.stack?.split('\n').filter(s=>s.includes('workbench-ui')).slice(0,2),errors)
  for(const [p,name] of [[w,'web'],[m,'mobile']])if(p&&!p.isClosed()&&!await p.locator('input[type="password"]:visible').count())
    await p.screenshot({path:out+'/error-'+name+'.png'}).catch(()=>{})
  process.exitCode=1
}).finally(async()=>{
  await browser?.close()
  if(item) {
    const row=(await request('teacher','schedules?from='+item.date+'&to='+item.date)).find(x=>x.id===item.id)
    if(row)await request('teacher','schedules/'+row.id+'/state',{version:row.version,state:'cancelled'})
  }
  await signOut()
})

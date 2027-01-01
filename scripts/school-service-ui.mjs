// Run after the production web build. Synthetic school API, no listener, DNS or external traffic.
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

const runtime=join(process.env.USERPROFILE??process.env.HOME??'.','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(existsSync(runtime)?runtime:'playwright')
const dist=fileURLToPath(new URL('../apps/web/dist/',import.meta.url))
const output=fileURLToPath(new URL('../.local/verification/service6/',import.meta.url))
mkdirSync(output,{recursive:true})
const origin='https://school.test'
const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true,
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']})
const page=await browser.newPage({viewport:{width:1440,height:960},serviceWorkers:'block',timezoneId:'Asia/Shanghai'})
page.setDefaultTimeout(7000)
const errors=[],writes=[]
const stamp=(minutes=0)=>new Date(Date.now()+minutes*60000).toISOString()
const now=stamp(),month=new Date(Date.now()+28800000).toISOString().slice(0,7)
const balance={month,quota:'10000',available:'852.3',observedAt:now,low:true}
const grant={id:31,ticket:12,title:'预约维护窗口',requester:'陈工程师',operator:'support',scope:'upgrade',minutes:60,
  reason:'更新工作台并检查系统服务',state:'pending',decisionNote:'',createdAt:now,expiresAt:stamp(1440),
  startsAt:'',endsAt:'',dispatchId:'dispatch-demo-42',release:'1.0.0-rc.3',sequence:42,mode:'docker'}
const grants=[grant,{...grant,id:32,scope:'inspect',minutes:15,reason:'复查服务状态',dispatchId:'',release:'',sequence:0,mode:''}]
const tickets=[{id:12,title:'预约维护窗口',priority:'normal',state:'working',version:2,createdAt:stamp(-50),updatedAt:stamp(-43),rating:0,comment:'',
  messages:[{side:'school',text:'希望在放学后更新工作台。',createdAt:stamp(-50)},{side:'company',text:'已提交维护授权申请，请校方确认时间。',createdAt:stamp(-43)}]}]
const school={
  status:{status:'ok',service:'campus-office',mode:'school',rulesReady:true},
  'auth/me':{name:'学校管理员',roles:['super_admin'],id:1,username:'schooladmin',enabled:true,unitId:1,unitName:'校办'},
  'auth/modules':{},'workbench':{today:now.slice(0,10),todayCount:0,tasks:[],pending:[],mine:[]},
  'admin/material-policies/reminders':[],
  'admin/console':{school:'知行实验学校',checkedAt:now,staff:320,teachers:260,units:20,teachingUnits:8,readyUnits:8,affected:0,standard:true,formal:true,bands:4,confirmed:4},
  'admin/runtime-health':{status:'ok',checkedAt:now,database:true,ocr:true,risk:true,alerts:[],queues:[],
    performance:{requests:20,serverErrors:1,meanMs:120,cpuPercent:20,memoryPercent:61},
    forms:{attempts:25,invalid:2},experience:{archived:15,meanSeconds:300,decided:20,returned:5,vouchers:20,corrected:2},
    extra:'NEVER_EXPORT'},
  'admin/maintenance':{retentionDays:30,purgeEnabled:false,bookings:0,uploads:0,bytes:0,previews:0,sessions:0,last:null},
  'admin/delivery':{expectedSchema:50,migration:'verified',state:'live',checkedAt:Date.now(),alerts:[]},
  'admin/commercial':{month,currentMonth:month,managed:true,licensed:true,enabled:true,base:10000,extra:0,totals:{available:'852.3',settled:'9147.7',reserved:'0'}},
}
let connected=true,configured=true
page.on('pageerror',e=>errors.push(e.message))
await page.addInitScript(()=>sessionStorage.setItem('campus-office.v1.session','test-school-admin'))
await page.route('**/*',async route=>{
  try{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin)return route.abort()
    if(!url.pathname.startsWith('/api/v1/')){
      const name=url.pathname==='/'?'index.html':url.pathname.slice(1)
      assert.match(name,/^(?:assets\/)?[\w.-]+$/)
      return route.fulfill({path:join(dist,name)})
    }
    const path=url.pathname.slice('/api/v1/'.length)
    if(path!=='admin/service'){
      assert.equal(req.method(),'GET')
      return route.fulfill({json:school[path]??[]})
    }
    assert.equal(req.headers().authorization,'Bearer test-school-admin')
    if(req.method()==='GET'){
      assert.equal(url.search,'?page=1')
      const board={now,month,page:1,size:8,total:tickets.length,tickets,grants,renewals:[{toMonth:month,daysLeft:5,stage:'7 天内到期'}],points:balance}
      return route.fulfill({json:{connected,configured,balance,board:connected?board:null}})
    }
    const data=req.postDataJSON()
    writes.push(data)
    assert.ok(!('schoolCode' in data || 'points' in data))
    assert.match(data.requestId,/^[0-9a-f-]{36}$/)
    let id=data.id
    if(data.action==='create') {
      if(writes.length===1)return route.fulfill({status:503,json:{message:'未收到回执'}})
      assert.deepEqual(data,writes[0])
      id=13
      tickets.unshift({id,title:data.title,priority:data.priority,state:'open',version:1,createdAt:now,updatedAt:now,rating:0,comment:'',
        messages:[{side:'school',text:data.text,createdAt:now}]})
    }else if(['approve','deny','revoke'].includes(data.action)){
      const g=grants.find(x=>x.id===id)
      g.state=({approve:'approved',deny:'denied',revoke:'revoked'})[data.action]
      g.decisionNote=data.note
      if(data.action==='approve'){
        assert.equal(data.startsAt,appointment)
        g.startsAt=data.startsAt
        g.endsAt=new Date(Date.parse(g.startsAt)+g.minutes*60000).toISOString()
      }
    }else{
      const t=tickets.find(x=>x.id===id)
      assert.equal(t.version,data.version)
      t.version++
      if(data.action==='reply'){
        t.state='working'
        t.messages.push({side:'school',text:data.text,createdAt:now})
      }else{
        assert.equal(data.action,'rate')
        assert.equal(data.rating,5)
        Object.assign(t,{state:'closed',rating:data.rating,comment:data.comment})
      }
    }
    return route.fulfill({json:{ok:true,id}})
  }catch(e){
    errors.push(e.message)
    return route.abort()
  }
})
const appointment=stamp(180).slice(0,16)+':00.000Z'
const local=new Date(Date.parse(appointment)+28800000).toISOString().slice(0,16)
const see=async text=>page.getByText(text,{exact:false}).first().waitFor()
const capture=async name=>{
  await page.locator('.el-message').first().waitFor({state:'detached'})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'横向溢出')
  await page.screenshot({path:join(output,name+'.png'),animations:'disabled'})
}
const send=async text=>{
  await page.fill('#service-text',text)
  await page.click('#service-send')
  await page.locator('#service-editor').waitFor({state:'detached'})
  await page.locator('#school-service[aria-busy=false]').waitFor()
}
try{
  await page.goto(origin)
  await page.click('#nav-maintenance')
  await page.click('#runtime-experience summary')
  await see('25.0% · 5/20')
  await see('8.0% · 2/25')
  await see('10.0% · 2/20')
  const [file]=await Promise.all([page.waitForEvent('download'),page.click('#runtime-diagnostic')])
  const text=readFileSync(await file.path(),'utf8')
  const report=JSON.parse(text)
  assert.equal(report.performance.meanMs,120)
  assert.equal(report.suggestions.length,1)
  assert.ok(!/NEVER_EXPORT|schooladmin|forms|experience/.test(text))
  await page.locator('#runtime-health').scrollIntoViewIfNeeded()
  await capture('runtime-health')
  console.log('PASS school runtime rates, diagnostic download and privacy projection')
  await page.click('#nav-service')
  await see('余额不足')
  await see('还剩 5 天')
  await page.click('#service-new')
  await page.fill('#service-title','报账材料预览异常')
  await page.selectOption('#service-priority','high')
  await page.fill('#service-text','教师上传材料后，预览区域长时间没有响应。')
  await page.click('#service-send')
  await see('按原请求重试')
  assert.ok(await page.isDisabled('#service-text'))
  await page.click('#service-send')
  await page.waitForSelector('#issue-13')
  const resolve=async text=>{
    const t=tickets[0]
    t.state='resolved';t.version++;t.messages.push({side:'company',text,createdAt:now})
    await page.click('#service-refresh')
    await page.waitForSelector('#service-rate')
  }
  await resolve('已恢复预览服务，请刷新页面后重试。')
  await page.click('#service-reply')
  await send('手机端正常，电脑端仍需检查。')
  await resolve('已更新电脑端预览配置，近期上传记录均可正常打开。')
  await capture('school-tickets')
  await page.click('#service-rate')
  await page.getByRole('button',{name:'5 分 · 很满意'}).click()
  await send('已核实，谢谢。')
  await see('5 分 · 已评价')
  await page.click('#service-grants')
  await page.click('#approve-31')
  await page.fill('#service-start',local)
  await page.fill('#service-text','已安排值守，请按时完成。')
  await page.click('#service-send')
  await see('请核实申请人')
  assert.equal(writes.length,4)
  await page.check('#service-consent')
  await capture('school-window')
  await send('已安排值守，请按时完成。')
  await page.waitForSelector('#revoke-31')
  await capture('school-grants')
  await page.click('#revoke-31')
  await send('活动延期，需要重新安排。')
  await see('已撤回')
  await page.click('#deny-32')
  await send('不在值守时间内。')
  await see('已拒绝')
  await page.click('#service-tickets')
  await page.setViewportSize({width:390,height:844})
  await capture('school-compact')
  connected=false
  await page.click('#service-refresh')
  await see('暂时无法连接客户服务')
  await see('余额不足')
  assert.equal(await page.locator('#service-new').count(),0)
  configured=false
  await page.click('#service-refresh')
  await see('暂未接入客户服务')
  assert.deepEqual(writes.map(x=>x.action),['create','create','reply','rate','approve','revoke','deny'])
  assert.deepEqual(errors,[])
  console.log('PASS school service offline UI: create/retry, reopen, rate, grants, appointments, low balance, renewals and offline state')
}catch(e){
  console.error(errors)
  await page.screenshot({path:join(output,'service-debug.png')})
  throw e
}finally{await browser.close()}

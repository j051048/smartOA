// Offline P1 rehearsal. Serve both production builds through Playwright routing
// only. The two clients share a simulated optimistic-lock API, never a real school.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
const require = createRequire(import.meta.url)
const runtime = path.join(process.env.USERPROFILE || '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(existsSync(runtime) ? runtime : 'playwright')
const browser = await chromium.launch({ ...(process.platform === 'win32' && {channel:'msedge'}), headless:true })
const origin='http://127.0.0.1:35173'
const out='.local/verification/draft-resume'
mkdirSync(out,{recursive:true})
const user={id:42, name:'张老师', username:'test', unitId:1, unitName:'教学部', roles:['teacher'],enabled:true}
const now='2026-12-15T01:00:00Z'
let draft={id:14, version:1, title:'原始标题', amountCents:250000, category:'procurement',
  description:'教研活动', createdAt:now, updatedAt:now, attachments:[], ruleVersion:1}
const issues=[]
const files=[{id:11,name:'invoice.pdf',size:130},{id:12,name:'receipt.pdf',size:123}]
const largeInvoice={id:11,kind:'invoice',state:'ready',pages:1,totalCents:250000,netCents:250000,taxCents:0,
  number:'26880000001234567890',evidence:[],lines:Array.from({length:500},(_,i)=>({
    name:'测试明细'+(i+1),quantity:'1',unitPrice:'5',amountCents:500,taxRate:'0',taxCents:0,unitPriceCents:500,page:0,line:0,confidence:0,box:[],evidence:'人工补录（无原文定位）'
  }))}
const calls=[]
const writes=[]
const requirements=[{code:'invoice',label:'发票',min:1,max:1},{code:'receipt',label:'签收单',min:1,max:1}]

async function pageFor(mobile){
  const page=await browser.newPage({viewport:mobile?{width:375,height:812}:{width:1366,height:768},
    serviceWorkers:'block', hasTouch:mobile,isMobile:mobile,reducedMotion:'reduce',locale:'zh-CN'})
  page.setDefaultTimeout(8000)
  page.on('pageerror',e=>issues.push(e.message))
  if(!mobile)await page.addInitScript(()=>sessionStorage.setItem('campus-office.v1.session','offline-drafts'))
  const root=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url())
    const endpoint=url.pathname.split('/api/v1/')[1]
    if(url.origin!==origin) {issues.push('Unexpected origin');return route.abort()}
    if(endpoint){
      const respond=(json,status=200)=>route.fulfill({json,status})
      const replies={
        status:{status:'ok',service:'campus-office',mode:'school',rulesReady:true},
        'auth/login':{token:'offline-drafts',user},'auth/me':user,'auth/modules':{version:1,food:true,meals:true,purchases:true,budgets:true},
        'auth/wechat/config':{enabled:false},'notifications/unread':{unread:0},
        'workbench/preferences':{revision:0,keys:[]},
        workbench:{today:'2026-12-15',todayCount:0,pending:[],mine:[],tasks:[],latestDraft:{...draft,returned:false}},
        schedules:[], 'budgets/options':{unitName:user.unitName,unitId:1,year:2026,version:0,warningPercent:80,required:false,projects:[]},
        'claim-drafts':[draft],'claim-drafts/14':draft,
      }
      if(endpoint.endsWith('/pages/1'))return respond({message:'模拟票据无原件'},404)
      if(req.method()==='GET' && Object.hasOwn(replies,endpoint))return respond(replies[endpoint])
      if(req.method()==='POST'){
        if(endpoint==='auth/login')return respond(replies[endpoint])
        if(endpoint==='attachments'){
          const file=files.find(f=>req.postDataBuffer().includes(Buffer.from(f.name)))
          if(!file){issues.push('Unknown file');return route.abort()}
          const fail=file.id===12 && !calls.includes(12)
          calls.push(file.id)
          return fail?respond({message:'网络波动，请重试'},503):respond(file)
        }
        const body=req.postDataJSON()
        if(endpoint==='reimbursements/precheck')return respond({...body,ruleVersion:1,policyName:'校内制度',canSubmit:true,requirements,
          band:'below_10000',notices:[],approvalSteps:['部门负责人','财务人员','分管领导','校领导'],reviewRequired:false})
        if(endpoint==='claim-drafts/14'){
          if(body.version!==draft.version)return respond({message:'草稿已在另一端修改'},409)
          const {attachmentIds,materialCodes,requestId,...rest}=body
          draft={...rest,id:draft.id,createdAt:now,updatedAt:now,version:draft.version+1,attachments:attachmentIds.map((id,i)=>({...files.find(f=>f.id===id),code:materialCodes[i]}))}
          writes.push(draft.version)
          return respond(draft)
        }
        if(endpoint==='material-previews')return respond({ruleVersion:1,riskVersion:1,thresholdCents:100000,thresholdBasis:'unit_price',
          invoiceTotalCents:null,receiptTotalCents:null,issues:[],items:body.attachmentIds.map((id,i)=>({...files.find(f=>f.id===id),code:body.materialCodes[i],
            taskId:id,version:0,state:'ready',pages:1,history:[],contract:null,scan:[],voucher:!mobile && id===11 ? largeInvoice :
              {id,state:'ready',kind:id===11?'invoice':'receipt',pages:1,totalCents:250000,evidence:[],lines:[]}}))})
      }
    } else if(req.method()==='GET'){
      const file=path.resolve(root,url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1)))
      if(file.startsWith(root+path.sep)&&existsSync(file))return route.fulfill({path:file})
    }
    issues.push(req.method()+' '+url.pathname)
    await route.abort()
  })
  await page.goto(origin+'/'+(mobile?'#/pages/login/index':''))
  if(mobile){
    const inputs=page.locator('.field input')
    await inputs.first().fill('test')
    await inputs.last().fill('offline-preview')
    await page.locator('.primary[role=button]').first().tap()
  }
  await page.click('#desk-resume')
  await page.waitForSelector(mobile?'#claim-step-2.active':'#draft-title')
  return page
}
async function shot(p,name){
  await p.waitForTimeout(300)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
}
async function sync(p,status,action){
  const [r]=await Promise.all([p.waitForResponse(res=>res.url().endsWith('/claim-drafts/14')&&res.request().method()==='POST'),action()])
  assert.equal(r.status(),status)
}
try {
  const web=await pageFor(false)
  const mobile=await pageFor(true)
  await sync(web,200,()=>web.fill('#draft-title','电脑修改标题'))
  await web.waitForSelector('#draft-version[data-state="saved"]')
  await sync(mobile,409,()=>mobile.fill('#claim-title input','手机修改标题'))
  await mobile.waitForSelector('#draft-conflict')
  await mobile.tap('#claim-next')
  await mobile.waitForSelector('#draft-differences')
  await shot(mobile,'h5-conflict')
  await mobile.locator('.merge-choice').first().tap()
  await sync(mobile,200,()=>mobile.getByText('合并到草稿',{exact:true}).tap())
  assert.equal(draft.title,'手机修改标题')
  await sync(web,409,()=>web.fill('#draft-title','再次修改标题'))
  await web.click('#draft-merge')
  await web.waitForSelector('#draft-differences')
  await shot(web,'web-conflict')
  await web.locator('.compare-row button').last().click()
  await web.getByText('合并到草稿',{exact:true}).click()
  await web.waitForSelector('#draft-version[data-state="saved"]')
  assert.equal(await web.inputValue('#draft-title'),'手机修改标题')
  assert.deepEqual(writes,[2,3])
  const [picker]=await Promise.all([mobile.waitForEvent('filechooser'),mobile.tap('#attachment-pdf')])
  await picker.setFiles(files.map(f=>({name:f.name,mimeType:'application/pdf',buffer:Buffer.from('mock')})))
  await mobile.getByText('重试上传',{exact:true}).waitFor()
  await mobile.tap('#claim-next')
  await shot(mobile,'h5-partial-failure')
  await mobile.getByText('重试上传',{exact:true}).tap()
  await mobile.waitForSelector('#attachment-12')
  await mobile.waitForSelector('#draft-saved')
  assert.deepEqual(calls.sort(),[11,12,12])
  assert.deepEqual(draft.attachments.map(f=>f.id),[11,12])
  await mobile.tap('#material-11')
  await mobile.getByText('发票',{exact:true}).and(mobile.locator('.material-option')).tap()
  await mobile.tap('#material-12')
  await mobile.getByText('签收单',{exact:true}).and(mobile.locator('.material-option')).tap()
  await mobile.waitForSelector('#draft-saved')
  assert.deepEqual(draft.attachments.map(f=>f.code),['invoice','receipt'])
  await mobile.tap('#claim-next')
  await mobile.waitForSelector('#claim-summary')
  await shot(mobile,'h5-confirm')
  await mobile.tap('#confirm-edit-file-12')
  await mobile.waitForSelector('.file.highlighted #attachment-12')
  assert.equal(await mobile.locator('.file.highlighted').count(),1)
  await mobile.locator('#attachment-12').scrollIntoViewIfNeeded()
  await shot(mobile,'h5-back-to-file')
  await mobile.tap('#claim-next')
  await mobile.tap('#confirm-edit-description')
  await mobile.waitForSelector('#claim-description textarea')
  const reason=mobile.locator('#claim-description textarea')
  assert.equal(await reason.inputValue(),draft.description)
  await sync(mobile,200,()=>reason.fill('教研活动材料更新'))
  await mobile.waitForSelector('#draft-saved')
  await mobile.tap('#claim-next')
  await mobile.waitForSelector('#claim-summary')
  assert.equal(draft.description,'教研活动材料更新')
  assert.deepEqual(draft.attachments.map(f=>f.id),[11,12])
  await web.click('#draft-reload')
  await web.click('.el-message-box .el-button--primary')
  await web.waitForSelector('#draft-submit:has-text("确认提交")')
  await web.fill('#draft-amount','0')
  await web.waitForSelector('#draft-submit:has-text("填写报账金额")')
  assert.ok(!(await web.innerText('body')).includes('关键字段已填'))
  await web.fill('#draft-amount','2500.00')
  await web.waitForSelector('#draft-submit:has-text("确认提交")')
  await web.click('[data-preview-open="11"]')
  const jump=web.locator('select[aria-label="跳转明细"]')
  await jump.waitFor()
  assert.equal(await web.locator('.edit-row').count(),12)
  assert.equal(await jump.locator('option').count(),42)
  assert.ok(await web.isDisabled('#preview-add-line'))
  await jump.selectOption('41')
  assert.equal(await web.locator('.edit-row').count(),8)
  const last=web.locator('#preview-line-499-name')
  assert.equal(await last.inputValue(),'测试明细500')
  await last.fill('')
  await jump.selectOption('0')
  await web.getByText('补齐第 500 项',{exact:false}).click()
  assert.equal(await last.inputValue(),'')
  assert.ok(await last.evaluate(el=>el===document.activeElement))
  await last.fill('测试明细500')
  await web.getByText('返回草稿',{exact:true}).click()
  await web.waitForSelector('#preview-detail',{state:'hidden'})
  console.log('PASS 500-line invoice, maximum 12 rendered rows, page changes preserve edits and locate missing fields')
  await web.click('#draft-submit')
  await web.waitForSelector('#draft-confirmation')
  await shot(web,'web-confirm')
  await web.click('#confirm-edit-amount')
  await web.waitForFunction(()=>document.activeElement?.id==='draft-amount')
  assert.equal(await web.inputValue('#draft-description'),'教研活动材料更新')
  await web.fill('#draft-amount','0')
  await web.waitForSelector('#draft-submit:has-text("填写报账金额")')
  await web.fill('#draft-amount','2500.00')
  await web.click('#draft-submit:has-text("确认提交")')
  await web.click('#confirm-edit-file-11')
  await web.waitForFunction(()=>document.activeElement?.getAttribute('data-draft-code')==='11')
  await shot(web,'web-back-to-file')
  assert.equal(await web.inputValue('#draft-title'),'手机修改标题')
  assert.deepEqual(draft.attachments.map(f=>f.id),[11,12])
  console.log('PASS Web/H5 confirmation returns to the chosen field or attachment, preserves other edits and revalidates')
  assert.deepEqual(issues,[])
  console.log('PASS Web ↔ H5 conflict choices, ordered single-file retry, autosave, validation and confirmation')
} catch(e) {
  console.error(issues)
  for(const [i,context] of browser.contexts().entries()){
    const p=context.pages()[0]
    if(p) await p.screenshot({path:out+'/failure-'+i+'.png'})
  }
  throw e
} finally { await browser.close() }

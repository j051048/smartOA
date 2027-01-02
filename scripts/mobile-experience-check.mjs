// Run through material-preview-check.mjs --mobile, which supplies the isolated database, login and HTTP allowlist.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'

export async function verifyMobile({raw,page,photo,post,api,ready,sampleBudget,tokens}){
  const search=async(p,number)=>{
    await p.tap('[aria-label="搜索事项"]')
    await p.fill('#task-search input',number)
    await p.waitForSelector('#search-status[data-phase=ready]')
  }
  const openClaim=(p,id)=>p.locator('.desk-entry[data-claim-id="'+id+'"]:visible').last().tap()
  const confirm=async(p,selector)=>{
    await p.tap(selector)
    await p.tap('.uni-modal__btn_primary')
  }
  const amountCents=200000
  const file=(await api.uploadAttachment('invoice.pdf')).id
  const input={attachmentIds:[file],materialCodes:['voucher'],amountCents}
  const draft=await api.createClaimDraft({...input,title:'教学展示台采购 '+randomUUID().slice(0,6),category:'procurement',
    description:'教学展示使用',ruleVersion:(await api.precheck('procurement',amountCents)).ruleVersion,
    requestId:randomUUID(),...await sampleBudget(api,amountCents)})
  await ready(input)
  const first=await api.submitClaimDraft(draft.id,{version:draft.version})
  await raw('head','claims/'+first.id+'/decisions',{stage:1,decision:'approved'})
  console.log('Mobile finance return',first.claimNo)
  const quick=await page(true,'finance')
  await quick.waitForSelector('#desk-review-next:not([disabled])')
  const pending=(await raw('finance','workbench')).pending.filter(row=>row.canDecide)
  await photo(quick,'experience-review-next')
  await quick.tap('#desk-review-next')
  await quick.waitForSelector('#approval-opinion')
  const opened=Number(quick.url().match(/pages\/detail\/index\?id=(\d+)/)?.[1])
  assert.ok(pending.some(row=>row.id===opened))
  await quick.close()
  console.log('PASS mobile approval shortcut opens an authorized claim without deciding')
  const f=await page(true,'finance')
  await f.tap('#desk-all')
  await f.waitForSelector('#scope-todo')
  await openClaim(f,first.id)
  await f.tap('#return-item-add')
  await f.tap('#return-file-1')
  // Choose a non-default target, so merely opening page one cannot pass this test.
  const target=await f.innerText('#return-point-1')
  const [,targetLine]=target.match(/第\s*(\d+)\s*行/)
  await f.tap('#return-point-1')
  await f.fill('#return-item-text textarea','请对照原件核实发票信息')
  await f.tap('#return-item-save')
  await f.tap('#return-item-add')
  await f.fill('#return-item-text textarea','请说明教学用途')
  await f.tap('#return-item-save')
  const rejected=await post(f,/\/decisions$/,()=>confirm(f,'#approval-opinion .return'))
  assert.equal(rejected.state,'rejected')
  await f.waitForSelector('#result-handler')
  assert.ok((await f.innerText('#result-handler')).includes(first.submitterName))
  await photo(f,'experience-return')
  await f.close()
  console.log('PASS linked and general finance requirements and return receipt')

  const p=await page(true)
  await p.waitForSelector('#desk-edit')
  await photo(p,'experience-home')
  // Throttle only the browser renderer. No device profile or school system is changed.
  const cdp=await p.context().newCDPSession(p)
  const initialViewport=p.viewportSize()
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:4})
  await p.setViewportSize({width:360,height:780})
  await p.emulateMedia({reducedMotion:'reduce'})
  const readFavorites=()=>raw('teacher','workbench/preferences?view=all')
  let cloudFavorites=await readFavorites()
  async function saveFavorites(reset){
    if(reset) await p.tap('#favorites-reset')
    const result=await post(p,/\/workbench\/preferences$/,()=>p.tap('#favorites-save'),body=>{
      assert.equal(body.view,'all')
      assert.equal(body.revision,cloudFavorites.revision)
      if(reset)assert.deepEqual(body.keys,[])
      else {
        assert.equal(body.keys[0],'drafts')
        assert.ok(!body.keys.includes('meetings'))
      }
    })
    assert.equal(result.revision,cloudFavorites.revision+1)
    cloudFavorites=await readFavorites()
    assert.deepEqual(cloudFavorites,result)
    await p.waitForSelector(reset?'.shortcuts #desk-meetings':'.shortcuts #desk-drafts')
  }
  await p.tap('#desk-edit')
  // A previous run can have stopped after saving and before restoring the recommended tiles.
  if(cloudFavorites.keys.length){
    await saveFavorites(true)
    await p.tap('#desk-edit')
  }
  await p.tap('#remove-meetings')
  await p.tap('#favorite-drafts')
  const ordered=()=>p.locator('.pin .label').evaluateAll(nodes=>nodes.map(n=>n.id))
  const before=await ordered()
  const handle=p.locator('.pin .handle').first()
  const dest=await p.locator('.pin').nth(1).boundingBox()
  const point={clientX:dest.x+8,clientY:dest.y+12,identifier:1}
  await handle.dispatchEvent('touchstart',{touches:[point]})
  await p.waitForTimeout(280)
  await handle.dispatchEvent('touchmove',{touches:[point]})
  await handle.dispatchEvent('touchend',{changedTouches:[point]})
  await p.waitForFunction(id=>document.querySelector('.pin .label')?.id===id,before[1])
  assert.deepEqual(await ordered(),[before[1],before[0],...before.slice(2)])
  await p.tap('#top-drafts')
  await photo(p,'experience-preferences')
  await saveFavorites(false)
  assert.equal(await p.locator('.shortcuts .tile').first().getAttribute('id'),'desk-drafts')
  await p.tap('#desk-edit')
  await saveFavorites(true)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:1})
  await cdp.detach()
  await p.setViewportSize(initialViewport)
  await p.emulateMedia({reducedMotion:'no-preference'})
  console.log('PASS 360px H5, 4x CPU throttle, reduced motion, touch reorder, explicit save and reset')
  const {today}=await raw('teacher','workbench')
  const schedule=await raw('teacher','schedules',{requestId:randomUUID(),title:'核对票据 '+first.claimNo,date:today,
    start:'12:00',end:'12:30',place:'教学部',note:'',inTodo:false})
  try {
    await search(p,'扫描 OCR')
    await p.waitForSelector('#quick-scan')
    assert.equal(await p.locator('#quick-pending').count(),0)
    await photo(p,'experience-quick-search')
    await p.fill('#task-search input',first.claimNo)
    await p.waitForSelector('#search-status[data-phase=ready]')
    await p.waitForSelector('#search-results .desk-entry[data-claim-id="'+first.id+'"]')
    await p.waitForSelector('#search-results .desk-entry[data-schedule-id="'+schedule.id+'"]')
    assert.equal(await p.locator('#search-results .desk-entry').count(),2)
    await photo(p,'experience-search')
    await p.locator('#search-status').getByText('报账',{exact:true}).first().tap()
    assert.equal(await p.locator('#search-results .desk-entry').count(),1)
  } finally {
    await raw('teacher','schedules/'+schedule.id+'/state',{version:schedule.version,state:'cancelled'})
  }
  await openClaim(p,first.id)
  await p.tap('#claim-resubmit')
  await p.waitForSelector('#claim-corrections')
  assert.match(await p.innerText('#claim-corrections'),/请说明教学用途/)
  console.log('PASS service customization, reset, search, return and resume')
  const answer=async(i,value)=>{
    await p.tap('#correction-reply-'+i)
    await p.fill('#correction-note-'+i+' textarea',value)
    await p.tap('#correction-save-'+i)
  }
  const [autosave]=await Promise.all([
    p.waitForResponse(r=>r.request().method()==='POST' && /\/claim-drafts(?:\/\d+)?$/.test(new URL(r.url()).pathname)
      &&r.request().postDataJSON().resubmissionNote?.includes('已按原票核对')),
    answer(1,'已按原票核对')
  ])
  assert.equal(autosave.status(),200)
  const cloud=await api.getClaimDraft((await autosave.json()).id)
  assert.match(cloud.resubmissionNote,/已按原票核对/)
  await p.waitForSelector('#preview-open-'+file)
  await photo(p,'experience-checklist')
  await p.tap('#correction-original-1')
  await p.locator('.contract-viewer .region.active').first().waitFor()
  assert.equal((await p.innerText('.contract-viewer .quote')).match(/第\s*(\d+)\s*行/)[1],targetLine)
  await photo(p,'experience-location')
  await p.getByText('关闭',{exact:true}).last().tap()
  await answer(2,'用于课堂展示实验')
  assert.match(await p.innerText('#correction-progress'),/2\s*\/\s*2/)
  await p.tap('#claim-next')
  await p.waitForSelector('#claim-step-2.active')
  await p.waitForSelector('#correction-expand')
  assert.equal(await p.locator('#correction-1').isVisible(),false)
  const project=p.locator('.budget-option[data-project-code="EDU-01"]')
  await project.waitFor()
  if(!(await project.getAttribute('class')).includes('selected'))await project.tap()
  await p.waitForSelector('#budget-after')
  await photo(p,'experience-form')
  await p.tap('#claim-next')
  await p.waitForSelector('#claim-step-3.active')
  console.log('PASS original highlight, two replies, budget reselection and confirmation')
  const next=await post(p,/\/submit$/,()=>confirm(p,'#claim-submit .primary'))
  assert.equal(next.amountCents,amountCents)
  assert.equal(next.revision,first.revision+1)
  await p.waitForSelector('#result-handler')
  const head=await raw('head','auth/me')
  assert.ok((await p.innerText('#result-handler')).includes(head.name))
  await photo(p,'experience-submitted')
  await p.close()
  let approved
  for(const [i,role] of ['head','finance','leader','principal'].entries()){
    if(role==='finance'){
      const changes=await raw(role,'claims/'+next.id+'/resubmissions')
      assert.match(JSON.stringify(changes),/已按原票核对/)
      assert.match(JSON.stringify(changes),/用于课堂展示实验/)
    }
    approved=await raw(role,'claims/'+next.id+'/decisions',{stage:i+1,decision:'approved',opinion:'已核对补正内容和材料'})
  }
  assert.equal(approved.state,'archived')
  assert.equal(approved.budget.state,'spent')
  console.log('PASS actual next handler, responses visible to finance, four approvals and spent budget',approved.archiveNo)
  const {unitId}=await raw('teacher','auth/me')
  const account={name:'双岗验收',roles:['teacher','finance'],unitId}
  const login={username:'dual'+randomUUID().replaceAll('-','').slice(0,10),password:randomUUID()}
  const user=await raw('root','admin/users',{...account,...login,enabled:true})
  try{
    tokens.dual=(await raw(null,'auth/login',login)).token
    const dual=await page(true,'dual')
    await dual.tap('#desk-view')
    await dual.tap('#desk-view-finance')
    await dual.waitForSelector('#desk-pending')
    await photo(dual,'experience-finance')
    await dual.tap('#desk-view')
    await dual.tap('#desk-view-teacher')
    await dual.waitForSelector('#home-scan')
    await dual.close()
  }finally{
    await raw('root','admin/users/'+user.id,{...account,enabled:false},200,'PUT')
    delete tokens.dual
  }
  const other=await page(true,'other')
  await search(other,next.claimNo)
  assert.equal(await other.locator('#search-results .desk-entry').count(),0)
  await other.close()
  console.log('PASS dual-role workbench and search isolation')
}

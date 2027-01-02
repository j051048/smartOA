// Read-only, synthetic school acceptance after a released test payment. No production defaults.
// Supply the known fixture programmatically, never via CLI secrets or a committed file.
import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {randomUUID} from 'node:crypto'
import {VERSION} from './version-check.mjs'

const allRoles=['finance','teacher','head','leader','principal','other']
export function readOnlyGate(origin) {
  const auth=new Set(['/api/v1/auth/login','/api/v1/auth/logout'])
  return (url,method)=>{
    const u=new URL(url)
    if(u.origin!==origin || u.username || u.password)return false
    if(method==='GET'||method==='HEAD')return true
    return method==='POST' && !u.search && auth.delete(u.pathname)
  }
}

// Executed via page.evaluate. Native Fetch uses a boolean ok, Playwright uses ok().
export async function browserRead(key){
  const token=sessionStorage.getItem('campus-office.v1.session')
  if(!token)return null
  const response=await fetch('/api/v1/'+key,{cache:'no-store',redirect:'error',
    signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+token}})
  return response.ok?response.json():null
}
export async function browserLogout(){
  const token=sessionStorage.getItem('campus-office.v1.session')
  if(!token)return false
  try{
    const response=await fetch('/api/v1/auth/logout',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}'})
    return response.ok
  }finally{sessionStorage.removeItem('campus-office.v1.session')}
}
async function browserPart({key,size,sha256}){
  const response=await fetch('/api/v1/'+key,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(45000),
    headers:{Authorization:'Bearer '+sessionStorage.getItem('campus-office.v1.session')}})
  if(!response.ok)return false
  const bytes=await response.arrayBuffer()
  if(bytes.byteLength!==size)return false
  const raw=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
  return Array.from(raw,b=>b.toString(16).padStart(2,'0')).join('')===sha256.toLowerCase()
}
function check(value,label){if(!value)throw Object.assign(Error('verification'),{safe:label})}
const pause=n=>new Promise(r=>setTimeout(r,n))
async function preflight(browser,{base,release,target}){
  const ctx=await browser.newContext({serviceWorkers:'block'})
  try{
    const get=async s=>{
      const r=await ctx.request.get(base+s,{maxRedirects:0,timeout:20000,headers:{'Cache-Control':'no-cache','Accept':'application/json'}})
      check(r.ok()&&r.headers()['content-type']?.includes('json'),'gate-http-'+r.status())
      return r.json()
    }
    const [api,web]=await Promise.all([get('/api/v1/status'),get('/version.json')])
    const show=x=>({version:/^[0-9.-]{1,10}(-rc\.[0-9.]{1,8})?$/.test(x?.version)?x.version:'unknown',
      revision:/^[a-f0-9]{40}$/.test(x?.revision)?x.revision:'unknown'})
    console.log(JSON.stringify({api:show(api),web:show(web),ready:api.status==='ok'&&api.mode==='school'&&api.rulesReady===true}))
    return api.service==='campus-office'&&api.status==='ok'&&api.mode==='school'&&api.rulesReady===true&&
      [api,web].every(d=>d.version===release&&d.revision===target)
  } finally{await ctx.close()}
}

async function verify(browser,{base,users,claimId,claimNo,archiveNo,batchNo,amount,year,project,cashierId,sealPrefix},selected,out,evidence){
  const expected='failed'
  const roles={finance:'finance',teacher:'teacher',head:'department_head',leader:'supervising_leader',principal:'school_leader',other:'teacher'}
  for(const role of selected){
    const p=await browser.newPage({locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width:1512,height:1010},serviceWorkers:'block',acceptDownloads:false})
    p.setDefaultTimeout(18000)
    const stat={role,signedIn:false,signedOut:false,checks:[]},names=new Set(Object.values(users).map(v=>v[0]))
    evidence.roles.push(stat)
    let point='login'
    const accept=readOnlyGate(base)
    if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
    const test=(ok,msg)=>{check(ok,msg);stat.checks.push(msg)}
    await p.context().route('**/*',async r=>{
      const req=r.request()
      if(!accept(req.url(),req.method())){evidence.errors.push(role+'-write-blocked');return r.abort()}
      await r.continue().catch(()=>{})
    })
    p.on('pageerror',()=>evidence.errors.push(role+'-pageerror'))
    p.on('response',r=>{if(r.url().startsWith(base+'/api/')&&r.status()>=400)evidence.errors.push(role+'-api-'+r.status())})
    const read=async key=>p.evaluate(browserRead,key)
    const capture=async name=>{
      await p.evaluate(()=>document.fonts.ready)
      await pause(380)
      check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow-'+name)
      const mask=p.locator('.school-name, .claim-open, .user-avatar, .records .actor, .claim-detail .records, .claim-summary p, .budget-rows, .claim-detail .attachments, .feed li, .calendar li, .profile,.account,.admin-school,input[type=password],.user-name,.welcome h1,.welcome .today span,.records li p.multiline,#approval-brief .prior,[id^="pay-row-"] td:first-child small,td[data-label="申请人"]')
      const changes=await p.evaluateHandle(values=>{
        const n=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),changed=[]
        while(n.nextNode()){
          const el=n.currentNode,original=el.nodeValue
          if(['SCRIPT','STYLE'].includes(el.parentElement?.tagName))continue
          let s=original.replace(/1[3-9]\d{9}/g,'***')
          for(const v of values)if(v?.length>=2)s=s.split(v).join('＊＊')
          if(s!==original){changed.push([el,original,s]);el.nodeValue=s}
        }
        return changed
      },[...names,claimNo,archiveNo,batchNo])
      const file=role+'-'+name+'.png'
      try{await p.screenshot({path:path.join(out,file),animations:'disabled',mask:[mask],maskColor:'#e1ece9'});evidence.images.push(file)}
      finally{await p.evaluate(a=>a.forEach(([n,o,s])=>{if(n.nodeValue===s)n.nodeValue=o}),changes);await changes.dispose()}
    }
    try{
      await p.goto(base+'/',{waitUntil:'domcontentloaded',timeout:40000})
      check(new URL(p.url()).origin===base,'redirect')
      await p.fill('#username',users[role][0]);await p.fill('#password',users[role][1])
      const [r]=await Promise.all([p.waitForResponse(r=>r.url()===base+'/api/v1/auth/login'),p.click('#login')])
      const me=(await r.json()).user
      check(r.ok()&&me?.enabled&&me.id!==cashierId&&me.username===users[role][0]&&me.roles.includes(roles[role]),'login-not-confirmed')
      stat.signedIn=true
      names.add(me.name);names.add(me.unitName)
      await p.waitForSelector('#nav-home')
      await p.waitForSelector('#desk-count-todo')
      await p.waitForSelector('.feed[aria-busy="false"]')
      point='home';await capture('home')
      point='todo'
      await p.click('#nav-todo');await p.locator('.feed[aria-busy="false"] .switch [data-filter] span').first().waitFor()
      for(const width of (['teacher','finance'].includes(role)?[1512,1024,390]:[1512])){
        await p.setViewportSize({width,height:width===390?844:1010});await pause(430)
        test(await p.locator('.tools .switch').first().evaluate((e,w)=>{
          if(w>720)return e.scrollWidth<=e.clientWidth+1
          if(!['auto','scroll'].includes(getComputedStyle(e).overflowX))return false
          e.scrollLeft=e.scrollWidth
          const ok=e.lastElementChild.getBoundingClientRect().right<=e.getBoundingClientRect().right+1
          e.scrollLeft=0
          return ok
        },width),'todo-'+width)
        if(width!==1512||role==='finance')await capture('todo-'+width)
      }
      await p.setViewportSize({width:1512,height:1010})
      if(['finance','leader','principal'].includes(role)&&await p.locator('#nav-travels').count()){
        point='travel';await p.click('#nav-travels');await p.fill('#travel-search','RC41-no-such-trip-0000')
        const reset=p.getByRole('button',{name:'清除筛选',exact:true})
        await reset.waitFor();await capture('travel-filter');await reset.click()
        test(await p.inputValue('#travel-search')==='','travel-reset')
      }
      if(role==='finance'){
        point='budget'
        await p.click('#nav-budgets');await p.waitForSelector('#budget-summary')
        const b=await read('budgets?year='+year),bal=b?.balance
        test(b?.year===year&&bal?.limitCents>0&&bal.heldCents+bal.spentCents+bal.availableCents===bal.limitCents,'budget-sum')
        stat.budget=[bal.heldCents,bal.spentCents,bal.availableCents]
        const ledger=await read('budgets/ledger?year='+year+'&q='+encodeURIComponent(claimNo))
        const entries=ledger.rows.filter(x=>x.claimNo===claimNo).sort((a,b)=>a.id-b.id)
        test(entries.map(x=>x.revision+x.kind).join(',')==='1hold,1release,2hold,2spend'&&entries.every(x=>x.amountCents===amount&&x.projectCode===project),'budget-history')
        stat.movements=entries.map(({revision,kind,amountCents})=>({revision,kind,amountCents}))
        await pause(540);await capture('budget')
        point='payments';await p.click('#nav-payments');await p.waitForSelector('#pay-check')
        const pay=await read('payments'),row=pay.claims.find(x=>x.id===claimId),batch=pay.batches.find(x=>x.batchNo===batchNo)
        test(row?.claimNo===claimNo&&row.archiveNo===archiveNo&&row.amountCents===amount&&row.budgetCents===amount&&row.paidCents===0&&row.voucherCents===0,'unpaid')
        test(batch?.cashierId===cashierId&&batch.mode==='strict'&&batch.state==='approved'&&batch.items.length===1&&batch.items[0].revisionId===claimId&&batch.items[0].state===expected,'batch-history')
        stat.cashierEligible=pay.cashiers.some(c=>c.id===cashierId)
        {
          test(!stat.cashierEligible&&row.status==='waiting','cashier-unavailable')
          await p.fill('#pay-search',claimNo);await p.waitForSelector('#pay-select-'+claimId)
          if(!pay.cashiers.length){
            await p.check('#pay-select-'+claimId)
            test(await p.isVisible('#pay-cashier-issue')&&await p.isDisabled('#pay-create'),'cashier-warning')
            await p.uncheck('#pay-select-'+claimId)
          }
          await capture('waiting')
        }
        await p.click('#pay-check');await p.fill('#pay-search',claimNo);await p.waitForSelector('#pay-reconciliation')
        test((await p.innerText('#pay-check')).includes('全校'),'scope-label');await capture('ledger')
      }
      if(role==='other'){
        point='separation';await p.click('#nav-mine');await p.fill('#claim-search',claimNo)
        const own=await read('claims?scope=mine')
        test(Array.isArray(own)&&!own.some(x=>x.id===claimId||x.claimNo===claimNo),'own-records')
        await p.waitForSelector('.data-panel .empty')
        test(await p.locator('tr[data-claim-id="'+claimId+'"],#nav-payments').count()===0,'separation')
      }else{
        point='archive'
        await p.click(role==='teacher'?'#nav-mine':'#nav-archive')
        await p.fill('#claim-search',claimNo)
        await p.click('tr[data-claim-id="'+claimId+'"] .claim-open')
        await p.waitForSelector('.claim-detail')
        const c=await read('claims/'+claimId)
        test(c?.claimNo===claimNo&&c.archiveNo===archiveNo&&c.revision===2&&c.state==='archived'&&c.amountCents===amount,'archive')
        test(c.records.length===6&&c.records.some(x=>x.revision===1&&x.decision==='rejected')&&[1,2,3,4].every(stage=>c.records.some(x=>x.revision===2&&x.stage===stage&&x.decision==='approved')),'four-level')
        test(await p.locator('.claim-detail .records li').count()===6,'record-list')
        const scope={teacher:'preview',head:'preview',leader:'summary',principal:'full',finance:'full'}[role]
        await p.locator('#contract-review[data-scope="'+scope+'"][data-complete="true"]').waitFor({state:'attached'})
        stat.checks.push('contract-'+scope)
        names.add(c.submitterName);for(const r of c.records)names.add(r.actorName)
        await capture('archived')
        if(role==='finance'){
          point='seal';const sealed=await read('claims/'+claimId+'/archive-evidence')
          test(sealed?.state==='sealed'&&sealed.archiveNo===archiveNo&&sealed.parts.length===9&&sealed.parts.filter(x=>x.kind==='original').length===4&&sealed.parts.filter(x=>x.kind==='page').length===4,'evidence')
          test(sealed.payments.some(x=>x.batchNo===batchNo&&x.state===expected&&!x.hasReceipt&&!x.vouchers.length&&!x.bankRef),'linked')
          stat.seal=sealed.sha256
          test(!sealPrefix||sealed.sha256.toLowerCase().startsWith(sealPrefix.toLowerCase()),'seal-unchanged')
          test(sealed.reviews?.flow?.stages?.join(',')==='1,2,3,4'&&sealed.reviews.review?.claimAmountCents===amount,'review-frozen')
          test(sealed.parts.filter(part=>part.kind==='original').map(part=>part.attachmentId).sort().join(',')===c.attachments.map(a=>a.id).sort().join(','),'originals-linked')
          const parts=sealed.parts.filter(part=>part.kind!=='reviews')
          for(const {no,size,sha256} of parts) {
            check(Number.isSafeInteger(no)&&no>0&&no<=sealed.parts.length,'part-no')
            const checked=await p.evaluate(browserPart,{key:'claims/'+claimId+'/archive-evidence/parts/'+no,size,sha256})
            test(checked,'verified-part-'+no)
          }
        }
        if(role==='teacher'){
          point='teacher-payment'
          const card=p.locator('.claim-detail .claim-payment')
          await card.locator('.status').waitFor();await card.scrollIntoViewIfNeeded()
          test((await card.innerText()).includes('付款未成功')&&!(await p.locator('#nav-payments,.claim-payment a').count()),'teacher-status')
          await capture('payment');await p.setViewportSize({width:390,height:844})
          await card.scrollIntoViewIfNeeded();await capture('payment-mobile')
        }
      }
    }catch(e){
      const hint=e.safe||point+'-'+(e.name==='TimeoutError'?'timeout':'failed')
      evidence.errors.push(role+'-'+hint)
    }
    finally{
      try{
        if(await p.evaluate(()=>!!sessionStorage.getItem('campus-office.v1.session'))){
          stat.signedOut=await p.evaluate(browserLogout)
        }
      }catch{}
      if(!stat.signedOut)evidence.errors.push(role+'-logout-unconfirmed')
      await p.context().close()
      fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify(evidence,null,2))
    }
    if(!stat.signedIn||!stat.signedOut||evidence.errors.some(e=>/write-blocked|api-401/.test(e)))break
  }
}


export async function recheck(fixture,{released=false,selected=allRoles}={}){
  const {base,target,release}=fixture
  check(new URL(base).origin===base&&base.startsWith('https://')&&VERSION.test(release)&&/^[a-f0-9]{40}$/.test(target),'fixture-origin')
  if(released){
    const {claimNo,archiveNo,batchNo,project,year,claimId,amount,users,cashierId,excludedLogin}=fixture
    check([claimNo,archiveNo,batchNo,project,excludedLogin].every(s=>typeof s==='string'&&s.trim())&&
       [claimId,amount,year,cashierId].every(n=>Number.isSafeInteger(n)&&n>0),'fixture-target')
    check(selected.length>0&&new Set(selected).size===selected.length&&selected.every(k=>allRoles.includes(k)),'fixture-roles')
    const names=selected.map(k=>users?.[k]?.[0]?.trim().toLowerCase())
    check(new Set(names).size===selected.length&&names.every((u,i)=>u&&u!==excludedLogin.trim().toLowerCase()&&users[selected[i]][1]),'fixture-users')
  }
  const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
  const {chromium}=createRequire(import.meta.url)(fs.existsSync(runtime)?runtime:'playwright')
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true,args:['--disable-background-networking','--disable-sync','--no-first-run']})
  try{
    check(await preflight(browser,fixture),'version-pending')
    if(!released)return {ready:true}
    await pause(3000)
    check(await preflight(browser,fixture),'unstable')
    const evidence={time:new Date().toISOString(),release,target,gate:true,roles:[],images:[],errors:[]}
    const out=path.resolve('.local/verification/'+release+'/recheck-'+randomUUID())
    fs.mkdirSync(out,{recursive:true,mode:0o700})
    await verify(browser,fixture,selected,out,evidence)
    const pending=allRoles.filter(role=>!evidence.roles.some(r=>r.role===role&&r.signedIn&&r.signedOut))
    return {out,attempted:evidence.roles.length,images:evidence.images.length,errors:evidence.errors,pending}
  } finally{await browser.close()}
}

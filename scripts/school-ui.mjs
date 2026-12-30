// Optional Edge pass. Use the same ephemeral certificate and pinned HTTPS client as the API checks.
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'

const runtime=join(process.env.USERPROFILE??process.env.HOME??'.','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(existsSync(runtime)?runtime:'playwright')

export function schoolUI({call,authority,step}){
  const home='https://'+authority
  assert.equal(home,'https://school.test:18486')
  return async function inspect(stage,token,data={}){
    step('UI '+stage)
    const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']})
    try{
      const page=await browser.newPage({viewport:{width:1480,height:1080},serviceWorkers:'block'})
      page.setDefaultTimeout(15000)
      const errors=[]
      page.on('pageerror',()=>errors.push('page'))
      await page.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url()),method=req.method()
        if(url.origin!==home || url.username || url.password)return route.abort()
        const permitted=stage==='login'?['/api/v1/auth/login','/api/v1/auth/logout']:stage==='import'?['/api/v1/admin/staff-import/preview','/api/v1/admin/staff-import/confirm']:
          stage==='supplement'?['/api/v1/attachments','/api/v1/material-previews','/api/v1/claim-drafts/'+data.id,'/api/v1/reimbursements/precheck']:
          stage==='blocked'?['/api/v1/claim-drafts/'+data.id+'/policy-reminder','/api/v1/claim-drafts/'+data.id,'/api/v1/reimbursements/precheck']:
          stage==='deliveryAcceptance'?['/api/v1/admin/commercial/license/preview']:
          stage==='print'?['/api/v1/claims/'+data.id+'/archive-document']:[]
        if(method!=='GET' && !(method==='POST' && permitted.includes(url.pathname))){
          errors.push('write')
          return route.abort()
        }
        const body=req.postDataBuffer()??undefined
        const headers={Origin:home}
        for(const key of ['authorization','content-type','accept'])if(req.headers()[key])headers[key]=req.headers()[key]
        if(body)headers['content-length']=body.length
        const result=await call(url.pathname+url.search,{method,headers,body})
        if(url.pathname.startsWith('/api/v1/') && result.status!==200)errors.push(result.status)
        const csp=result.headers['content-security-policy']
        return route.fulfill({status:result.status,body:result.body,contentType:result.headers['content-type'],
          headers:csp?{'content-security-policy':csp}:{}})
      })
      if(stage==='login'){
        await page.goto(home+'/')
        await page.fill('#username',data.username)
        await page.fill('#password',data.password)
        await page.click('#login')
        await page.fill('#new-password',data.newPassword)
        assert.equal(await page.evaluate(()=>sessionStorage.getItem('campus-office.v1.session')),null)
        await page.fill('#repeat-password',data.newPassword)
        await page.click('#login')
        await page.waitForFunction(()=>!!sessionStorage.getItem('campus-office.v1.session'))
        const auth=await page.evaluate(()=>sessionStorage.getItem('campus-office.v1.session'))
        const result=await call('/api/v1/auth/logout',{method:'POST',headers:{Authorization:'Bearer '+auth}})
        assert.equal(result.status,200)
        assert.deepEqual(errors,[])
        return
      }
      await page.addInitScript(t=>sessionStorage.setItem('campus-office.v1.session',t),token)
      await page.goto(home+'/')
      const capture=name=>page.screenshot({path:'.local/'+name+'.png',animations:'disabled',fullPage:true})
      if(stage==='deliveryAcceptance'){
        // Only the review endpoint is allowed. An upgrade must not issue a second grant.
        await page.click('#nav-billing')
        await page.waitForSelector('#billing-available')
        await page.click('#billing-license')
        await page.waitForSelector('#license-validity')
        assert.match(await page.innerText('#license-validity'),/连续有效至/)
        await page.click('#delivery-acceptance > summary')
        const upload=(id,buffer)=>page.setInputFiles('#delivery-'+id,{name:id+'.json',mimeType:'application/json',buffer})
        await upload('handoff',data.handoff)
        await upload('proof',Buffer.from(JSON.stringify(data.proof)+'\n'))
        await page.fill('#delivery-hash',data.sha256)
        await page.click('#delivery-preview')
        await page.fill('#delivery-confirm',data.schoolCode)
        await page.check('#delivery-isolated')
        await page.click('#delivery-accept')
        await page.waitForSelector('#delivery-digest')
        const sha256=(await page.innerText('#delivery-digest')).trim()
        const [download]=await Promise.all([page.waitForEvent('download'),page.click('#delivery-download')])
        const receipt=readFileSync(await download.path())
        assert.equal(createHash('sha256').update(receipt).digest('hex'),sha256)
        assert.equal(JSON.parse(receipt).versionVerified,false)
        await capture('school-acceptance')
        await page.setViewportSize({width:390,height:870})
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
        await capture('school-acceptance-narrow')
        assert.deepEqual(errors,[])
        return {receipt,sha256}
      }
      if(stage==='commercial'){
        // A second, isolated context verifies the school leader's grants without copying the
        // administrator's token. Both stages are read-only under the allow-list above.
        assert.ok(data.leader && data.leader!==token)
        await page.click('#nav-billing')
        await page.waitForSelector('#billing-available')
        if(data.month && data.month!==await page.inputValue('#billing-month')){
          await page.fill('#billing-month',data.month)
          await page.waitForSelector('#billing-available')
        }
        assert.equal(await page.locator('#billing-plan,#billing-add,#nav-creditApprovals').count(),0)
        await page.click('#billing-license')
        await page.waitForSelector('#license-code')
        assert.ok((await page.innerText('#license-code')).trim())
        const order=page.locator('#credit-orders [data-order-no]').filter({hasText:data.orderNo || '已发放'}).first()
        await order.waitFor()
        assert.match(await order.innerText(),/已发放/)
        assert.equal(await order.locator('.order-export,.order-review').count(),0)
        await capture('school-license')
        await page.setViewportSize({width:390,height:870})
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
        await capture('school-license-narrow')
        await page.setViewportSize({width:1480,height:1080})
        step('UI commercial statement')
        if(data.frozenMonth && data.frozenMonth!==await page.inputValue('#billing-month')){
          const [report]=await Promise.all([
            page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/admin/commercial' && new URL(r.url()).searchParams.get('month')===data.frozenMonth),
            page.fill('#billing-month',data.frozenMonth),
          ])
          assert.equal(report.status(),200)
          await page.waitForSelector('#license-code')
        }
        await page.click('#billing-statement')
        await page.waitForSelector('#monthly-statement .summary')
        if(data.frozenMonth){
          assert.match(await page.innerText('#statement-digest'),/^[a-f0-9]{64}$/i)
          assert.match(await page.innerText('#monthly-statement'),/冻结文件与当前记录一致/)
          await page.waitForSelector('#statement-download')
        }
        await capture('school-statement')
        assert.deepEqual(errors,[])
        await browser.close()
        return await inspect('creditApproval',data.leader,{orderNo:data.orderNo})
      }else if(stage==='creditApproval'){
        await page.click('#nav-creditApprovals')
        const order=page.locator('#credit-orders [data-order-no]').filter({hasText:data.orderNo || '已发放'}).first()
        await order.waitFor()
        assert.match(await order.innerText(),/已发放/)
        assert.equal(await page.locator('#nav-billing,#nav-console,#license-file,.order-export').count(),0)
        await capture('school-credit-approval')
      }else if(stage==='supplement'){
        await page.click('#nav-drafts')
        await page.click('[data-draft-open="'+data.id+'"]')
        await page.waitForSelector('[data-draft-add="receipt"]')
        await page.waitForSelector('#draft-submit:enabled')
        assert.match(await page.innerText('#draft-submit'),/补充签收单/)
        await page.locator('[data-draft-add="receipt"]').scrollIntoViewIfNeeded()
        await capture('teacher-missing')
        const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.click('#draft-submit')])
        const [result]=await Promise.all([
          page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/claim-drafts/'+data.id)
            && r.request().postDataJSON().materialCodes?.[1]==='receipt'),
          chooser.setFiles({name:'proof-2.pdf',mimeType:'application/pdf',buffer:data.receipt}),
        ])
        assert.equal(result.status(),200)
        await page.waitForSelector('#draft-version[data-state="saved"]')
        await page.waitForFunction(()=>document.querySelector('#draft-submit:enabled')?.innerText.includes('确认提交'))
        await capture('teacher-complete')
      }else if(stage==='blocked'){
        await page.click('#nav-drafts')
        await page.click('[data-draft-open="'+data.id+'"]')
        await page.waitForSelector('#draft-policy-note')
        await page.waitForSelector('#draft-submit:enabled')
        assert.equal((await page.innerText('#draft-submit')).trim(),'保存并提醒管理员')
        await capture('teacher-policy')
        const [reply]=await Promise.all([
          page.waitForResponse(r=>r.url().endsWith('/policy-reminder')),
          page.click('#draft-submit'),
        ])
        assert.equal((await reply.json()).state,'already')
        await page.waitForFunction(()=>document.querySelector('#draft-submit')?.innerText.includes('刷新材料清单'))
        await capture('teacher-notified')
      }else if(stage==='reminders'){
        await page.click('#policy-reminder-open')
        await page.waitForSelector('#policy-requests .row-actions')
        assert.match(await page.innerText('#policy-requests'),/1 位教师/)
        await page.click('#policy-requests button')
        assert.equal(await page.getAttribute('#policy-category-procurement','aria-pressed'),'true')
        await capture('school-reminders')
      }else if(stage==='print'){
        await page.click('#nav-archive')
        await page.fill('#claim-search',data.claimNo)
        await page.click('tr[data-claim-id="'+data.id+'"] button.claim-open')
        await page.click('#archive-print')
        await page.waitForSelector('#archive-preview img')
        await page.locator('#archive-preview img').evaluate(img=>img.decode())
        assert.equal(await page.locator('.approval-paper .signatures tr').count(),4)
        assert.ok((await page.innerText('.approval-paper')).includes(data.archiveNo))
        const pdf=await page.pdf({format:'A4',preferCSSPageSize:true,printBackground:true,path:'.local/first-approval.pdf'})
        assert.ok(pdf.length>10000)
        assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1)
      }else{
        await page.click('#nav-onboarding')
        await page.waitForSelector('#trial-state')
        if(stage==='empty'){
          assert.equal(await page.innerText('#trial-state'),'暂未满足试办条件')
          await page.waitForSelector('#setup-import',{state:'visible'})
          assert.equal(await page.getAttribute('#setup-step-0','aria-pressed'),'true')
          await capture('school-empty')
        }else if(stage==='import'){
          await page.click('#setup-import')
          await page.setInputFiles('#staff-file',{name:'staff.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:data.sheet})
          await page.waitForSelector('#staff-confirm:enabled')
          assert.equal(await page.locator('tr[data-import-row]').count(),data.count)
          await page.click('#staff-confirm')
          await page.click('.el-message-box .el-button--primary')
          await page.waitForSelector('#staff-result')
          assert.ok((await page.innerText('#staff-result')).includes(String(data.count)))
        }else{
          await page.selectOption('#setup-unit',String(data.unitId))
          await page.click('#inspect-school')
          await page.waitForSelector('#inspect-school:not(.is-loading)')
          assert.equal(await page.innerText('#trial-state'),'可试办首单')
          assert.equal(await page.getAttribute('#setup-step-3','aria-pressed'),'true')
          await capture('school-ready')
          await page.click('#setup-step-1')
          assert.equal(await page.locator('#onboarding .detail tbody tr').count(),1)
          await capture('school-route')
          const checks=page.locator('#coverage tbody tr')
          assert.equal(await checks.count(),5)
          await page.selectOption('#coverage-category','procurement')
          assert.equal(await checks.count(),1)
          const detail=await checks.innerText()
          assert.match(detail,/采购/)
          assert.match(detail,/黄老师（qa_teacher）/)
          assert.match(detail,/路线通过/)
          await page.locator('#coverage').scrollIntoViewIfNeeded()
          await capture('school-coverage')
          // Download always includes all departments and categories, even under a local filter.
          const [download]=await Promise.all([page.waitForEvent('download'),page.click('#coverage-export')])
          assert.equal(download.suggestedFilename(),'全校报账审批检查.csv')
          const csv=readFileSync(await download.path(),'utf8')
          assert.ok(csv.startsWith('\ufeff部门,经办人,类别,'))
          const rows=csv.split(/\r?\n/).filter(r=>r.startsWith('"实验中心","黄老师（qa_teacher）",') && r.includes('"路线通过"'))
          assert.equal(rows.length,5)
          for(const name of ['采购','维修','设备租赁','服务','差旅'])assert.ok(rows.some(r=>r.includes('"'+name+'"')))
          for(const name of ['王主任','郑会计','董副校长','曾校长'])assert.ok(rows.every(r=>r.includes(name)))
          assert.ok(csv.includes('"校办","张老师（qa_other）",') && !csv.includes('尚未锁定四级'))
          await page.click('#setup-routes')
          await page.waitForSelector('#approval-stage-1')
          assert.equal(await page.inputValue('#approval-unit'),String(data.unitId))
          for(const [i,id] of data.expectedIds.entries())
            assert.equal(await page.inputValue('#approval-stage-'+(i+1)),String(id))
          await page.click('#approvals-required')
          await page.waitForSelector('#required-impact')
          assert.equal(await page.locator('.stages label.fixed').count(),4)
          assert.equal(await page.locator('#required-save,#required-stage-3,#required-stage-4').count(),0)
          await capture('school-four-stages')
        }
      }
      assert.deepEqual(errors,[])
    }finally{await browser.close()}
  }
}

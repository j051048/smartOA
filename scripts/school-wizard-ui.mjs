// Local file acceptance. Do not start any servers or install school resources.
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {installation} from './school-install.mjs'

const runtime=join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(existsSync(runtime)?runtime:'playwright')
const dest=fileURLToPath(new URL('../.local/verification/wizard/',import.meta.url))
mkdirSync(dest,{recursive:true})
const browser=await chromium.launch({channel:'msedge',headless:true})
const temp=mkdtempSync(join(tmpdir(),'oa-wizard-'))
try{
  for(const [width,mode] of [[1370,'compose'],[360,'coolify']]){
    const page=await browser.newPage({viewport:{width,height:950},offline:true})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('unexpected request')})
    const noOverflow=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await page.goto(new URL('../deploy/school-wizard.html',import.meta.url).href)
    await noOverflow()
    await page.check('input[value='+mode+']')
    const admin=page.locator('[name=admin]')
    assert.equal(await admin.isVisible(),mode==='compose')
    const code='zx0'+(width>500?1:2)
    for(const [k,v] of Object.entries({school:code,network:code+'-private',dbHost:'mysql.school.example'}))
      await page.fill('[name='+k+']',v)
    if(mode==='compose')await page.fill('[name=sha256]','a'.repeat(64))
    await page.screenshot({path:join(dest,mode+'.png'),fullPage:true})
    await page.click('#plan button')
    await page.waitForSelector('#save',{timeout:3000})
    const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save')])
    const plan=JSON.parse(readFileSync(await file.path(),'utf8'))
    const base=join(temp,code),path=join(base,'site.json')
    mkdirSync(base,{mode:0o700})
    writeFileSync(path,JSON.stringify(plan))
    await installation(['init','--plan',path,'--confirm',code])
    if(mode==='coolify')await installation(['prepare','--plan',path,'--confirm',code])
    const r=await installation(['check','--plan',path],{inspect:async()=>({checks:[{id:'test',label:'演练',status:'fail',detail:'模拟缺失'}]})})
    assert.equal(r.planHash,createHash('sha256').update(JSON.stringify(plan)).digest('hex'))
    if(mode==='compose'){
      assert.equal(await page.inputValue('#os'),'managed')
      await page.click('[data-go="2"]')
      await page.fill('#realname',"无效'")
      await page.click('#fastFinish')
      assert.match(await page.innerText('#error'),/姓名/)
      await page.fill('#realname','林老师')
      await page.check('[value=offline]')
      await page.click('#fastFinish')
      assert.match(await page.innerText('#install'),/school-linux.sh install .*new.tar --name '林老师' --offline --apply --confirm zx01/)
      await noOverflow()
      await page.click('section:last-of-type [data-go="2"]')
      await page.click('[data-go="1"]')
    }
    await page.selectOption('#os','windows')
    assert.match(await page.innerText('#init'),/D:\/smartoa\//)
    await noOverflow()
    await page.click('[data-go="2"]')
    const upload=report=>page.setInputFiles('#report',{name:'inspection-1.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(report))})
    await upload({...r,school:'different'})
    await page.waitForFunction(()=>document.querySelector('#summary').textContent.includes('报告无效'))
    await upload(r)
    await page.waitForSelector('#items .fail')
    assert.ok(await page.isHidden('#finish'))
    await noOverflow()
    const checks=['signature','settings','dryRun'].map(id=>({id,label:'<b>模拟</b>',status:'pass',detail:'模拟结果'}))
    await upload({...r,checks,ready:mode==='compose'})
    await page.waitForSelector('#finish',{timeout:3000})
    assert.equal(await page.locator('#items b').count(),0)
    await page.click('#finish')
    assert.equal((await page.innerText('#install')).includes('install --plan'),mode==='compose')
    await page.locator('#list input').first().check()
    assert.match(await page.innerText('#state'),/1 \/ 4/)
    await noOverflow()
    assert.deepEqual(errors,[])
    await page.close()
    console.log('PASS',mode,width,'offline plan, CLI, report binding, blocking, checklist')
  }
}finally{
  await browser.close()
  rmSync(temp,{recursive:true,force:true})
}

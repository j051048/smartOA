// Reuse the synthetic invoice layout and isolated, compiled-client browser transport in purchase-ui.mjs.
import {strict as assert} from 'node:assert'
import {existsSync,mkdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import path from 'node:path'

const require=createRequire(import.meta.url)
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(existsSync(runtime)?runtime:'playwright')
const out='.local/verification/travels'

export async function travelPilot({origin,call,sessions},today,tag,run){
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const base=new URL(origin).origin
  const browser=await chromium.launch({channel:'msedge',headless:true})
  const files={},errors=[]
  let active,idx=0
  mkdirSync(out,{recursive:true})
  try{
    const pdfPage=await browser.newPage()
    await pdfPage.route('**/*',r=>r.abort())
    async function pdf(title,lines){
      const name='trip-'+tag+'-'+(++idx)+'.pdf'
      const style='<meta charset="utf-8"><style>@page{size:1250px 1040px;margin:0}body{margin:45px 65px;font:30px/1.7 "Microsoft YaHei";color:#172631}h1{font-size:48px;text-align:center;border-bottom:2px solid #496376}footer{border-top:2px solid #496376;font-size:24px;margin-top:20px;padding-top:10px;color:#655b54}</style>'
      await pdfPage.setContent(style+'<h1>'+title+'</h1>'+lines.map(line=>'<div>'+line+'</div>').join('')+'<footer>校园差旅联调 · 合成数据 · 不作凭证　'+name+'</footer>')
      files[name]=await pdfPage.pdf({preferCSSPageSize:true})
      return name
    }
    const invoice=async amount=>{
      const no='27912'+String(idx).padStart(2,'0')+Date.now(),gross=(amount/100).toFixed(2)
      const name=await pdf('电子发票（普通发票）',[
        '发票号码：'+no,'开票日期：'+today,'购买方：星河实验学校','销售方：星河客运有限公司',
        '项目名称　 数量　 单价　　 金额　　 税率　 税额','往返车费　 2　　 '+(amount/200).toFixed(2)+'　 '+gross+'　 0%　　0.00',
        '合计 ￥'+gross+' ￥0.00','价税合计（小写）￥'+gross])
      return {name,no}
    }
    const receipt=(amount,ref,reason)=>pdf('差旅款项银行回单',[
      '业务类型：'+reason,'银行流水：'+ref,'日期：'+today,'金额：人民币 '+(amount/100).toFixed(2)+' 元'])
    async function open(user,mobile=false){
      const dist=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
      const p=await browser.newPage({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
        viewport:mobile?{width:393,height:895}:{width:1510,height:1020},deviceScaleFactor:mobile?1.5:1})
      active=p
      const token=sessions[user],identity=await call(user,'auth/me')
      p.setDefaultTimeout(13000)
      p.on('pageerror',()=>errors.push('script error '+user))
      if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
      await p.route('**/*',async route=>{
        const req=route.request(),target=new URL(req.url())
        if(target.origin!==base||target.password||target.username)return route.abort()
        if(!req.url().startsWith(origin)){
          const file=path.resolve(dist,target.pathname==='/'?'index.html':target.pathname.slice(1))
          return file.startsWith(dist+path.sep)&&existsSync(file)?route.fulfill({path:file}):route.abort()
        }
        const endpoint=target.pathname.slice('/api/v1/'.length)
        if(mobile&&endpoint==='auth/login')return route.fulfill({json:{token,user:identity}})
        const writes=user==='head'&&/^travels\/\d+\/actions$/.test(endpoint)||user==='teacher'&&mobile&&endpoint==='travels'
        if(req.method()!=='GET'&&!(req.method()==='POST'&&writes)){
          errors.push('unexpected write '+endpoint)
          return route.abort()
        }
        try{
          const response=await route.fetch({maxRedirects:0,timeout:12000})
          if(!response.ok())errors.push(response.status()+' '+endpoint)
          await route.fulfill({response})
        }catch{await route.abort().catch(()=>{})}
      })
      if(!mobile)await p.addInitScript(value=>sessionStorage.setItem('campus-office.v1.session',value),token)
      await p.goto(base+'/')
      if(mobile){
        await p.locator('input:visible').first().fill(identity.username)
        await p.locator('input:visible').last().fill('local-session')
        await p.getByText('登录',{exact:true}).last().tap()
        await p.tap('#desk-apps')
        await p.tap('#app-travels')
        await p.waitForSelector('#travel-new')
      }else{
        await p.click('#nav-travels')
        await p.waitForSelector('#travel-search')
      }
      return p
    }
    async function shot(p,name,selector){
      await p.locator(selector).first().scrollIntoViewIfNeeded()
      await p.waitForTimeout(360)
      await p.locator('.el-message:visible,uni-toast:visible').first().waitFor({state:'hidden'})
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflow')
      assert.equal(await p.locator('input[type="password"]:visible').count(),0)
      await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
    }
    async function show(p,r,mobile=false){
      if(!mobile)await p.fill('#travel-search',r.no)
      await p.click('#travel-row-'+r.id)
      await p.waitForSelector('#travel-detail')
    }
    const ui={
      async apply(form){
        const p=await open('teacher',true)
        await p.tap('#travel-new')
        const guide=p.locator('#travel-apply .field-guide')
        await guide.getByText('总额',{exact:false}).first().tap()
        await p.waitForFunction(()=>document.querySelector('#travel-amount').getBoundingClientRect().top<innerHeight)
        await p.fill('#travel-origin input',form.origin)
        await p.fill('#travel-destination input',form.destination)
        await p.fill('#travel-reason textarea',form.reason)
        await p.fill('#travel-amount input',(form.amountCents/100).toFixed(2))
        await p.fill('#travel-advance input',(form.advanceCents/100).toFixed(2))
        await p.tap('[data-project-code="'+form.projectCode+'"]')
        await shot(p,'phone-apply','#travel-amount')
        await p.tap('#travel-submit')
        const [res]=await Promise.all([
          p.waitForResponse(resp=>resp.url()===origin+'travels'&&resp.request().method()==='POST'),
          p.tap('.uni-modal__btn_primary')])
        assert.equal(res.status(),200)
        const body=res.request().postDataJSON(),row=await res.json()
        assert.deepEqual(body,{...form,requestId:body.requestId})
        await shot(p,'phone-held','#travel-detail')
        await p.close()
        return {body,row}
      },
      async approve(r){
        const p=await open('head')
        await show(p,r)
        await p.click('#travel-approve')
        await p.fill('#travel-note','已核实出差事由、行程及项目经费。')
        await shot(p,'web-department','#travel-note')
        const [res]=await Promise.all([
          p.waitForResponse(resp=>resp.url()===origin+'travels/'+r.id+'/actions'&&resp.request().method()==='POST'),
          p.click('#travel-submit')])
        assert.equal(res.status(),200)
        const body=res.request().postDataJSON(),row=await res.json()
        assert.equal(body.action,'approve')
        await p.close()
        return {body,row}
      },
      async claim(r){
        const p=await open('teacher',true)
        await show(p,r,true)
        await p.tap('#travel-claim')
        await shot(p,'phone-claim','#travel-claim-form')
        await p.close()
      },
      async finish(r){
        const p=await open('finance')
        await show(p,r)
        await shot(p,'web-posted','#travel-entries')
        await p.close()
        const finance=await open('finance')
        await finance.click('#travel-policy')
        await shot(finance,'web-policy','#travel-policy-form')
        await finance.close()
        const phone=await open('teacher',true)
        await show(phone,r,true)
        await shot(phone,'phone-closed','#travel-detail')
        await phone.close()
      }
    }
    await run({files,invoice,receipt,ui:process.argv.includes('--ui')?ui:null})
    assert.deepEqual(errors,[])
  }catch(error){
    if(active&&!active.isClosed())await active.screenshot({path:out+'/failure.png'}).catch(()=>{})
    throw error
  }finally{await browser.close()}
}

// Built clients only. All API calls use the same isolated 18080 service as purchase-check.mjs.
import {strict as assert} from 'node:assert'
import {existsSync,mkdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import path from 'node:path'
const require=createRequire(import.meta.url)
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(existsSync(runtime)?runtime:'playwright')
const out='.local/verification/purchases'

// Generate only synthetic local documents, using the finance-check and contract-check layouts.
export async function fixtures(date,paid,split=false){
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try{
    const page=await browser.newPage()
    await page.route('**/*',r=>r.abort())
    const invoiceNo='2791000'+Date.now(),tag=invoiceNo.slice(-10)
    const stock=split==='stock'
    const school='星河实验学校',seller='星河设备有限公司',item=stock?'隔热保温垫':'保温展示台'
    const unit=(paid/200).toFixed(2),total=(paid/100).toFixed(2)
    const files={},receipts=[]
    const pdf=async (name,title,lines)=>{
      const style='<meta charset="utf-8"><style>@page{size:1250px 1040px;margin:0}body{margin:45px 65px;font:30px/1.7 "Microsoft YaHei";color:#172631}h1{font-size:48px;text-align:center;border-bottom:2px solid #496376}footer{border-top:2px solid #496376;font-size:24px;margin-top:20px;padding-top:10px;color:#655b54}</style>'
      await page.setContent(style+'<h1>'+title+'</h1>'+lines.map(line=>'<div>'+line+'</div>').join('')+'<footer>校园采购联调 · 合成数据 · 不作凭证　'+tag+'</footer>')
      files[name]=await page.pdf({preferCSSPageSize:true})
    }
    await pdf('contract.pdf',item+'采购合同',[
      '甲方：'+school,'乙方：'+seller,'签订日期：'+date,'合同总金额：人民币 2,000.00 元。',
      '乙方分两批提供展示设备，按实际验收金额支付。','双方按各自过错承担违约责任。','乙方对设备故障造成的损失承担责任。',
      '甲方在验收合格后30日内支付全部合同款。','质保期为24个月。争议由甲方所在地人民法院管辖。'])
    for(const i of [0,1]){
      const batchNo='PC-'+tag+'-'+(i+1)
      const items=stock?item+' · 10 米 × 100 元':item+' · 不锈钢 1 台 × '+unit+' 元'
      receipts.push({batchNo,items,amountCents:paid/2,date})
      await pdf('receipt-'+i+'.pdf','物资签收单',[
        '单据编号：'+batchNo,'签收日期：'+date,'收货单位：'+school,'供货单位：'+seller,
        '品名　　　 数量　　 单价　　　 金额',item+(stock?'　　 10　　　 100.00':'　　 1　　　 '+unit)+'　　 '+unit,
        '合计金额：'+unit+'元','签收人：测试经办人'])
    }
    files['revised.pdf']=files['receipt-0.pdf']
    if(stock){
      const bills={}
      for(const [name,amount] of Object.entries({first:1000,credit:-250,second:1250,exchange:-1250,replacement:1250,
        positive:100,full:1000,reversed:-1000})){
        const number='27911'+String(Object.keys(bills).length).padStart(2,'0')+invoiceNo.slice(7)
        bills[name]={invoiceNo:number,amountCents:Math.abs(amount)*100}
        const gross=amount.toFixed(2)
        await pdf(name+'.pdf',amount<0?'电子发票（红字）':'电子发票（普通发票）',[
          '发票号码：'+number,'开票日期：'+date,'购买方：'+school,'销售方：'+seller,
          '项目名称　 数量　 单价　　 金额　　 税率　 税额',item+'　  '+amount/100+'　　 100.00　 '+gross+'　 0%　　0.00',
          '合计 ￥'+gross+' ￥0.00','价税合计（小写）￥'+gross])
      }
      const references={}
      for(const amount of [75000,125000]){
        references[amount]='TEST-'+tag+'-'+amount
        await pdf('bank-'+amount+'.pdf','合成银行回单',['付款单位：'+school,'收款单位：'+seller,
          '银行流水：'+references[amount],'付款日：'+date,'人民币：'+(amount/100).toFixed(2)+' 元'])
      }
      return {receipts,files,bills,references}
    }
    await pdf('invoice.pdf','电子发票（普通发票）',[
      '发票号码：'+invoiceNo,'开票日期：'+date,'购买方：'+school,'销售方：'+seller,
      '项目名称　 数量　 单价　　 金额　　 税率　 税额',item+'　  2　　 '+unit+'　 '+total+'　 0%　　0.00',
      '合计 ￥'+total+' ￥0.00','价税合计（小写）￥'+total])
    const parts=[]
    if(split)for(const i of [0,1]){
      const number='279100'+(1+i)+invoiceNo.slice(7)
      parts.push(number)
      await pdf('part-'+i+'.pdf','电子发票（普通发票）',[
        '发票号码：'+number,'开票日期：'+date,'购买方：'+school,'销售方：'+seller,
        '项目名称　 数量　 单价　　 金额　　 税率　 税额',item+'　  1　　 '+unit+'　 '+unit+'　 0%　　0.00',
        '合计 ￥'+unit+' ￥0.00','价税合计（小写）￥'+unit])
    }
    return {invoiceNo,receipts,files,parts}
  }finally{await browser.close()}
}

export async function verifyUi({origin,call,people,sessions,budget,balance,check,ready,review,approve,ledger,approach,sample,board},stock){
  const source=stock?.source??await fixtures(board.today,200000)
  const apply=approach('第一食堂保温展示台采购')
  const base=await balance()
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const url=new URL(origin).origin,errors=[]
  const browser=await chromium.launch({channel:'msedge',headless:true})
  let stage='launch',active
  mkdirSync(out,{recursive:true})
  async function open(user,page='purchases',mobile=false){
    const dist=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
    const p=await browser.newPage({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
      viewport:mobile?{width:393,height:895}:{width:1510,height:1020},deviceScaleFactor:mobile?1.5:1})
    active=p
    const token=sessions[user],identity=await call(user,'auth/me')
    assert.equal(people[user],identity.id)
    p.setDefaultTimeout(13000)
    p.on('pageerror',()=>errors.push('script error '+user))
    p.on('response',r=>{if(r.url().startsWith(origin)&&r.status()>=400)errors.push(r.status()+' '+new URL(r.url()).pathname)})
    if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
    await p.route('**/*',async route=>{
      const req=route.request(),target=new URL(req.url())
      if(target.origin!==url||target.password||target.username)return route.abort()
      if(req.url().startsWith(origin)){
        const endpoint=target.pathname.slice('/api/v1/'.length)
        if(mobile&&endpoint==='auth/login')return route.fulfill({json:{token,user:identity}})
        if(req.method()!=='GET'&&!(req.method()==='POST'&&/^(?:attachments|purchases(?:\/\d+\/actions)?|claims\/\d+\/(?:decisions|contracts\/\d+\/review)|material-previews|reimbursements\/precheck)$/.test(endpoint))){
          errors.push('unexpected write '+endpoint)
          return route.abort()
        }
        try{
          const response=await route.fetch({maxRedirects:0,timeout:12000})
          return await route.fulfill({response})
        }catch{return route.abort().catch(()=>{})}
      }
      const file=path.resolve(dist,target.pathname==='/'?'index.html':target.pathname.slice(1))
      return file.startsWith(dist+path.sep)&&existsSync(file)?route.fulfill({path:file}):route.abort()
    })
    if(!mobile)await p.addInitScript(value=>sessionStorage.setItem('campus-office.v1.session',value),token)
    await p.goto(url+'/')
    if(mobile){
      await p.locator('input:visible').first().fill(identity.username)
      await p.locator('input:visible').last().fill('local-session')
      await p.getByText('登录',{exact:true}).last().tap()

      await p.tap('#desk-apps')
      await p.tap('#app-purchases')
      await p.waitForSelector('#purchase-new')
    }else{
      // The streamlined teacher workspace exposes purchasing through All Apps only.
      if(user==='teacher'&&page==='purchases'){
        await p.click('#desk-apps')
        await p.click('#app-purchases')
      }else await p.click('#nav-'+page)
      if(page==='purchases')await p.waitForSelector('#purchase-search')
    }
    return p
  }
  async function photo(p,name,selector){
    if(selector)await p.locator(selector).first().evaluate(elem=>elem.scrollIntoView({block:'center'}))
    await p.waitForTimeout(450)
    await p.locator('.el-message:visible,uni-toast:visible').first().waitFor({state:'hidden'})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflow')
    assert.equal(await p.locator('input[type="password"]:visible').count(),0)
    await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  }
  async function post(p,endpoint,action){
    const [response]=await Promise.all([p.waitForResponse(r=>r.request().method()==='POST'&&r.url()===origin+endpoint),action()])
    assert.equal(response.status(),200,endpoint+' HTTP '+response.status())
    return response.json()
  }


  async function detail(user,r){
    const p=await open(user)
    await p.click('#purchase-tab-food')
    await p.fill('#purchase-search',r.no)
    await p.click('[data-purchase-id="'+r.id+'"]')
    await p.waitForSelector('#purchase-detail')
    return p
  }
  async function step(user,r,action,note,options={}){
    stage=user+' '+action
    const p=await detail(user,r)
    await p.click('#purchase-'+action+(options.id?'-'+options.id:''))
    if(options.delivery){
      const d=options.delivery
      await p.fill('#purchase-batch-no',d.batchNo)
      await p.fill('#purchase-date',d.date)
      await p.fill('#purchase-items',d.items)
      await p.fill('#purchase-amount',(d.amountCents/100).toFixed(2))
    }
    if(options.bill){
      for(const id of options.bill)await p.locator('#purchase-check-'+id).check()
      await p.fill('#purchase-invoice-no',options.invoiceNo??source.invoiceNo)
    }
    if(options.form)await options.form(p)
    if(options.name)await p.setInputFiles('#purchase-file',{name:options.name,mimeType:'application/pdf',buffer:source.files[options.name]})
    await p.fill('#purchase-note',note)
    if(options.shot)await photo(p,'web-'+options.shot,options.focus??(options.bill?'#purchase-invoice-no':'#purchase-note'))
    const updated=await post(p,'purchases/'+r.id+'/actions',()=>p.click('#purchase-save'))
    assert.ok(updated.version>r.version)
    await p.close()
    return updated
  }
  async function decision(user,c){
    stage='approval '+user
    const p=await open(user,'pending')
    await p.fill('#claim-search',c.claimNo)
    await p.click('tr[data-claim-id="'+c.id+'"] .claim-open')
    await p.waitForSelector('#opinion')
    assert.ok((await p.innerText('#claim-budget')).includes(budget.projectCode))
    if(user==='finance'){
      const doc=await review(c.id)
      const box=p.locator('#contract-review[data-status="ready"]')
      await box.waitFor({timeout:45000})
      for(const f of doc.analysis.findings){
        const card=box.locator('.contract-risk[data-code="'+f.code+'"]')
        await card.locator('.contract-choice').selectOption('confirmed')
        await card.locator('.contract-note').fill('对照合同原文和已验收批次核实。')
      }
      await p.fill('#contract-summary','已逐项核实双方主体、履约条件以及约定金额。')
      await p.click('#contract-complete')
      const result=await post(p,'claims/'+c.id+'/contracts/'+doc.id+'/review',()=>
        p.locator('.el-message-box').getByRole('button',{name:'确认完成',exact:true}).click())
      assert.ok(result.complete)
      await box.locator('.record').first().waitFor()
      await photo(p,'web-contract-review','#contract-review')
    }
    await p.fill('#opinion','核对采购合同、两批到货验收及合并发票，同意本次报账。')
    if(user==='principal')await photo(p,'web-approval','#opinion')
    await p.click('#approve')
    const next=await post(p,'claims/'+c.id+'/decisions',()=>
      p.locator('.el-message-box').getByRole('button',{name:'确认同意',exact:true}).click())
    assert.equal(next.budget.state,user==='principal'?'spent':'held')
    await p.close()
    return next
  }
  try{
    if(stock){
      await stock.run({open,photo,step,detail})
      assert.deepEqual(errors,[])
      return
    }
    stage='H5 application'
    const m=await open('teacher','purchases',true)
    await m.tap('#purchase-new')
    await m.tap('#purchase-hall-1')
    await m.fill('#purchase-title input',apply.title)
    await m.fill('#purchase-supplier input',apply.supplier)
    await m.fill('#purchase-amount input','2000.00')
    await m.fill('#purchase-note textarea',apply.reason)
    await m.tap('[data-project-code="'+budget.projectCode+'"]')
    await photo(m,'mobile-apply','#purchase-amount')
    let r=await post(m,'purchases',async()=>{
      await m.tap('#purchase-submit')
      await m.tap('.uni-modal__btn_primary')
    })
    assert.equal(r.hallId,1)
    assert.equal(r.state,'pending')
    assert.equal(r.amountCents,200000)
    await check(base,200000)
    await m.waitForSelector('#purchase-summary[data-purchase-id="'+r.id+'"]')
    await photo(m,'mobile-held')
    await m.close()
    console.log('PASS H5 application at first dining hall and project pre-authorization',r.no)
    r=await step('head',r,'approve','确认采购数量和供应商，同意按两批交货。',{shot:'approve'})
    r=await step('teacher',r,'contract','上传双方签订的采购合同，请核实。',{name:'contract.pdf'})
    r=await ready(r,'contract')
    r=await step('finance',r,'pass','已核对合同双方、付款条件和质保条款，同意执行。',{shot:'contract'})
    assert.equal(r.state,'active')
    const ids=[]
    for(const [i,d] of source.receipts.entries()){
      r=await step('teacher',r,'deliver','设备到货，请核实数量及外观。',{delivery:d,name:'receipt-'+i+'.pdf',shot:i?'delivery':''})
      const id=r.batches.find(b=>b.batchNo===d.batchNo).id
      r=await step('head',r,'accept','按单逐件验收，数量和规格一致。',{id,shot:i?'accept':''})
      ids.push(id)
    }
    assert.equal(r.acceptedCents,200000)
    await check(base,200000)
    r=await step('teacher',r,'invoice','两批签收单合并开具一张发票，金额一致。',{bill:ids,name:'invoice.pdf',shot:'match'})
    r=await ready(r,'invoice')
    const invoice=()=>r.invoices.find(v=>v.invoiceNo===source.invoiceNo)
    const id=invoice().id
    r=await step('finance',r,'verify','发票号码、销售方及价税合计与批次一致。',{id,shot:'verify'})
    r=await step('teacher',r,'claim','已核实两批验收记录，现提交合并报账。',{id,shot:'claim'})
    await check(base,200000)
    assert.equal(invoice().state,'claimed')
    console.log('PASS Web purchase approval, contract review, acceptance, two batches and one invoice',r.no,source.invoiceNo,invoice().claimNo)
    let c=await call('teacher','claims/'+invoice().claimId)
    assert.equal(c.attachments.length,4)
    for(const user of ['head','finance','leader','principal'])c=await decision(user,c)
    assert.equal(c.state,'archived')
    await check(base,0,200000)
    await ledger(c)
    r=await call('teacher','purchases/'+r.id)
    assert.equal(r.state,'closed')
    assert.equal(invoice().archiveNo,c.archiveNo)
    assert.ok(r.batches.every(b=>b.state==='settled'))
    stage='Web budget ledger'
    const funds=await open('finance','budgets')
    await funds.waitForSelector('#budget-summary')
    await funds.click('#budget-ledger')
    await funds.fill('#ledger-q',c.claimNo)
    await funds.click('#ledger-search')
    await funds.locator('#ledger-table tbody tr').filter({hasText:c.claimNo}).nth(1).waitFor()
    await photo(funds,'web-ledger','#ledger-table')
    await funds.close()
    stage='Web purchase settlement'
    const done=await detail('teacher',r)
    await photo(done,'web-settled','#purchase-detail')
    await done.close()
    stage='H5 final archive'
    const phone=await open('teacher','purchases',true)
    await phone.fill('#purchase-search input',r.no)
    await phone.tap('#purchase-row-'+r.id)
    await phone.waitForSelector('#purchase-summary[data-purchase-id="'+r.id+'"]')
    const link='#purchase-claim-detail-'+id
    await phone.waitForSelector(link)
    await photo(phone,'mobile-settled',link)
    assert.ok((await phone.innerText('body')).includes(c.archiveNo))
    await phone.close()
    assert.deepEqual(errors,[])
    console.log('PASS Web independent contract review, four approvals, one project debit, mobile closure',r.no,c.claimNo,c.archiveNo)
  }catch(error){
    if(active&&!active.isClosed()&&!await active.locator('input[type="password"]:visible').count())
      await active.screenshot({path:out+'/failure.png'}).catch(()=>{})
    console.error('Purchase UI step',stage,errors)
    throw error
  }finally{await browser.close()}
}

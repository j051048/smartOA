import test from 'node:test'
import assert from 'node:assert/strict'
import { decisionRows, returnHints, reviewShortcut } from '../src/review-tools.ts'
import { correctionItems, returnOpinion } from '../../shared/correction-items.ts'

const leader={id:12,enabled:true,roles:['school_leader']}
const now=Date.parse('2026-12-12T08:00:00+08:00')
const claim=(id,patch={})=>({id,stage:4,revision:2,state:'in_review',submitterId:7,canDecide:true,
  amountCents:1000000,createdAt:'2026-12-10T08:00:00+08:00',...patch})
const brief={id:1,revision:2,overLimit:1}
const held={state:'held',amountCents:1000000,availableAfterCents:3000000}
const rows=(items,briefs={1:brief},user=leader)=>decisionRows(user,items,briefs,1000000,48,now)

test('领导本页决策提醒仅覆盖本人待审，金额及时长按边界值计算，占用以当时的项目可用额度为分母',()=>{
  const items=[claim(2,{createdAt:new Date(now).toISOString()}),claim(1,{budget:held}),claim(1),
    claim(3,{submitterId:12}),claim(4,{stage:2}),claim(5,{canDecide:false}),claim(6,{state:'archived'})]
  const result=rows(items)
  assert.deepEqual(result.map(r=>r.claim.id),[1,2])
  const [first,second]=result
  assert.equal(first.waited,48)
  assert.ok(first.large && first.delayed && first.alert)
  assert.equal(first.percent,'25.0%')
  assert.equal(second.percent,'')
  assert.equal(second.waited,0)
  assert.deepEqual(rows(items,{}, {...leader,enabled:false}),[])
  assert.deepEqual(rows([claim(3,{stage:2})],{}, {...leader,roles:['finance']}),[])
})

test('错单、旧摘要、未知时间和已释放预算不推断异常或占用比例',()=>{
  for(const b of [{...brief,id:42},{...brief,revision:1}]){
    const [r]=rows([claim(1,{createdAt:'?',amountCents:999999,budget:{...held,state:'released'}})],{1:b})
    assert.equal(r.alert,false)
    assert.equal(r.waited,null)
    assert.equal(r.large,false)
    assert.equal(r.delayed,false)
    assert.equal(r.percent,'')
  }
  const [r]=decisionRows(leader,[claim(1)],{},0,0,now)
  assert.equal(r.large||r.delayed,false)
})

const files=[{id:6,name:'合同.pdf'},{id:8,name:'发票.pdf'}]
const point={page:2,line:8,box:[.2,.2,.4,.4]}
const item={code:'unit_price_at_or_above_limit',attachmentId:8,page:2,message:'第 1 项「投影幕」单价 1000 元，达到或超过 1000 元。'}
const bill={id:8,state:'ready',lines:[{...point,name:'投影幕',unitPriceCents:100000}],evidence:[]}
const result={status:'warning',thresholdBasis:'unit_price',thresholdCents:100000,documents:[bill],issues:[item]}
test('财务补正模板沿用教师端同一套材料、页行定位，忽略重复或与当前明细不匹配的原文',()=>{
  const hints=returnHints(files,{...result,issues:[item,item]})
  assert.equal(hints.length,1)
  const opinion=returnOpinion(hints,'')
  const [parsed]=correctionItems({revision:1,state:'rejected',records:[{revision:1,decision:'rejected',opinion}],attachments:files})
  assert.equal(parsed.attachmentId,8)
  assert.equal(parsed.page,2)
  assert.equal(parsed.line,8)
  assert.match(parsed.text,/单价/)
  assert.deepEqual(returnHints(files.slice(0,1),result),[])
  for(const patch of [{page:1},{message:item.message.replace('投影幕','音箱')},{attachmentId:99}]){
    assert.deepEqual(returnHints(files,{...result,issues:[{...item,...patch}]}),[])
  }
  assert.deepEqual(returnHints(files,{...result,status:'running'}),[])
})

test('票号位置不唯一时只关联附件，未识别完的合同不生成模板',()=>{
  const issue={code:'duplicate_invoice',attachmentId:8}
  const evidence={...point,field:'发票号码'}
  const hints=points=>returnHints(files,{...result,issues:[issue],documents:[{...bill,lines:[],evidence:points}]})[0]
  assert.equal(hints([evidence]).position.line,8)
  assert.equal(hints([evidence,{...evidence,line:9}]).position,undefined)
  assert.equal(hints([]).file,2)
  const contract={id:6,state:'ready',analysis:{findings:[{code:'acceptance',title:'验收',level:'high',evidence:[point]}]}}
  assert.equal(returnHints(files,undefined,{documents:[contract]})[0].file,1)
  assert.deepEqual(returnHints(files,undefined,{documents:[{...contract,state:'running'}]}),[])
  const review={decisions:[{code:'acceptance',decision:'dismissed'}]}
  assert.deepEqual(returnHints(files,undefined,{documents:[{...contract,review}]}),[])
})

test('专业审核快捷键只读导航，回车、组合输入、系统按键和长按均不能签署或切单',()=>{
  const event={altKey:true,key:'ArrowDown'}
  for(const [key,action] of Object.entries({ArrowDown:'next',ArrowUp:'previous','[':'previousRisk',']':'nextRisk',o:'original',O:'original'}))
    assert.equal(reviewShortcut({...event,key}),action)
  for(const patch of [{altKey:false},{repeat:true},{isComposing:true},{defaultPrevented:true},{ctrlKey:true},
    {metaKey:true},{shiftKey:true},{key:'Enter'},{key:'a'},{key:'Escape'}])
    assert.equal(reviewShortcut({...event,...patch}),undefined)
})

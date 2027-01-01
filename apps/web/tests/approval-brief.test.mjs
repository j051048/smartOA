import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canConfirmLowRisk, contractBanner, signals, voucherBanner, money, lineAlert, quickEligible, lastOpinion } from '../../shared/approval-brief.ts'

const ok = { formal:true, receipts:1, contracts:1, thresholdBasis:'line_amount', thresholdCents:100000 }
const lights = object => Object.fromEntries(signals({...ok,...object}).map(v=>[v.key,v.tone]))
test('单价与行合计独立，达到阈值提示，金额按分展示',()=>{
  const row = {unitPriceCents:60000,amountCents:120000}
  assert.ok(lineAlert(row,ok))
  assert.equal(lineAlert(row,{...ok,thresholdBasis:'unit_price'}),false)
  assert.ok(lineAlert({amountCents:100000},ok))
  assert.equal(lineAlert({amountCents:99999},ok),false)
  assert.equal(money(123456789),'¥1,234,567.89')
})
test('识别缺项和部分超标同时可见',()=>{
  assert.match(voucherBanner([],ok),/人工核对/)
  assert.match(voucherBanner([{amountCents:100000},{amountCents:null}],ok),/1 项预警.*行合计.*有缺失值/)
  assert.equal(lights({incompleteReceipts:1}).voucher,'gray')
  assert.equal(lights({pendingChecks:1,pendingReceipts:1}).voucher,'amber')
  assert.equal(lights({pendingChecks:1,pendingReceipts:0}).voucher,'green')
  assert.equal(lights({pendingChecks:1,pendingReceipts:0}).clearance,'amber')
  assert.equal(lights({receipts:0}).voucher,'gray')
})
test('快捷确认仅适用于尚未填写的低风险项',()=>{
  const blank={decision:'',note:''}
  assert.ok(canConfirmLowRisk({level:'low'},blank))
  for(const level of ['medium','high','manual','unknown'])assert.ok(!canConfirmLowRisk({level},blank))
  assert.ok(!canConfirmLowRisk({level:'low'},{...blank,note:'需核实'}))
  assert.ok(!canConfirmLowRisk({level:'low'},{...blank,decision:'corrected'}))
  assert.ok(!canConfirmLowRisk({level:'low'}))
})
test('风险横幅优先保留最高级别，缺结果时请人工核对',()=>{
  assert.equal(contractBanner([]).tone,'manual')
  assert.equal(contractBanner([{level:'medium',title:'甲'}]).tone,'medium')
  assert.equal(contractBanner([{level:'low',title:'乙'}]).tone,'low')
  const report=contractBanner([{level:'medium',title:'甲'},{level:'manual'},{level:'high',title:'乙'}])
  assert.match(report.text,/高风险.*2 项.*乙.*另有待核项/)
})
test('复核后保留初筛的不确定性与风险等级，待复核份数独立显示',()=>{
  const manual={level:'manual',title:'付款'}
  const mixed=[manual,{level:'high',title:'验收'}]
  assert.match(contractBanner([manual]).text,/待人工核对/)
  assert.match(contractBanner([manual],true).text,/初筛未判定.*已复核/)
  const banner=contractBanner(mixed,true)
  assert.equal(banner.tone,'high')
  assert.match(banner.text,/初筛.*高风险.*验收.*未判定.*已复核/)
  const contract=extra=>signals({...ok,manual:1,contractsPending:0,...extra}).find(row=>row.key==='contract')
  assert.equal(contract({}).tone,'amber')
  assert.match(contract({}).text,/初筛未判定.*已复核/)
  assert.equal(contract({high:1}).tone,'red')
  assert.match(contract({high:1}).text,/初筛.*高风险 1.*已复核/)
  assert.match(contract({contracts:2,contractsPending:1}).text,/待核 1 份/)
  assert.equal(lights({manual:1,late:true}).clearance,'red')
})
test('红灯优先，迟到结果和未复核合同不能显示已通过',()=>{
  const cards=signals({...ok,late:true,contractsPending:1})
  assert.equal(cards[0].key,'clearance')
  assert.equal(cards[0].tone,'red')
  assert.equal(cards[1].key,'contract')
  assert.equal(cards[1].tone,'amber')
  assert.equal(lights({high:1}).contract,'red')
  assert.equal(lights({waiting:true}).joint,'gray')
})
test('仅制度已发布且无需核对的摘要支持连续审批',()=>{
  assert.ok(quickEligible(ok))
  assert.equal(quickEligible({...ok,formal:false}),false)
  for(const key of ['waiting','late','pendingChecks','materialGaps','discrepancies','needsVerification','high','medium','manual','contractsPending','pendingReceipts','incompleteReceipts','overLimit'])
    assert.equal(quickEligible({...ok,[key]:1}),false,key)
})
test('补件重提过滤上个版本的意见，不改写审批记录顺序',()=>{
  const records=[{revision:1,stage:3},{revision:2,stage:1},{revision:2,stage:2}]
  assert.equal(lastOpinion({records,revision:2}),records[2])
  assert.equal(lastOpinion({records,revision:3}),undefined)
  assert.equal(records[0].stage,3)
})

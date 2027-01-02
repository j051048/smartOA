import {test} from 'node:test'
import assert from 'node:assert/strict'
import {preflightRows,fullRoute} from '../src/onboarding-preflight.ts'

const now=Date.UTC(2027,0,5)
const live={state:'live',checkedAt:now-5000,backupAt:now-10000,restoreAt:now-9000,alerts:[]}
const report={
  year:2027,formal:true,policyVersion:7,confirmed:5,bands:5,requiredStages:[1,2,3,4],
  ranges:['procurement','repair','rental','service','travel'].map(category=>({category,confirmed:true})),
  budgetEnabled:true,budgetRequired:true,budgetPublished:true,foodEnabled:true,halls:2,
  preflight:{
    modules:{version:3,food:true,budgets:true,purchases:false,meals:false},
    financeStaff:2,paymentMode:'strict',defaultCashier:'unset',travelPublished:true,
    hallsMissing:{inspect:0,review:0,fix:0,lead:0},wechat:true,todoTemplate:true,progressTemplate:true,
    ai:'company',aiScenes:4,
  },
}
const unit={name:'教务处',teachers:2,projects:3,fundedProjects:2,ready:true,
  coverage:{total:10,eligible:2,passed:10,warnings:[],conflicts:[]}}
function rows(r=report,u=unit,d=live) {
  return Object.fromEntries(preflightRows(r,u,d,now).map(item=>[item.key,item]))
}
test('以已发布模块和当前部门为准，配置齐全仍需微信和模型实测',()=>{
  const all=rows()
  assert.match(all.modules.detail,/V3 .*预算管理、校园食安/)
  assert.doesNotMatch(all.modules.detail,/陪餐|采购/)
  for(const key of ['staff','route','policy','budget','food','payment','travel','backup']) assert.equal(all[key].state,'ready',key)
  assert.equal(all.wechat.state,'verify')
  assert.equal(all.ai.state,'verify')
  assert.match(all.ai.detail,/4 \/ 4.*未发起模型调用/)
  assert.equal(all.budget.target,undefined)
  assert.equal(all.budget.owner,'财务人员')
  assert.equal(all.payment.target,'paymentPolicy')
})
test('旧版返回仍保留四级和制度明细，专项检查与过期巡检均待核验',()=>{
  const old=rows({...report,preflight:undefined},unit,{...live,checkedAt:now-180000})
  assert.equal(old.modules.state,'verify')
  assert.equal(old.legacy.state,'verify')
  assert.equal(old.payment,undefined)
  assert.equal(old.backup.state,'verify')
  assert.equal(old.route.state,'ready')
  assert.equal(old.policy.state,'ready')
})
test('无可用教师、审批中断、五类制度漏档与未发布预算分别提示',()=>{
  const r=structuredClone(report),u=structuredClone(unit)
  u.teachers=0
  u.ready=false
  u.coverage.total=u.coverage.passed=u.coverage.eligible=0
  r.ranges.pop()
  r.budgetPublished=false
  const empty=rows(r,u)
  assert.equal(empty.staff.state,'block')
  assert.equal(empty.route.state,'verify')
  assert.equal(empty.policy.state,'review')
  assert.match(empty.policy.detail,/差旅/)
  assert.equal(empty.budget.state,'block')
  r.formal=false
  u.teachers=2
  u.coverage.total=10
  assert.equal(rows(r,u).policy.state,'block')
  assert.equal(rows(r,u).route.state,'block')
  assert.equal(fullRoute({...report,requiredStages:[1,2]},unit),false)
  assert.equal(fullRoute(report,{...unit,coverage:{...unit.coverage,conflicts:['短链']}}),false)
})
test('试办要求同一分档同时满足路线、核定、经费，预算入口关闭后既有约束仍生效',()=>{
  const u={...unit,ready:false,coverage:{...unit.coverage,eligible:0,passed:5}}
  assert.equal(rows(report,u).eligibility.state,'block')
  assert.equal(rows(report,{...u,fundedProjects:0}).budget.state,'block')
  const r={...report,budgetEnabled:false,preflight:{...report.preflight,modules:{...report.preflight.modules,budgets:false}}}
  assert.equal(rows(r).budget.target,'modules')
  assert.match(rows(r).budget.detail,/既有约束/)
  assert.equal(rows(r).payment.state,'off')
  assert.equal(rows({...r,budgetRequired:false}).budget.state,'off')
})
test('独立出纳不足、默认出纳或代理冲突均不阻止普通试办，按责任岗位定位',()=>{
  const r=structuredClone(report),u=structuredClone(unit)
  r.preflight.financeStaff=1
  assert.equal(rows(r,u).payment.target,'users')
  assert.equal(rows(r,u).payment.state,'review')
  r.preflight.financeStaff=2
  r.preflight.paymentMode='simple'
  assert.match(rows(r,u).payment.detail,/重新指定/)
  r.preflight.defaultCashier='active'
  u.coverage.warnings=[{area:'简易派单',owners:[1]},{area:'简易派单',owners:[1]}]
  assert.match(rows(r,u).payment.detail,/1 名经办教师的部分路线/)
  u.coverage.warnings.push({area:'付款',owners:[2]})
  const all=rows(r,u)
  assert.equal(all.payment.target,'approvals')
  assert.ok(Object.values(all).every(row=>row.state!=='block'))
  assert.equal(u.ready,true)
})
test('差旅、食安、微信模板和授权缺项仅提示专项处理',()=>{
  const r=structuredClone(report)
  r.preflight.travelPublished=false
  r.preflight.hallsMissing.fix=1
  r.preflight.progressTemplate=false
  r.preflight.ai='unlicensed'
  const all=rows(r)
  for(const key of ['travel','food','wechat','ai']) assert.equal(all[key].state,'review')
  assert.equal(all.travel.owner,'财务人员')
  assert.equal(all.food.target,'meals')
  assert.match(all.food.detail,/食堂负责人缺岗 1 间/)
  assert.equal(all.ai.target,'billing')
  assert.match(all.wechat.detail,/进度通知/)
  assert.equal(rows({...r,foodEnabled:false}).food.state,'off')
  assert.equal(rows({...r,halls:0}).food.target,'modules')
})
test('恢复证据缺失与副本异常单列，巡检无效不能推断备份成功',()=>{
  for(const [patch,state] of [[{state:'missing'},'verify'],[{backupAt:0},'review'],[{restoreAt:0},'verify'],
    [{alerts:['backup_failed']},'review'],[{alerts:['replica_unavailable']},'review'],[{alerts:['disk_low']},'ready']]){
    assert.equal(rows(report,unit,{...live,...patch}).backup.state,state)
  }
  assert.equal(preflightRows(report,unit).find(x=>x.key==='backup').state,'verify')
})

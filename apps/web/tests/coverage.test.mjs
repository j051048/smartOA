import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checks,coverageCsv} from '../src/coverage.ts'

const path={ruleId:1,stages:[1,2,3,4],original:['财务甲'],current:['代理乙'],problem:''}
const band={category:'procurement',fromCents:1,toCents:49,confirmed:true,ruleId:1,ruleName:'=危险公式'}
const unit={name:' @行政,部门',applicants:[{id:1,name:'教师甲',username:'a'},{id:2,name:'教师乙',username:'b'}],
  coverage:{spans:[band,{...band,fromCents:50,toCents:99,confirmed:false}],
    groups:[{owners:[1],path},{owners:[2],path:{...path,stages:[1,2],problem:'存在自审'}}],
    budgets:['partial','none'],warnings:[{owners:[2],area:'付款',message:'缺少出纳'}],conflicts:['历史短链']}}

test('全员分档按经办人展开，区分经费、制度、缺岗和代理',()=>{
  assert.equal(checks(unit,true).length,4)
  const rows=checks(unit,true,2)
  assert.equal(rows.length,2)
  assert.equal(rows[0].people,'教师乙（b）')
  assert.equal(rows[0].budget,'部分金额可用')
  assert.deepEqual(rows[1].issues,['存在自审','未走满四级','制度待核定','无可用经费'])
  assert.deepEqual(checks(unit,false,1)[1].issues,['制度待核定'])
})
test('导出全校检查表保留分币边界、岗位、代办差异并防止公式执行',()=>{
  const csv=coverageCsv([unit],true,{procurement:'采购'},[1,2])
  for(const field of ['0.01','0.49','0.50','0.99','代理乙','财务甲','缺少出纳','尚未锁定四级','历史短链','制度管理员、流程管理员、财务',"'=危险公式","' @行政,部门"])
    assert.ok(csv.includes(field),field)
})

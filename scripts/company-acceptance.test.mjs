import test from 'node:test'
import assert from 'node:assert/strict'
import {assess,checks,template,testCount} from './company-acceptance.mjs'

const source={commit:'a'.repeat(40),baseline:'b'.repeat(64),release:'1.0.0-rc.3',clean:true}
const ok=Object.fromEntries(checks.map(k=>[k,{ok:true}]))
const complete=()=>{
  const record={...template(source),schoolCode:'test_01',companySha256:'c'.repeat(64),schoolSha256:'d'.repeat(64)}
  Object.values(record.records).forEach((r,i)=>Object.assign(r,{ref:'REF_'+i,checkedAt:'2026-01-01T00:00:00.000Z'}))
  return record
}
test('仅离线通过仍待现场复核，缺少任一离线组或任一现场记录均阻断',()=>{
  const local=assess(source,ok)
  assert.ok(local.offline && !local.readyForHumanReview)
  const sample=complete()
  assert.ok(assess(source,ok,sample).readyForHumanReview)
  for(const key of checks){
    const partial={...ok}
    delete partial[key]
    assert.equal(assess(source,partial,sample).readyForHumanReview,false)
  }
  for(const key of Object.keys(sample.records)){
    const partial=complete()
    delete partial.records[key]
    assert.equal(assess(source,ok,partial).readyForHumanReview,false)
  }
})
test('验收索引拒绝版本漂移、脏工作区、重复编号、额外字段和未来时间，报告不回显输入',()=>{
  const row=complete()
  for(const field of ['commit','baseline','release','schoolCode','companySha256','schoolSha256']){
    assert.equal(assess(source,ok,{...row,[field]:'?'}).readyForHumanReview,false)
  }
  assert.equal(assess({...source,clean:false},ok,row).readyForHumanReview,false)
  for(const patch of [{ref:row.records.service.ref},{ref:'private/record'},{secret:'private'},{checkedAt:'2999-01-01T00:00:00.000Z'}]){
    const sample=complete()
    Object.assign(sample.records.ocr,patch)
    const result=assess(source,ok,sample)
    assert.equal(result.readyForHumanReview,false)
    assert.ok(!JSON.stringify(result).includes('private'))
  }
})
test('测试清单必须实际执行，无跳过、待办、失败或取消',()=>{
  const tap='# tests 5\n# pass 5\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  assert.equal(testCount(tap),5)
  for(const bad of ['',tap.replaceAll('5','0'),tap.replace('pass 5','pass 4'),
    ...['fail','skipped','cancelled','todo'].map(key=>tap.replace(key+' 0',key+' 1'))])
    assert.throws(()=>testCount(bad))
})

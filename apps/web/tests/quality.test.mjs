import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { availableScenes, className, countSamples, enabled, missed, pending, percent,
  publicationBlock, resultLabel, sceneFields, targets, unhandled, upgrades } from '../src/quality.ts'
import { actionLabel, evidenceLabel, facts, fields } from '../src/quality-labels.ts'
import { sceneNames } from '../src/model-center.ts'

const draft = {
  providers:[{slot:'default',model:'m1',enabled:true},{slot:'a',model:'m1',enabled:true}],
  routes:[{scene:'contract',slot:'default',enabled:true},{scene:'guide',slot:'a',enabled:false}],
}
const refs = [{scene:'contract',slot:'default',model:'m1'},{scene:'guide',slot:'default',model:'m1'}]
test('按曾启用的型号和连接判断升级，重新启用不能绕过回归',()=>{
  assert.deepEqual(upgrades(refs,draft),[])
  const changed=structuredClone(draft)
  changed.routes[1].enabled=true
  assert.deepEqual(upgrades(refs,changed),['guide'])
  changed.providers[0].model='m2'
  assert.deepEqual(upgrades(refs,changed),['contract','guide'])
  changed.providers[1].enabled=false
  assert.deepEqual(upgrades(refs,changed),['contract'])
  assert.deepEqual(upgrades([],changed),[])
})
test('预算、价格、名称和关闭场景不触发额外评测',()=>{
  const next=structuredClone(draft)
  next.monthlyCents=1000
  Object.assign(next.providers[0],{inputPrice:100,name:'新名称'})
  assert.deepEqual(upgrades(refs,next),[])
  next.routes[0].enabled=false
  next.providers[0].model='m2'
  assert.deepEqual(upgrades(refs,next),[])
})
test('对比只包含已授权且已启用的业务场景，跳过同连接相同型号',()=>{
  const config={...draft, slots:[{code:'default',configured:true,models:['m1','m2']},
    {code:'a',configured:false,models:['m1']}],routes:draft.routes.map(r=>({...r,permitted:true}))}
  assert.deepEqual(targets(config),[draft.providers[0]])
  assert.deepEqual(availableScenes(config,'default','m1'),[])
  assert.deepEqual(availableScenes(config,'default','m2'),['contract'])
  assert.deepEqual(availableScenes(config,'a','m1'),['contract'])
  config.routes[0].permitted=false
  assert.deepEqual(availableScenes(config,'default','m2'),[])
  assert.equal(sceneNames.evaluation,'质量评测')
})
test('待标注、已停用和其他场景的样本都不计入本轮调用',()=>{
  const manual={scene:'guide',expected:false,active:true,version:1}
  const review={scene:'guide',expected:null,active:false,version:1}
  const disabled={...review,version:2}
  assert.ok(pending(review) && !pending(disabled))
  assert.ok(enabled(manual) && !enabled(disabled))
  assert.equal(countSamples([review,manual,{...manual,scene:'voucher'},disabled],['guide']),1)
  assert.equal(className(false),'常规核对')
  assert.equal(className(null),'待标注')
})
test('逐例展示漏报和误报，失败与无输出不充当正确判断',()=>{
  const result={status:'OK',positive:true}
  const failed={status:'BUDGET',positive:null}
  assert.equal(resultLabel(result,false),'误报')
  assert.equal(resultLabel({...result,positive:false},true),'漏报')
  assert.equal(resultLabel(result,true),'正确')
  assert.equal(resultLabel(null,false),'—')
  assert.equal(resultLabel(failed,false),'未完成')
  assert.ok(missed({sample:{expected:false},candidate:result}))
  assert.ok(!missed({sample:{expected:false},candidate:failed}))
  assert.equal(percent(null),'—')
  assert.equal(percent(0),'0.0%')
  assert.equal(percent(33.33),'33.3%')
})
test('只有同版本同标准集的通过记录可发布，失败和退步均需处理',()=>{
  const run={upgrade:true,state:'PASSED',version:6,dataset:'d'}
  assert.equal(publicationBlock(run,6,'d'),'')
  for(const variant of [{upgrade:false},{state:'ALERT'},{state:'FAILED'},{state:'PUBLISHED'},{version:5},{dataset:'other'}]){
    assert.ok(publicationBlock({...run,...variant},6,'d'))
  }
  for(const state of ['ALERT','FAILED']){
    assert.ok(unhandled({...run,state,acknowledged:false}))
    assert.ok(!unhandled({...run,state,acknowledged:true}))
  }
})
test('评测页面覆盖网关证据、建议与人工标注选项的中文名称',()=>{
  for(const name of Object.values(sceneFields).flat())assert.ok(fields[name])
  for(const name of ['MISSING','UNCERTAIN','CONFLICT','REQUIRED','PENDING','WARNING','HIGH_RISK'])assert.ok(facts[name])
  const java=name=>readFileSync(new URL('../../api/src/main/java/cn/campus/office/ai/'+name+'.java',import.meta.url),'utf8')
  const codes=java('OpenAiCampusProvider').match(/CODES = Set.of\("""([\s\S]*?)"""/)[1].trim().split(/\s+/)
  const options=java('CampusAiProvider').match(/enum Advice\s*\{([^}]+)\}/)[1].trim().split(/,\s*/)
  for(const code of codes)assert.notEqual(evidenceLabel([code]),code)
  for(const option of options)assert.notEqual(actionLabel(option),option)
})

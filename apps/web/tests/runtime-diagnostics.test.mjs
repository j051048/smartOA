import test from 'node:test'
import assert from 'node:assert/strict'
import { diagnostic,ratio } from '../src/runtime-diagnostics.ts'
import { capacity } from '../company/capacity.ts'

test('诊断只包含受限枚举与计数，不附带校码、表单、业务数据和敏感文字',()=>{
  const secret='private-example'
  const data=diagnostic({
    checkedAt:'2027-01-01T10:00:00Z', database:true,risk:false,ocr:true,alerts:['risk',secret,'finance_slow'],
    schoolCode:secret,secret,forms:{attempts:201,invalid:100},experience:{vouchers:secret},
    performance:{requests:11,serverErrors:1,memoryPercent:90,cpuPercent:secret,meanMs:40,secret},
    queues:[{code:'finance',queued:10,running:2,failed:0,oldestSeconds:300,secret},{code:secret,extra:secret}]
  })
  assert.equal(data.queues.length,1)
  assert.equal(data.queues[0].queued,10)
  assert.deepEqual(data.alerts,['risk','finance_slow'])
  assert.equal(data.suggestions.length,3)
  assert.equal(data.performance.cpuPercent,null)
  assert.ok(!('forms' in data || 'experience' in data || JSON.stringify(data).includes(secret)))
  assert.equal(ratio(0,0),'暂无样本')
  assert.equal(ratio(0,12),'0.0% · 0/12')
  assert.equal(ratio(1,4),'25.0% · 1/4')
})

test('校方容量建议取较高档，按已有占用、双份原件、系统和预留空间计算',()=>{
  const input={staff:1000,monthly:1024,sizeMiB:2,existingGiB:50,months:36}
  assert.deepEqual(capacity(input),{cores:4,memory:8,growthGiB:4,diskGiB:300})
  assert.equal(capacity({...input,staff:1001}).cores,8)
  assert.equal(capacity({...input,monthly:10001}).cores,16)
  assert.equal(capacity({...input,monthly:0}).growthGiB,0)
  for(const patch of [{monthly:10.1},{existingGiB:-1},{sizeMiB:NaN},{sizeMiB:41},{months:''},{staff:0}])
    assert.equal(capacity({...input,...patch}),undefined)
})

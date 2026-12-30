import {test} from 'node:test'
import assert from 'node:assert/strict'
import {assemble,checkBaseline} from './release-baseline.mjs'

test('checked-in API, client, Java, migration and build baselines match',()=>{
  const result=checkBaseline()
  assert.ok(result.schema>=37)
  assert.match(result.baseline,/^[a-f0-9]{64}$/)
})
test('a missing migration or changed contract blocks release',()=>{
  for(const change of [
    x=>delete x.database.migrations[Object.keys(x.database.migrations).at(-1)],
    x=>x.api.paths++,x=>x.inputs['deploy/Dockerfile.api']='changed',x=>x.release='wrong'
  ]){
    const sample=assemble()
    change(sample)
    assert.throws(()=>checkBaseline(sample),/RC version/)
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { archivePath } from '../../shared/archive-query.ts'
import { claimJourney } from '../../shared/claim-journey.ts'
import { loadServices, syncServices } from '../../shared/desk-sync.ts'

test('continuous archive pages use a timestamp and tiebreaker but arbitrary jumps do not',()=>{
  const row={id:52,archivedAt:'2026-01-01T00:00:00.112Z'}
  const previous={page:1,size:12,items:[row],snapshot:Date.parse(row.archivedAt)}
  const get=(page,snapshot=previous.snapshot,processed=false)=>archivePath(page,12,{keyword:''},snapshot,false,processed,previous)
  assert.match(get(2),/afterId=52&afterTime=1767225600112/)
  assert.doesNotMatch(get(2,previous.snapshot,true),/afterTime/)
  assert.doesNotMatch(get(2,13),/afterId/)
  assert.doesNotMatch(get(3),/afterId/)
})
test('cross-device canonical service keys and independent role views',async()=>{
  const raw=['submit','tasks','applications','schedule','scan']
  const domain=['claim','todo','mine','calendar','scan']
  const post=(path,payload)=>{
    assert.equal(path,'/workbench/preferences')
    assert.deepEqual(payload,{revision:7,view:'teacher',keys:domain})
    return {revision:8,keys:payload.keys}
  }
  const saved=await syncServices(post,7,raw,'teacher',true)
  const read=async url=>{assert.equal(url,'/workbench/preferences?view=teacher');return saved}
  assert.deepEqual((await loadServices(read,'teacher',true)).keys,raw)
  assert.deepEqual((await loadServices(async url=>{assert.equal(url,'workbench/preferences?view=all');return saved})).keys,domain)
  await assert.rejects(loadServices(async()=>({keys:['a'],revision:-1})))
})
test('applicant journey keeps rejections, resubmissions, additional signatures and pending signers separate',()=>{
  const item={state:'in_review',revision:2,stage:2,createdAt:'b',flow:{steps:[
    {stage:2,name:'甲',state:'approved'},{stage:2,name:'乙',state:'pending'},{stage:4,name:'丙',state:'waiting'}
  ]},records:[{revision:1,decision:'rejected',stage:1,actorName:'张',decidedAt:'a'},
    {revision:2,decision:'approved',stage:2,actorName:'甲',kind:'added',decidedAt:'c'}]}
  const progress=()=>claimJourney(item,['部门','财务'],x=>x)
  assert.deepEqual(progress().map(s=>s.title),['第1版 · 部门退回','第2版补正重提','第2版 · 财务 · 加签通过','等待财务'])
  assert.equal(progress().at(-1).text,'乙')
  item.state='archived'
  assert.equal(progress().at(-1).title,'审批归档')
})

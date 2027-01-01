import assert from 'node:assert/strict'
import test from 'node:test'
import { draftResolution } from '../../shared/draft-resume.ts'
import { materialUpload } from '../../shared/material-upload.ts'

const file = id => ({ id, name:id + '.pdf', code:'invoice', size:10 })
const base = {
  id:31, version:5, category:'procurement', amountCents:12500, title:'教具',
  description:'采购实验用品', attachments:[file(1)], ruleVersion:3,
}
const remote = { ...base, version:6 }
const local = { ...base, attachments:[file(1),file(2)] }

test('独立新增材料合并后沿用最新版本，不沿用旧制度号或修改原始记录', () => {
  const cloud={...remote,attachments:[file(1), file(3)]}
  const plan=draftResolution(base,local,cloud,{})
  assert.deepEqual(plan.rows,[])
  const result=plan.resolve([])
  assert.deepEqual(result.attachments.map(f=>f.id),[1,3,2])
  assert.equal(result.version,6)
  assert.equal(result.ruleVersion,undefined)
  result.attachments[0].code='receipt'
  assert.deepEqual(cloud.attachments,[file(1), file(3)])
  assert.deepEqual(local.attachments,[file(1),file(2)])
})

test('删除、同名换件、重新分类和合并超限都要求显式选择整组材料', () => {
  for (const attachments of [[],[file(3)], [file(1), {...file(3),name:'2.pdf'}],
    [{...file(1),code:'receipt'}], [file(1), ...Array.from({length:7},(_,i)=>file(i+3))]]) {
    const plan=draftResolution(base,local,{...remote,attachments},{})
    assert.equal(plan.rows[0].key,'attachments')
    assert.throws(()=>plan.resolve([]),/逐项/)
    assert.deepEqual(plan.resolve([{key:'attachments',choice:'local'}]).attachments,local.attachments)
    assert.deepEqual(plan.resolve([{key:'attachments',choice:'cloud'}]).attachments,attachments)
  }
})

test('预算年度、版本与项目一起选择，维修锁定金额和来源禁止跨单合并',()=>{
  const chosen={budgetYear:2027,budgetVersion:9,projectCode:'PROC'}
  const plan=draftResolution(base,{...base,...chosen},{...remote,budgetYear:2026,budgetVersion:6,projectCode:'X'},{})
  const result=plan.resolve([{key:'projectCode',choice:'local'}])
  for(const [key,value] of Object.entries(chosen))assert.equal(result[key],value)
  for (const invalid of [{id:32},{version:5},{previousId:2},{repairId:2},{attachments:[file(3),file(3)]}]) {
    assert.throws(()=>draftResolution(base,base,{...remote,...invalid},{}),/无法安全合并/)
  }
  const repair={...base,repairId:1,category:'repair'}
  assert.throws(()=>draftResolution(repair,{...repair,amountCents:1},{...repair,version:6},{}),/无法安全合并/)
})

function transfers(files,send) {
  return { active:()=>true, files:()=>files, limit:8, message:e=>e.message, status(){}, send }
}

test('并发限二，乱序回包和两次部分失败后单项重试仍保持原顺序',async()=>{
  const ids=[1,2,3,4], batch=materialUpload(ids.map(file))
  let running=0, peak=0, statuses=[]
  const calls=[]
  const opts=transfers([],async pick=>{
    calls.push(pick.id)
    running++
    peak=Math.max(peak,running)
    await new Promise(resolve=>setTimeout(resolve,pick.id===1?12:1))
    running--
    if ([1,3].includes(pick.id)&&calls.filter(n=>n===pick.id).length===1) throw new Error('网络断开')
    return pick
  })
  opts.status=rows=>{statuses=rows}
  let files=await batch.run(opts)
  assert.equal(peak,2)
  assert.deepEqual(files.map(f=>f.id),[2,4])
  assert.deepEqual(statuses.map(s=>s.state),['失败','已上传','失败','已上传'])
  for (const retry of [2,0]) files=await batch.run({...opts,retry,files:()=>files})
  assert.deepEqual(calls,[1,2,3,4,3,1])
  assert.deepEqual(files.map(f=>f.id),ids)
  assert.equal(await batch.run({...opts,retry:0}),undefined)
})

test('换件保留原类型，原件已移除、重复编号和超过容量都不会加入表单',async()=>{
  const files=[{...file(1),code:'receipt'}]
  const swap=materialUpload([file(2)],1)
  await assert.rejects(swap.run(transfers([],async p=>p)),/已移除/)
  const next=await swap.run(transfers(files,async p=>p))
  assert.equal(next[0].code,'receipt')
  assert.equal(next[0].id,2)
  const duplicate=materialUpload([file(1)])
  assert.equal(await duplicate.run(transfers(files,async p=>p)),undefined)
  assert.equal(duplicate.discard(0).length,0)
  await assert.rejects(materialUpload([file(2)]).run({...transfers(files,async p=>p),limit:1}),/上限/)
})

test('切换身份后不接纳回包，不再发送队列里的其余附件',async()=>{
  let owner=true,calls=0
  const batch=materialUpload([file(1),file(2),file(3)])
  const opts=transfers([],async p=>{calls++; await Promise.resolve();owner=false;return p})
  assert.equal(await batch.run({...opts,active:()=>owner}),undefined)
  assert.equal(calls,2)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { archiveAmount, archivePath, archiveExport, archiveLookup } from '../../shared/archive-query.ts'

test('档案总金额保留到分，超过 JS 整数范围仍能精确展示',()=>{
  assert.equal(archiveAmount('0'),'0.00')
  assert.equal(archiveAmount('7'),'0.07')
  assert.equal(archiveAmount('900719925474099312'),'9,007,199,254,740,993.12')
  assert.throws(()=>archiveAmount('1e12'))
})

test('分页筛选、组合搜索与分卷导出携带同一归档时间上限，拒绝越界卷号',()=>{
  const f={keyword:' A%_& ',category:'travel',start:'2026-12-31'}
  assert.equal(archivePath(2,20,f,123),'claims/archive/page?page=2&size=20&keyword=A%25_%26&category=travel&start=2026-12-31&snapshot=123')
  assert.equal(archivePath(1,100,{keyword:'BX-17 DA-88'},0,true),'claims/archive/page?page=1&size=100&terms=BX-17%20DA-88')
  assert.equal(archivePath(2,12,{keyword:'学校',state:'archived'},89,false,true),
    'claims/archive/page?page=2&size=12&scope=processed&state=archived&keyword='+encodeURIComponent('学校')+'&snapshot=89')
  const summary={snapshot:123,total:2001}
  assert.deepEqual(archiveExport(f,summary,2,2000),{filter:{...f,keyword:'A%_&',end:'',snapshot:123,total:2001,batch:2}})
  for(const n of [-1,0,1.1,3,NaN])assert.throws(()=>archiveExport(f,summary,n,2000))
})

test('跨业务搜索切换账号后丢弃旧响应，连续翻页不会复发，发现记录总数变化后停止合并',async()=>{
  let state, release, reads=0
  const lookup=archiveLookup(value=>{state=value})
  const {promise,resolve}=Promise.withResolvers()
  lookup.schedule(async()=>{resolve();return new Promise(done=>{release=done})},'旧查询')
  await promise
  lookup.schedule()
  release({page:1,size:1,total:1,snapshot:10,items:['旧账号']})
  await new Promise(done=>setImmediate(done))
  assert.deepEqual(state.rows,[])
  const started=Promise.withResolvers()
  lookup.schedule(async(page,terms,snapshot)=>{
    reads++
    assert.equal(terms,'采购 张')
    assert.equal(snapshot,page===1?0:42)
    started.resolve()
    return {page,size:1,total:page===3?4:3,snapshot:42,items:[page]}
  },'采购 张')
  await started.promise
  await new Promise(done=>setImmediate(done))
  lookup.more()
  lookup.more()
  await new Promise(done=>setImmediate(done))
  assert.equal(reads,2)
  assert.deepEqual(state.rows,[1,2])
  lookup.more()
  await new Promise(done=>setImmediate(done))
  assert.equal(state.failed,true)
  assert.equal(state.more,false)
  assert.deepEqual(state.rows,[1,2])
})

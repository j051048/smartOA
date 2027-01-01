import assert from 'node:assert/strict'
import test from 'node:test'
import {setToken, receiveArchive, exportPath} from '../src/api.ts'
import {archiveTasks, enqueueArchive, cancelArchive, exportText, rememberExports} from '../src/archive-exports.ts'

const signal=new AbortController().signal
const sample={job:'e1ff9761-a7ea-46d0-acf5-ec1d3f2a5329',claimId:12,archiveNo:'DA-ABC',
  state:'queued',ahead:2,bytes:0,remainingSeconds:600}
function session(t,fetch){
  setToken('test-archive-session')
  t.mock.method(globalThis,'fetch',fetch)
  t.after(()=>setToken())
}

test('后台档案按当前登录凭据提交、查询、取消，无公开下载 URL',async t=>{
  const path='/api/v1/claims/12/archive-evidence/exports'
  const calls=[]
  session(t,async(url,init)=>{
    assert.equal(init.headers.get('Authorization'),'Bearer test-archive-session')
    assert.equal(init.cache,'no-store')
    calls.push([url,init.method])
    return Response.json(init.method==='POST'?sample:init.method==='DELETE'?{ok:true}:{items:[sample]})
  })
  const task=await enqueueArchive(12,'DA-ABC')
  assert.deepEqual(await archiveTasks(signal),[task])
  await cancelArchive(task,signal)
  assert.deepEqual(calls,[[path,'POST'],['/api/v1/claims/archive/exports','GET'],[path+'/'+sample.job,'DELETE']])
  assert.throws(()=>exportPath(12,'../file'))
  assert.throws(()=>exportPath(0,sample.job))
})

test('拒绝错误档号、重复任务、异常进度、伪装 ZIP 和切换账号后的数据',async t=>{
  const responses=[sample,{items:[sample,sample]},{items:[{...sample,bytes:-5}]}]
  session(t,async()=>Response.json(responses.shift()))
  await assert.rejects(enqueueArchive(12,'DA-OTHER'))
  await assert.rejects(archiveTasks(signal))
  await assert.rejects(archiveTasks(signal))
  globalThis.fetch=async()=>new Response('error',{headers:{'content-type':'text/html'}})
  await assert.rejects(receiveArchive(12,sample.job,sample.archiveNo,signal),/文件响应/)
  globalThis.fetch=async()=>{ setToken('other');return new Response('zip',{headers:{'content-type':'application/zip'}}) }
  await assert.rejects(receiveArchive(12,sample.job,sample.archiveNo,signal),/登录状态/)
})

test('任务显示排队位置、实际字节和限时，刷新提示只保存一个布尔标志',t=>{
  const state=new Map()
  globalThis.sessionStorage={getItem:k=>state.get(k),setItem:(k,v)=>state.set(k,v),removeItem:k=>state.delete(k)}
  t.after(()=>{delete globalThis.sessionStorage})
  rememberExports(true)
  assert.equal(rememberExports(),true)
  assert.deepEqual([...state.values()],['1'])
  rememberExports(false)
  assert.equal(state.size,0)
  assert.match(exportText(sample,0),/前面还有 2/)
  assert.match(exportText({...sample,state:'building',bytes:2048},0),/2 KB/)
  assert.match(exportText({...sample,state:'ready',remainingSeconds:300},1),/4 分 59 秒/)
  assert.match(exportText({...sample,state:'ready',remainingSeconds:0},0),/已过期/)
})

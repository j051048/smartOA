import test from 'node:test'
import assert from 'node:assert/strict'
import { downloadArchive, setToken } from '../src/api.ts'
import { mayExport, matchesClaim, notificationScope } from '../src/office.ts'
import { createReadGuard } from '../src/scoped-read.ts'

const finance = {id:1,roles:['finance']}
const teacher = {id:2,roles:['teacher']}
const multiple = {id:1,roles:['teacher','finance']}
const root = {id:3,roles:['super_admin']}

test('通知按最新状态、本人和兼岗权限跳转，已办、退回和管理员不能审批', () => {
  const pending = {state:'in_review',canDecide:true,submitterId:2}
  assert.equal(notificationScope(finance, pending), 'pending')
  assert.equal(notificationScope(teacher, pending), 'mine')
  assert.equal(notificationScope(multiple, {...pending,submitterId:1}), 'mine')
  assert.equal(notificationScope(teacher, {...pending,submitterId:1}), null)
  assert.equal(notificationScope(finance, {...pending,canDecide:false}), 'processed')
  assert.equal(notificationScope(finance, {...pending,state:'rejected'}), 'processed')
  assert.equal(notificationScope(teacher, {...pending,state:'rejected'}), 'mine')
  assert.equal(notificationScope(finance, {...pending,state:'archived'}), 'archive')
  assert.equal(notificationScope(root, pending), null)
})

test('打开列表后过期的未读数响应和卸载后的列表响应均被忽略', () => {
  const guard = createReadGuard()
  const count = guard.begin()
  const list = guard.begin()
  guard.cancel(count)
  assert.equal(count.signal.aborted, true)
  assert.equal(guard.accepts(count), false)
  assert.equal(guard.accepts(list), true)
  guard.cancel()
  assert.equal(guard.accepts(list), false)
})

test('仅财务归档可导出，拒绝空列表、重复编号、无效编号和 2001 条', async t => {
  assert.equal(mayExport(finance, 'archive'), true)
  assert.equal(mayExport(multiple, 'archive'), true)
  for (const user of [teacher, root, {roles:['school_leader']}, {roles:['administrator','finance']}]) {
    assert.equal(mayExport(user, 'archive'), false)
  }
  assert.equal(mayExport(finance, 'pending'), false)
  const mock = t.mock.method(globalThis,'fetch')
  for (const ids of [[],[1,1],[0],[2.5],Array.from({length:2001},(_,i)=>i+1)]) {
    await assert.rejects(downloadArchive(ids), /不重复/)
  }
  assert.equal(mock.mock.callCount(), 0)
})

test('导出以认证 POST 发送跨页筛选的全部 ID，服务器拒绝时不触发下载', async t => {
  const items = Array.from({length:30}, (_,i)=>({id:i+1, title:i%2?'采购':'差旅',createdAt:'2026-01-01'}))
  const filters = {keyword:'差旅',category:'',state:'',start:'',end:''}
  const ids = items.filter(item=>matchesClaim(item,'archive',filters)).map(item=>item.id)
  setToken('mock')
  t.after(()=>setToken())
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({message:'禁止下载'}, {status:403}))
  await assert.rejects(downloadArchive(ids), {status:403})
  const [path, init] = mock.mock.calls[0].arguments
  assert.equal(path, '/api/v1/claims/archive/export')
  assert.equal(init.method, 'POST')
  assert.equal(init.headers.get('Authorization'), 'Bearer mock')
  assert.equal(ids.length, 15)
  assert.deepEqual(JSON.parse(init.body), {ids})
})

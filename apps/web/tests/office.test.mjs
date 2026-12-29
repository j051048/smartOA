import test from 'node:test'
import assert from 'node:assert/strict'
import { request, setToken, hasSession } from '../src/api.ts'
import {
  permissions, editable, validRoles, validPassword, validCode, unitTree, decisionBody, matchesClaim,
} from '../src/office.ts'
import { readDrafts, saveDrafts } from '../src/reimbursement.ts'

const admin = { id: 1, roles: ['administrator'] }
const root = { id: 2, roles: ['super_admin'] }
const teacher = { id: 3, roles: ['teacher'] }

test('超级管理员管理普通账号，行政管理员可派单，无财务角色权限', () => {
  assert.equal(permissions(admin).repairs, true)
  assert.equal(permissions(admin).admin, true)
  assert.equal(permissions(admin).root, false)
  assert.equal(permissions(admin).business, false)
  assert.equal(permissions(root).business, false)
  assert.equal(permissions(teacher).reviewer, false)
  assert.equal(permissions({roles:['finance']}).reviewer, true)
  assert.equal(editable(admin, teacher), false)
  assert.equal(editable(root, root), false)
  assert.equal(editable(root, { ...root, id: 4 }), false)
  assert.equal(editable(root, admin), true)
  assert.equal(editable(root, teacher), true)
})

test('管理角色互斥，超级管理员不可授权给其他账号', () => {
  for (const selection of [[], ['teacher', 'teacher'], ['super_admin'], ['administrator', 'finance'], ['unknown']]) {
    assert.equal(validRoles(root, selection), false)
  }
  assert.equal(validRoles(admin, ['teacher']), false)
  assert.equal(validRoles(root, ['teacher','department_head']), true)
  assert.equal(validRoles(root, ['administrator']), true)
  for (const role of ['vendor', 'repairer']) {
    assert.equal(validRoles(root, [role]), true)
    for (const other of ['finance', 'teacher', 'administrator', 'vendor', 'repairer']) {
      assert.equal(validRoles(root, [role, other]), false)
      const access = permissions({roles:[role, other]})
      assert.equal(access.repairs, true)
      assert.equal(access.business || access.admin, false)
    }
  }
})

test('修改上级部门时排除本部门和所有子部门', () => {
  const list = [{id:1,parentId:null},{id:2,parentId:1},{id:3,parentId:2},{id:4,parentId:1}]
  assert.deepEqual(unitTree(list).map(u => u.depth), [0,1,2,1])
  assert.deepEqual(unitTree(list, 2).map(u => u.id), [1,4])
})

test('账号码、密码长度及字节数边界', () => {
  assert.equal(validCode('a-0_b'), true)
  assert.equal(validCode('a b'), false)
  assert.equal(validPassword('a'.repeat(9)), false)
  assert.equal(validPassword('a'.repeat(64)), true)
  assert.equal(validPassword('a'.repeat(65)), false)
  assert.equal(validPassword('字'.repeat(24)), true)
  assert.equal(validPassword('字'.repeat(25)), false)
})

test('审批只提交当前节点、决定及意见，退回不可空白', () => {
  assert.equal(decisionBody(1, 'rejected', ' '), null)
  assert.equal(decisionBody(5, 'approved', ''), null)
  assert.equal(decisionBody(4, 'approved', '甲'.repeat(501)), null)
  assert.deepEqual(decisionBody(2, 'rejected', ' 请补充凭证 '), {stage:2,decision:'rejected',opinion:'请补充凭证'})
  assert.deepEqual(decisionBody(4, 'approved', ''), {stage:4,decision:'approved',opinion:''})
})

test('台账使用归档日期，已办使用提交日期，筛选含首尾两日', () => {
  const item = { title: '差旅', category: 'travel', state: 'archived', archiveNo: 'TEST-123',
    createdAt: new Date(2026,0,12).toISOString(), archivedAt: new Date(2026,0,15).toISOString() }
  const filter = {keyword:'test-123',category:'travel',state:'archived',start:'2026-01-15',end:'2026-01-15'}
  assert.equal(matchesClaim(item, 'archive', filter), true)
  assert.equal(matchesClaim(item, 'processed', filter), false)
  assert.equal(matchesClaim(item, 'archive', {...filter, category:'repair'}), false)
})

test('本地草稿按用户编号隔离', () => {
  const storage = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    value: {getItem:key=>storage.get(key),setItem:(k,v)=>storage.set(k,v)}, configurable:true,
  })
  const item = {id:'draft',category:'service',amountCents:100,updatedAt:12345}
  saveDrafts(1,[item])
  assert.deepEqual(readDrafts(1),[item])
  assert.deepEqual(readDrafts(2),[])
  delete globalThis.localStorage
})

test('业务请求携带令牌，登录请求不携带，401 清除当前会话', async t => {
  const events = []
  globalThis.window = {dispatchEvent: e=>events.push(e.type)}
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ok:true}))
  setToken('test-value')
  await request('auth/login', {})
  await request('claims?scope=pending')
  assert.equal(send.mock.calls[0].arguments[1].headers.has('Authorization'), false)
  assert.equal(send.mock.calls[1].arguments[1].headers.get('Authorization'), 'Bearer test-value')
  send.mock.mockImplementation(async () => Response.json({message:'会话失效'}, {status:401}))
  await assert.rejects(request('auth/me'), {status:401})
  assert.equal(hasSession(), false)
  assert.deepEqual(events,['campus:expired'])
  delete globalThis.window
})

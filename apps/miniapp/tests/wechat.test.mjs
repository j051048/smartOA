import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { currentAssignment, filterMessages, messageId, modules, paymentGuide, repairLanding, requestSubscription, wechatCode } from '../src/wechat.ts'
import { openMessageTarget } from '../src/routing.ts'

test('服务号派单回跳须同时匹配工单、外协本人和现行派单代次', () => {
  const user = { id: 18, roles: ['vendor'] }
  const row = { id: 5, providerId: 18, assignment: 7 }
  const target = repairLanding('5','7')
  assert.deepEqual(target, { id: 5, assignment: 7 })
  assert.ok(currentAssignment(target,user,row))
  for (const bad of [undefined,'','0','07','-1','7&url=xxxx','9007199254740993']) {
    assert.equal(repairLanding('5',bad),undefined)
    assert.equal(repairLanding(bad,'7'),undefined)
  }
  for (const delta of [{ id: 6 }, { assignment: 8 }, { providerId: 19 }, { providerId: null }])
    assert.equal(currentAssignment(target,user,{ ...row, ...delta }),false)
  assert.equal(currentAssignment(target,{ ...user, roles:['teacher'] },row),false)
})

test('微信消息恢复入口仅接受正整数编号，不能从链接指定目标页', () => {
  assert.equal(messageId('78'), 78)
  for (const value of [undefined, null, '-1', '0', '01', '1.5', '2e4', '9007199254740992', '2&url=/pages/repair', '/pages/user/index']) {
    assert.equal(messageId(value), undefined)
  }
})

test('打开消息只按服务端允许的业务路由跳转，历史或异常记录不跳转', t => {
  const visited = []
  globalThis.uni = { navigateTo: ({ url }) => visited.push(url) }
  t.after(() => { delete globalThis.uni })
  const paths = { claim: 'detail', leave: 'leave', repair: 'repair', booking: 'booking', announcement: 'announcement', meeting: 'meeting', followup: 'meeting-task', food: 'food-item', meal: 'meal', purchase: 'purchase', travel: 'travel' }
  for (const module of Object.keys(modules)) {
    assert.equal(openMessageTarget({ module, openable: true, objectId: 123 }), true)
    assert.equal(visited.pop(), '/pages/' + paths[module] + '/index?id=123')
  }
  for (const invalid of [{ module: 'settings' }, { module: '__proto__' }, { objectId: -3 }, { objectId: '5' }, { openable: false }]) {
    assert.equal(openMessageTarget({ module: 'meeting', openable: true, objectId: 2, ...invalid }), false)
  }
  assert.deepEqual(visited, [])
})

test('补排通知仅打开服务器授权的食堂和月份，不能误入同编号个人填报页', t => {
  const visited = []
  globalThis.uni = { navigateTo: ({url}) => visited.push(url) }
  t.after(() => { delete globalThis.uni })
  const message = { module:'meal', openable:true, objectId:32, mealGap:{ hallId:7, date:'2027-01-15' } }
  for (const patch of [{module:'food'}, {openable:false}, {mealGap:{}}, {mealGap:{hallId:7,date:'2027-42-01'}},
    {mealGap:{hallId:'7&redirect=evil',date:'2027-01-15'}}, {mealGap:{hallId:7,date:'2027-01-15&next=evil'}}]) {
    assert.equal(openMessageTarget({...message,...patch}),false)
  }
  assert.equal(openMessageTarget(message),true)
  assert.equal(openMessageTarget({...message,mealGap:null}),true)
  assert.deepEqual(visited,['/pages/meals/index?hall=7&month=2027-01&gap=32','/pages/meal/index?id=32'])
})

test('出纳待办仅显示网页端办理指引，教师结果仍能查看原单进度', t => {
  const visited = []
  globalThis.uni = { navigateTo: ({ url }) => visited.push(url) }
  t.after(() => { delete globalThis.uni })
  const work = { module: 'claim', objectId: 123, openable: true, paymentBatchId: 45 }
  assert.equal(paymentGuide(work), true)
  assert.equal(openMessageTarget(work), false)
  for (const patch of [{ module: 'meeting' }, { openable: false }, { paymentBatchId: '45' }, { paymentBatchId: -1 }]) {
    assert.equal(paymentGuide({ ...work, ...patch }), false)
    assert.equal(openMessageTarget({ ...work, ...patch }), false)
  }
  assert.deepEqual(visited, [])
  const teacher = { ...work, paymentBatchId: null }
  assert.equal(paymentGuide(teacher), false)
  assert.equal(openMessageTarget(teacher), true)
  assert.deepEqual(visited, ['/pages/detail/index?id=123'])
})

test('未读状态与待办或进度分类互相独立', () => {
  const messages = [
    { id: 1, readAt: null, kind: 'todo' },
    { id: 2, readAt: '2026-12-28T08:20:20Z', kind: 'todo' },
    { id: 3, readAt: null, kind: 'progress' },
  ]
  const ids = filter => filterMessages(messages, filter).map(row => row.id)
  assert.deepEqual(ids('unread'), [1, 3])
  assert.deepEqual(ids('todo'), [1, 2])
  assert.deepEqual(ids('progress'), [3])
  assert.deepEqual(ids('all'), [1, 2, 3])
})

test('点击立即申请指定模板，待微信逐项返回后再取新的登录凭证', async t => {
  const log = []
  let answer
  globalThis.uni = {
    requestSubscribeMessage({ tmplIds, success }) {
      assert.deepEqual(tmplIds, ['T'])
      log.push('subscribe')
      answer = success
    },
    login({ provider, success }) {
      assert.equal(provider, 'weixin')
      log.push('login')
      success({ code: 'one-time-' + log.length })
    },
  }
  t.after(() => { delete globalThis.uni })
  for (const [index, choice] of ['accept', 'reject', 'ban', 'filter'].entries()) {
    const kind = index % 2 ? 'progress' : 'todo'
    const id = 'test-request-' + index
    const result = requestSubscription(kind, 'T', id)
    assert.equal(log.length, index * 2 + 1)
    assert.equal(log.at(-1), 'subscribe')
    answer({ T: choice, other: 'accept' })
    assert.deepEqual(await result, { requestId: id, decisions: { [kind]: choice }, code: 'one-time-' + (index + 1) * 2 })
  }
})

test('缺失、未知或失败的微信回调均不会默认为同意', async t => {
  globalThis.uni = {}
  t.after(() => { delete globalThis.uni })
  const attempt = () => requestSubscription('progress', 'id', 'test-request-1')
  await assert.rejects(attempt(), /无法请求/)
  for (const data of [{ errMsg: 'ok' }, { other: 'accept' }, { id: 'always' }]) {
    globalThis.uni.requestSubscribeMessage = ({ success }) => success(data)
    await assert.rejects(attempt(), /未返回/)
  }
  globalThis.uni.requestSubscribeMessage = ({ fail }) => fail({ errCode: 20004 })
  await assert.rejects(attempt(), /20004/)
  globalThis.uni.login = ({ success }) => success({})
  await assert.rejects(wechatCode(), /未能获取/)
})

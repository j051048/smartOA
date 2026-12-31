import test from 'node:test'
import assert from 'node:assert/strict'
import { applyRead } from '../src/wechat.ts'

const readAt = '2026-12-28T01:02:03Z'
const original = { id: 17, module: 'claim', objectId: 63, openable: true, readAt: null, delivery: 'queued' }

test('出纳待办直达付款批次，教师进度回原单，失效、串批或降级为原单的响应禁止跳转', () => {
  const item = { ...original, paymentBatchId: 34 }
  const inbox = { unread: 1, items: [item] }
  for (const paymentBatchId of [null, undefined, 0, -1, 34.1, '34', 35]) {
    assert.throws(() => applyRead(inbox, item, { ...item, readAt, paymentBatchId }), /刷新列表/)
  }
  assert.equal(inbox.unread, 1)
  assert.deepEqual(applyRead(inbox, item, { ...item, readAt }), { kind: 'payment', id: 34 })
  assert.equal(applyRead(inbox, item, { ...item, openable: false, paymentBatchId: null }), null)
  const result = { ...original, paymentBatchId: null }
  assert.deepEqual(applyRead({ unread: 1, items: [result] }, result, { ...result, readAt }), { kind: 'approval', id: 63 })
})

test('业务消息按原单编号跳转，报账走工作台重新判权入口，重复打开不重复扣减未读', () => {
  for (const module of ['claim', 'repair', 'leave', 'meeting', 'followup', 'announcement', 'booking', 'food']) {
    const item = { ...original, module }
    const inbox = { unread: 2, items: [item] }
    for (let i = 0; i < 2; i++) {
      const target = applyRead(inbox, item, { ...item, readAt, delivery: 'sent' })
      assert.deepEqual(target, { kind: module === 'claim' ? 'approval' : module, id: 63 })
      assert.equal(inbox.unread, 1)
      assert.equal(item.readAt, readAt)
      assert.equal(item.delivery, 'sent')
    }
  }
})

test('权限收回后仅更新历史消息，点击历史记录标已读也不直接跳走', () => {
  for (const [before, after] of [[true, false], [false, false], [false, true]]) {
    const item = { ...original, openable: before }
    const inbox = { unread: 1, items: [item] }
    assert.equal(applyRead(inbox, item, { ...item, readAt, openable: after }), null)
    assert.equal(item.openable, after)
    assert.equal(inbox.unread, 0)
  }
})

test('拒绝串单、无效目标和未确认已读的响应，保留原来的列表与计数', () => {
  for (const patch of [{ id: 23 }, { module: 'repair' }, { objectId: 64 }, { readAt: null }]) {
    const item = { ...original }
    const inbox = { unread: 1, items: [item] }
    assert.throws(() => applyRead(inbox, item, { ...item, readAt, ...patch }), /刷新列表/)
    assert.deepEqual(inbox, { unread: 1, items: [original] })
  }
  for (const patch of [{ module: 'toString' }, { module: 'task' }, { objectId: 0 }, { objectId: 1.5 }]) {
    const item = { ...original, ...patch }
    assert.throws(() => applyRead({ unread: 1, items: [item] }, item, { ...item, readAt }), /刷新列表/)
  }
})

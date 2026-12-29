import test from 'node:test'
import assert from 'node:assert/strict'
import { isInProgress } from '../../shared/desk-progress.ts'

test('Web 和小程序按办理节点计算进行中，不重复计算转报账来源', () => {
  for (const kind of ['mine', 'application', 'claim']) {
    assert.ok(isInProgress(kind, {state: 'in_review'}))
    for (const state of ['archived', 'rejected', 'draft']) assert.ok(!isInProgress(kind, {state}))
  }
  for (const [kind, yes, no] of [
    ['leave','pending approved closing','returned withdrawn closed'],
    ['booking','pending approved','returned expired completed cancelled'],
    ['food','triage rectify verify','recorded done'],
    ['repair','new assigned checking pricing returned working paused accepting','closed rejected draft submitted'],
  ]) {
    for (const state of yes.split(' ')) assert.ok(isInProgress(kind, {state}))
    for (const state of no.split(' ')) assert.ok(!isInProgress(kind, {state}))
  }
  assert.equal(isInProgress('task', {state: 'open'}), false)
})

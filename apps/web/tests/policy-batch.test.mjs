import { test } from 'node:test'
import assert from 'node:assert/strict'
import { batchRows, formalTemplate, policyBatch, validatePolicy, validImpact } from '../src/policies.ts'

const operation = (operation, code = 'invoice', min = 1, max = 8) => ({ operation, code, min, max })
test('批量核定只改所选档位，复核前可撤回，待发布草稿与原版隔离', () => {
  const draft = formalTemplate()
  const before = structuredClone(draft)
  const ids = batchRows(draft, 'all', 'pending').map(e => e.id)
  assert.equal(ids.length, 25)
  const all = policyBatch(draft, ids, operation('confirm'))
  assert.deepEqual(draft, before)
  assert.equal(batchRows(all.draft, 'repair', 'confirmed').length, 5)
  assert.equal(all.changed.length, 25)
  assert.match(validatePolicy(all.draft).error, /依据/)
  const reset = policyBatch(all.draft, [ids[1], ids[4]], operation('pending'))
  assert.deepEqual(batchRows(reset.draft, 'all', 'pending').map(e => e.id), [ids[1], ids[4]])
  assert.equal(batchRows(all.draft, 'all', 'confirmed').length, 25)
  for (const selection of [[], ['wrong'], [ids[0], ids[0]]])
    assert.ok(policyBatch(draft, selection, operation('confirm')).error)
  assert.ok(policyBatch({ ...draft, formal: false }, ids, operation('confirm')).error)
})

test('批量设置份数、切换申请版本和移除材料时只取消实际变动档的核定', () => {
  const draft = formalTemplate()
  const ids = batchRows(draft, 'procurement', 'all').map(e => e.id)
  draft.basis = '学校采购制度'
  const verified = policyBatch(draft, ids, operation('confirm')).draft
  const edited = policyBatch(verified, ids, operation('set', 'application_b', 1, 1))
  assert.equal(edited.changed.length, 4)
  assert.deepEqual(batchRows(edited.draft, 'procurement', 'confirmed').map(e => e.id), [ids[2]])
  for (const band of edited.draft.bands.procurement) {
    const codes = band.materials.filter(m => m.code.startsWith('application_')).map(m=>m.code)
    assert.deepEqual(codes, ['application_b'])
  }
  const optional = policyBatch(edited.draft, ids, operation('set', 'minutes', 0, 3))
  assert.equal(optional.changed.length, 5)
  for (const row of validatePolicy(optional.draft).rules.slice(0, 5)) {
    assert.equal(row.requirements.find(m => m.code === 'minutes').min, 0)
    assert.equal(row.requirements.find(m => m.code === 'minutes').max, 3)
  }
  const removed = policyBatch(optional.draft, ids, operation('remove', 'minutes'))
  assert.ok(removed.draft.bands.procurement.every(b => !b.materials.some(m => m.code === 'minutes')))
  assert.deepEqual(removed.draft.bands.service, draft.bands.service)
})

test('批量操作沿用学校自定义材料，任一档超限时整批拒绝', () => {
  const draft = formalTemplate()
  const custom = { code:'school_log', label:'校内登记单', min:1, max:1, custom:true }
  draft.bands.procurement[0].materials.push(custom)
  const ids = ['repair-1','travel-3']
  const before = structuredClone(draft)
  for (const operationToTry of [operation('set','invoice',5,8), operation('set','application_a',0,2),
    operation('set','school_log',3,2), operation('set','not_defined',1,1)]) {
    const result = policyBatch(draft, ids, operationToTry)
    assert.equal(result.draft, undefined)
    assert.ok(result.error)
    assert.deepEqual(draft, before)
  }
  const after = policyBatch(draft, ids, operation('set','school_log',1,1)).draft
  assert.deepEqual(after.bands.travel[3].materials.at(-1), custom)
  after.bands.travel[3].materials.at(-1).min = 0
  assert.deepEqual(after.bands.repair[1].materials.at(-1), custom)
  assert.deepEqual(draft, before)
})

test('影响预览只接受本次版本，区分冻结的在途和现行版分段统计', () => {
  const current = formalTemplate()
  current.basis = '校内制度'
  const before = validatePolicy(current).rules[0]
  const after = { ...before, confirmed: true }
  const counts = { total: 4, changed: 2, unknown: 1, unconfirmed: 2, needsFiles: 2 }
  const data = {
    baseVersion: 3, nextVersion: 4, previousFormal: true, formal: true,
    drafts: counts, returned: counts, inReview: counts,
    changes: [{ category: before.category, fromCents: 1, toCents: 49999, before, after,
        drafts: 2, returned: 2, inReview: 0 }],
  }
  const valid = value => validImpact(value, { version: 3, formal: true }, true)
  assert.equal(valid(data), true)
  for (const broken of [{ baseVersion: 4 }, { nextVersion: 6 }, { previousFormal: false }, { formal: false },
    { drafts: { ...counts, total: 2 } }, { returned: { ...counts, changed: 3 } },
    { inReview: { ...counts, unconfirmed: 4 } }, { changes: [] }, { changes: [{ ...data.changes[0], after: null }] }])
    assert.ok(!valid({ ...data, ...broken }))
})

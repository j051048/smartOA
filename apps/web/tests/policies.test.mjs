import test from 'node:test'
import assert from 'node:assert/strict'
import { addMaterial, editPolicy, formalTemplate, setCondition, pickMaterial, purchaseTemplate, removeBand, splitLast, validatePolicy } from '../src/policies.ts'
import { precheck, quantityText, requirementError } from '../src/reimbursement.ts'

const voucher = { code: 'voucher', label: '报账凭证', min: 1, max: 8 }
const original = {
  name: '试点',
  rules: ['procurement', 'repair', 'rental', 'service', 'travel'].map(category => ({
    category, fromCents: 1, toCents: 99_999_999_999, requirements: [voucher],
  })),
}

test('编辑五类副本不改历史，发布体去掉编辑状态，金额逐分连续', () => {
  const draft = editPolicy(original)
  assert.deepEqual(validatePolicy(draft).rules, original.rules)
  const list = draft.bands.procurement
  assert.equal(splitLast(list), true)
  list[0].upper = '9999.99'
  addMaterial(list[1])
  pickMaterial(list[1].materials[1], 'contract')
  const { rules } = validatePolicy(draft)
  assert.equal(rules.length, 6)
  assert.equal(rules[0].toCents, 999999)
  assert.equal(rules[1].fromCents, 1000000)
  assert.deepEqual(rules[1].requirements[1], {code:'contract',label:'合同',min:1,max:1})
  assert.equal(original.rules[0].requirements.length, 1)
  removeBand(list, 1)
  assert.deepEqual(validatePolicy(draft).rules, original.rules)
})

test('采购示例仅替换指定档的材料，沿用同码名称，允许调整且不修改历史', () => {
  const draft = editPolicy(original)
  const bands = draft.bands.procurement
  splitLast(bands)
  bands[0].materials[0] = { code: 'invoice', label: '电子发票', min: 1, max: 2, custom: true }
  draft.bands.repair[0].materials[0] = { code: 'contract', label: '正式合同', min: 1, max: 3, custom: true }
  const before = structuredClone(draft)
  const rows = purchaseTemplate(draft, bands[0])
  assert.deepEqual(draft, before)
  assert.deepEqual(rows.map(r => r.code), ['invoice', 'receipt', 'contract', 'purchase_approval', 'minutes'])
  assert.deepEqual(rows.map(r => r.label), ['电子发票', '签收单', '正式合同', '采购审批单', '会议纪要'])
  assert.ok(rows.every(r => r.min === 1 && r.max === 1))
  assert.equal(rows[2].custom, true)
  bands[0].materials = rows
  rows[2].min = 0
  assert.equal(validatePolicy(draft).rules[0].requirements[2].min, 0)
  assert.equal(bands[0].upper, before.bands.procurement[0].upper)
  assert.deepEqual(bands[1], before.bands.procurement[1])
  assert.deepEqual(draft.bands.repair, before.bands.repair)
  assert.deepEqual(original.rules[0].requirements, [voucher])
})

test('末档只剩一分时不再拆分，金额精度、倒序、覆盖范围及总档数校验', () => {
  const draft = editPolicy(original)
  const list = draft.bands.travel
  splitLast(list)
  for (const invalid of ['0', '0.001', '1e2', '999999999.99']) {
    list[0].upper = invalid
    assert.equal(validatePolicy(draft).category, 'travel')
  }
  list[0].upper = '999999999.98'
  assert.equal(splitLast(list), false)
  assert.equal(validatePolicy(draft).rules.at(-1).fromCents, 99_999_999_999)
  list[0].upper = '1.00'
  splitLast(list)
  list[1].upper = '1.00'
  assert.match(validatePolicy(draft).error, /逐档递增/)
  list[1].upper = '1.01'
  while (list.length < 46) assert.equal(splitLast(list), true)
  assert.equal(validatePolicy(draft).rules.length, 50)
  splitLast(list)
  assert.match(validatePolicy(draft).error, /50/)
})

test('自定义编码在各类间同名，每档不重名，不重复编码，必交总数在 1 到 8', () => {
  const draft = editPolicy(original)
  const item = draft.bands.repair[0].materials[0]
  pickMaterial(item, '')
  assert.match(validatePolicy(draft).error, /编码/)
  item.code = 'voucher'
  item.label = '报修表'
  assert.match(validatePolicy(draft).error, /相同名称/)
  item.code = 'repair_form'
  assert.equal(validatePolicy(draft).rules.length, 5)
  for (const bad of [{ code:'A' }, { code:'1abc' }, { label:' ' }, { label:'字'.repeat(25) },
    { min:0 }, { min:2, max:1 }, { max:9 }, { max:1.5 }, { min: -1 }]) {
    assert.ok(requirementError([{...voucher,...bad}]))
  }
  for (const other of [{code:'bill'}, {label:'凭证'}, {code:'bill',label:'收据',min:8}]) {
    assert.ok(requirementError([voucher, {...voucher,...other}]))
  }
  assert.match(quantityText({...voucher, min:0}), /选交/)
  assert.match(quantityText(voucher), /必交/)
})

test('拒绝缺少当前版本、材料清单或有效份数的预检响应', async t => {
  const body = {category:'travel',amountCents:100}
  const response = {
    ...body, band:'below_10000', notices:[], reviewRequired:false, canSubmit:false, ruleVersion:2,
    policyName:'测试', requirements:[voucher], approvalSteps:['部门负责人','财务人员','分管领导','校领导'],
  }
  const mock = t.mock.method(globalThis,'fetch')
  for (const bad of [{ruleVersion:0},{policyName:' '},{requirements:[]},{requirements:[{...voucher,max:9}]}]) {
    mock.mock.mockImplementation(async () => Response.json({...response,...bad}))
    await assert.rejects(precheck(body), /预检结果/)
  }
})

test('五类材料模板默认只存草稿，核定状态、分档及纪要条件按版本保存', () => {
  const draft = formalTemplate()
  assert.match(validatePolicy(draft).error, /依据/)
  draft.basis = '合成制度文件'
  const { rules } = validatePolicy(draft)
  assert.equal(rules.length, 25)
  assert.ok(rules.every(rule => !rule.confirmed))
  assert.deepEqual(rules.slice(0, 5).map(rule => [rule.fromCents,rule.toCents]), [
    [1,999999],[1000000,2999999],[3000000,4999999],[5000000,10000000],[10000001,99999999999],
  ])
  assert.deepEqual(rules.slice(1,4).map(r => r.requirements.slice(3).map(i => i.code)),
    [['application_a'], ['application_b'], ['application_c','minutes']])
  assert.deepEqual(rules.filter(r => r.fromCents===1).map(r=>r.requirements.map(i=>i.code)),[
    ['invoice','receipt','contract'],['invoice','repair_detail','completion'],['invoice','contract','equipment_list'],
    ['invoice','contract','acceptance'],['invoice','travel_approval','itinerary'],
  ])
  const target = draft.bands.service[2]
  target.confirmed = true
  setCondition(target, 'application','application_c')
  assert.equal(target.confirmed,false)
  setCondition(target, 'minutes','optional')
  target.confirmed = true
  const body = validatePolicy(draft).rules
  assert.equal(body[17].confirmed,true)
  assert.equal(body[17].requirements.at(-1).min,0)
  assert.deepEqual(editPolicy({...draft,rules:body}),draft)
  setCondition(target, 'minutes','')
  setCondition(target, 'application','')
  assert.equal(target.materials.length,3)
  assert.ok(!target.confirmed)
  assert.equal(rules[17].requirements.at(-1).code,'application_b')
})

test('正式档位需明确的必交材料，分割和合并后重新核定', () => {
  const editor = editPolicy({ ...original, formal:true, basis:'合成测试' })
  const band = editor.bands.procurement[0]
  band.confirmed = true
  assert.match(validatePolicy(editor).error, /通用凭证/)
  pickMaterial(band.materials[0],'invoice')
  setCondition(band,'application','application_a')
  band.materials[1].max = 2
  assert.match(validatePolicy(editor).error, /一种版本/)
  band.materials[1].max = 1
  band.confirmed = true
  splitLast(editor.bands.procurement)
  assert.ok(editor.bands.procurement.every(r=>!r.confirmed))
  band.confirmed = true
  removeBand(editor.bands.procurement,1)
  assert.equal(band.confirmed,false)
})

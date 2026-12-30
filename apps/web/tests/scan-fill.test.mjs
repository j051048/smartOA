import test from 'node:test'
import assert from 'node:assert/strict'
import { autoInvoicePatch, undoInvoicePatch, isDigitalInvoice, scanConflict, scanPatch, scanPlan } from '../../shared/scan-fill.ts'
import { checkSubmission, draftPayload } from '../src/claim-drafts.ts'
import { toCents } from '../src/reimbursement.ts'

test('数电号码可独立使用，票面冲突时保留不同的代码供核查', () => {
  const number = '26880000001234567890'
  assert.ok(isDigitalInvoice(number))
  assert.ok(isDigitalInvoice(number, number))
  assert.ok(!isDigitalInvoice(number, '000123456789'))
  assert.ok(!isDigitalInvoice('12345678'))
})

test('自动填空、保留人工修改，混合材料、错误、低可信和锁定金额回退手选', () => {
  const empty = { title: '', description: '', amount: '' }
  const preview = { ...report, items: [invoice] }
  const patch = autoInvoicePatch(preview, empty)
  assert.deepEqual(patch, { amount: '99.99', title: '白板费用报账', description: '报销白板费用' })
  assert.deepEqual(undoInvoicePatch({ ...patch, title: '已修改' }, patch), { amount: '', description: '' })
  assert.deepEqual(autoInvoicePatch(preview, { ...empty, title:'不覆盖', amount:'200' }), { description:'报销白板费用' })
  for (const other of [contract, { ...invoice, id: 5 }, { ...invoice, state: 'running' }, { ...invoice, state: 'failed' }])
    assert.deepEqual(autoInvoicePatch({ ...preview, items:[invoice, other] }, empty), {})
  assert.deepEqual(autoInvoicePatch(preview, { ...empty, repairId: 6 }), {})
  assert.deepEqual(autoInvoicePatch({ ...preview, items: [{ ...invoice, scan: invoice.scan.map(s => ({ ...s, page: null })) }] }, empty), {})
})

test('票面勾稽不符仅留金额待核对，单价预警和其他附件的问题不影响准确金额', () => {
  const empty = { title: '', description: '', amount: '' }
  const preview = { ...report, items: [invoice] }
  const issue = { code:'tax_sum_mismatch', attachmentId:invoice.id }
  assert.deepEqual(autoInvoicePatch({ ...preview, issues: [issue] }, empty),
    { title:'白板费用报账', description:'报销白板费用' })
  assert.equal(autoInvoicePatch({ ...preview, issues: [{ ...issue, attachmentId:6 },
    { ...issue, code:'unit_price_at_or_above_limit' }] }, empty).amount, '99.99')
})

const form = { amount: '500', title: '手写标题', description: '手写事由' }
const invoice = {
  id: 2, taskId: 20, version: 1, code: '', state: 'ready', name: '发票.pdf', pages: 2,
  voucher: { kind: 'invoice', totalCents: 9999 }, contract: null,
  scan: [
    { field: 'amountCents', value: '9999', page: 2, text: '价税合计 99.99' },
    { field: 'title', value: '白板费用报账', page: 1, text: '白板' },
    { field: 'description', value: '报销白板费用', page: 1, text: '白板' },
  ],
}
const contract = {
  id: 3, taskId: 30, version: 0, code: 'contract', state: 'ready', name: '合同.jpg', pages: 1,
  contract: { partyA: '示范学校', partyB: '教学公司', amountCents: 999999 }, voucher: null,
  scan: [
    { field: 'project', value: '教室改造', page: 1, text: '项目：教室改造' },
    { field: 'partyA', value: '示范学校', page: 1, text: '甲方：示范学校' },
    { field: 'partyB', value: '教学公司', page: 1, text: '乙方：教学公司' },
  ],
}
const report = { ruleVersion: 1, riskVersion: 3, items: [invoice, contract] }
const plan = scanPlan(report, form)
const apply = (...ids) => scanPatch(plan, ids, true)

test('只有采购角色的合同沿用原角色，不推定甲乙方', () => {
  const roles = { ...contract, contract: { partyA: null, partyB: null }, scan: [
    { field: 'buyer', value: '示范学校', page: 1, text: '采购人：示范学校' },
    { field: 'seller', value: '教学公司', page: 1, text: '供应商：教学公司' },
  ] }
  const candidates = scanPlan({ ...report, items: [roles] }, form)
  assert.deepEqual(scanPatch(candidates, ['3-buyer', '3-seller'], true),
    { description: '手写事由\n采购方：示范学校\n供应方：教学公司' })
})

test('逐字段显示原值、元金额、材料和页码，未确认、空选、陌生字段都不写表单', () => {
  const amount = plan.rows[0]
  assert.equal(amount.current, '500')
  assert.equal(amount.value, '99.99')
  assert.deepEqual(amount.sources, [{ attachmentId: 2, taskId: 20, name: '发票.pdf', page: 2, text: '价税合计 99.99' }])
  assert.deepEqual(scanPatch(plan, [amount.id], false), {})
  assert.deepEqual(apply(), {})
  assert.deepEqual(apply('2-amountCents', '3-projectCode'), {})
  assert.deepEqual(apply('2-amountCents', '2-description'), { amount: '99.99', description: '报销白板费用' })
  assert.deepEqual(apply('2-title'), { title: '白板费用报账' })
  assert.deepEqual(apply('3-project'), { title: '教室改造' })
  assert.match(scanConflict(plan, ['3-project', '2-title']), /只能选一项/)
})

test('甲乙方独立追加到手填或已采纳事由，保留原文和换行，不重复、不截断', () => {
  assert.deepEqual(apply('3-partyB'), { description: '手写事由\n乙方：教学公司' })
  assert.deepEqual(apply('3-partyB', '3-partyA', '2-description'), { description: '报销白板费用\n甲方：示范学校\n乙方：教学公司' })
  const next = scanPlan(report, { ...form, description: '原事由\n甲方：示范学校' })
  assert.deepEqual(scanPatch(next, ['3-partyA', '3-partyB'], true), { description: '原事由\n甲方：示范学校\n乙方：教学公司' })
  assert.deepEqual(scanPatch(next, ['2-description', '3-partyA'], true), { description: '报销白板费用\n甲方：示范学校' })
  const long = scanPlan(report, { ...form, description: '字'.repeat(999) })
  assert.match(scanConflict(long, ['3-partyB']), /1000/)
  assert.deepEqual(scanPatch(long, ['3-partyB'], true), {})
})

test('报修批复金额锁定，金额按分精确校验，错类、异常来源和合同金额禁止写入', () => {
  const repair = scanPlan(report, { ...form, repairId: 5 })
  assert.match(repair.rows[0].disabled, /锁定/)
  assert.deepEqual(scanPatch(repair, ['2-amountCents'], true), {})
  assert.deepEqual(scanPatch(repair, ['2-title'], true), { title: '白板费用报账' })
  const single = (changes, scan = invoice.scan) => scanPlan({ ...report, items: [{ ...invoice, ...changes, scan }] }, form)
  for (const bad of ['0', '009', '-100', '10.1', '1e4', '100000000000', '9998']) {
    assert.equal(single({}, [{ ...invoice.scan[0], value: bad }]).rows.length, 0)
  }
  for (const change of [{ state: 'failed' }, { code: 'receipt' }, { code: 'contract' }, { taskId: 0 },
    { voucher: { kind: 'receipt', totalCents: 9999 } }, contract]) assert.equal(single(change).rows.length, 0)
  for (const change of [{ page: 3 }, { field: 'projectCode' }, { text: '' }])
    assert.equal(single({}, [{ ...invoice.scan[0], ...change }]).rows.length, 0)
  const corrected = single({}, [{ ...invoice.scan[0], page: null, text: '经办人修正' }])
  assert.deepEqual(scanPatch(corrected, ['2-amountCents'], true), { amount: '99.99' })
})

test('多发票和多合同不混选，凭证切换、换件、修正、手改及规则变更均作废旧确认', () => {
  const multiple = scanPlan({ ...report, items: [...report.items, { ...invoice, id: 4 }, { ...contract, id: 5 }] }, form)
  assert.equal(multiple.notices.length, 1)
  assert.ok(multiple.batch.warning)
  assert.deepEqual(scanPatch(multiple, ['4-amountCents', '5-project'], true), {})
  assert.deepEqual(scanPatch(multiple, ['5-project'], true), { title: '教室改造' })
  assert.match(scanConflict(multiple, ['3-partyA', '5-partyB']), /同一份/)
  assert.deepEqual(scanPatch(multiple, ['2-amountCents', '4-amountCents'], true), {})
  assert.equal(scanPlan({ ...report, items: [invoice, { ...contract, state: 'running' }] }, form).rows.length, 0)
  for (const change of [{ code: 'voucher' }, { id: 42 }, { taskId: 45 }, { version: 2 }, { scan: invoice.scan.slice(1) }])
    assert.notEqual(scanPlan({ ...report, items: [{ ...invoice, ...change }, contract] }, form).key, plan.key)
  assert.notEqual(scanPlan({ ...report, ruleVersion: 2 }, form).key, plan.key)
  assert.notEqual(scanPlan({ ...report, riskVersion: 4 }, form).key, plan.key)
  for (const change of [{ title: '' }, { amount: '500.00' }, { description: '修改' }, { repairId: 2 }])
    assert.notEqual(scanPlan(report, { ...form, ...change }).key, plan.key)
  assert.equal(scanPlan(structuredClone(report), { ...form }).key, plan.key)
})

test('合并只汇总同批发票的价税合计，逐张可追溯，手写信息和维修金额受保护', () => {
  const first = { ...invoice, voucher: { ...invoice.voucher, number: '26111111111111111111' } }
  const other = { ...invoice, id: 8, taskId: 80, name: '另一张.pdf',
    voucher: { ...invoice.voucher, number:'26111111111111111112', totalCents: 2 },
    scan: [{ ...invoice.scan[0], value:'2', text:'合计0.02' }, { ...invoice.scan[1], value:'纸张费用报账' }] }
  const receipt = { ...invoice, id: 9, taskId: 90, code: 'receipt', voucher:{kind:'receipt',totalCents:10001} }
  const blank = { title:'', description:'', amount:'' }
  const multiple = { ...report, items:[first, other, receipt, contract], invoiceTotalCents:10001 }
  const { batch, key } = scanPlan(multiple,blank)
  assert.deepEqual(batch.patch, { amount:'100.01',title:'白板、纸张费用报账',description:'报销白板、纸张费用，共 2 张发票。' })
  assert.equal(batch.tickets[1].source.attachmentId,8)
  assert.equal(scanPlan(multiple,form).batch.comparison,'当前报账 ¥500.00，相差 ¥399.99')
  assert.deepEqual(scanPlan(multiple,form).batch.patch,{amount:'100.01'})
  assert.deepEqual(scanPlan(multiple,{...blank,repairId:4}).batch.patch,{})
  assert.deepEqual(autoInvoicePatch(multiple, blank),{})
  assert.deepEqual(scanPatch(scanPlan(multiple,blank),['2-amountCents'],true),{})
  for (const change of [{invoiceTotalCents:null},{invoiceTotalCents:9999},
    {items:[first,{...other,voucher:{...other.voucher,number:first.voucher.number}}]},
    {items:[first,{...other,scan:[]}]},{items:[first,other,{...receipt,code:'voucher',state:'failed',voucher:null}]},
    {items:[first,{...other,voucher:{...other.voucher,buyer:'乙校'}},{...receipt}],invoiceTotalCents:0},
    ...['duplicate_file','duplicate_invoice','duplicate_text','own_duplicate','duplicate_invoice_copy','multiple_invoices',
      'ambiguous_amount','line_amount_mismatch','tax_sum_mismatch','abnormal_invoice'].map(code=>({issues:[{code,attachmentId:8}]}))]){
    const changed=scanPlan({...multiple,...change},blank)
    assert.notEqual(changed.key,key)
    assert.deepEqual(changed.batch.patch,{})
    assert.ok(changed.batch.warning)
  }
  const oldCode = (ticket,invoiceCode) => ({ ...ticket, voucher:{...ticket.voucher,number:'12345678',invoiceCode} })
  const coded = { ...multiple,items:[oldCode(first,'1111111111'),oldCode(other,'2222222222')] }
  assert.equal(scanPlan(coded,blank).batch.patch.amount,'100.01')
  assert.deepEqual(scanPlan({...coded,items:[coded.items[0],oldCode(other,null)]},blank).batch.patch,{})
  assert.deepEqual(scanPlan({...multiple,items:[{...first,voucher:{...first.voucher,buyer:'甲校'}},
    {...other,voucher:{...other.voucher,buyer:'乙校'}}]},blank).batch.patch,{})
  assert.deepEqual(autoInvoicePatch({...report,items:[first],issues:[{code:'own_duplicate',attachmentId:2}]},blank),{})
})

test('采纳内容沿用原草稿和提交前的正式材料清单，不将建议或临时分类直接提交', () => {
  const patch = apply('2-amountCents', '3-project', '3-partyB')
  const draft = { ...form, ...patch, category: 'procurement', amountCents: toCents(patch.amount), ruleVersion: 9,
    attachments: [{ ...invoice, code: 'invoice' }, contract] }
  const rule = { category: draft.category, ruleVersion: 9, amountCents: draft.amountCents, requirements: [
    { code: 'voucher', min: 1, max: 1 }, { code: 'contract', min: 1, max: 1 },
  ] }
  assert.match(checkSubmission(draft, rule, { required: false }), /选择类型/)
  draft.attachments[0].code = 'voucher'
  assert.equal(checkSubmission(draft, rule, { required: false }), '')
  const payload = JSON.parse(JSON.stringify(draftPayload(draft)))
  assert.deepEqual(payload, { title: '教室改造', description: '手写事由\n乙方：教学公司', category: 'procurement',
    amountCents: 9999, materialCodes: ['voucher', 'contract'], attachmentIds: [2, 3], ruleVersion: 9 })
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkAmount, checkSource, checkSubmission, checkUpload, createDraftRequest, draftAction, draftPayload, fromClaim, selection, sameContent,
} from '../src/claim-drafts.ts'

const rule = { category:'procurement', amountCents:12345, ruleVersion:5, canSubmit:false,
  requirements:[{ code:'invoice', label:'发票', min:1, max:1 }, { code:'receipt', label:'签收单', min:0, max:2 }] }
const inputs = { category:rule.category, amountCents:rule.amountCents, ruleVersion:5,
  title:'凭证报销', description:'教研用品', attachments:[{ id:99, name:'凭证.png', size:741, code:'invoice' }] }
const funds = { required:true, year:2027, version:2, projects:[{ code:'OFFICE', balance:{ availableCents:12345 } }] }
const selected = { budgetYear:2027, budgetVersion:2, projectCode:'OFFICE' }

test('教师主按钮按阻断项逐步定位，与最后提交校验共用规则', () => {
  const formal = { ...rule, formal:true, confirmed:true }
  const draft = { ...inputs, ...selected }
  const next = (patch, policy = formal, budget = funds) => {
    const item = { ...draft, ...patch }
    const action = draftAction(item, policy, budget)
    assert.equal(action.hint, checkSubmission(item, policy, budget))
    return action
  }
  assert.equal(next({ amountCents:0 }).selector, '#draft-amount')
  assert.equal(next({ ruleVersion:4 }).kind, 'refresh')
  assert.equal(next({ title:'' }, { ...formal, confirmed:false }).kind, 'policy')
  assert.equal(next({ title:' ' }).selector, '#draft-title')
  assert.equal(next({ title:'', description:'' }).selector, '#draft-description')
  assert.equal(next({ description:'' }).selector, '#draft-description')
  assert.equal(next({ previousId:1 }).selector, '#draft-resubmission-note')
  assert.equal(next({ attachments:[{ id:42, code:'' }] }).selector, '[data-draft-code="42"]')
  assert.equal(next({ attachments:[] }).code, 'invoice')
  const receipts = [1,2,3].map(id => ({ id, code:'receipt' }))
  assert.equal(next({ attachments:receipts }).selector, '[data-draft-code="3"]')
  assert.equal(next({ attachments:receipts.slice(1) }).label, '补充发票')
  assert.equal(next({ attachments:Array(8).fill({ code:'receipt' }) }).kind, 'focus')
  assert.equal(next({ projectCode:'' }).selector, '#draft-project')
  assert.equal(next({}, formal, { required:true, projects:[] }).kind, 'budget')
  assert.equal(next({}).kind, 'submit')
})

test('正式档未确认只存草稿，补件说明独立保存并参与版本比较', () => {
  const formal = { ...rule, formal: true, confirmed: true }
  const budget = { required: false }
  const returned = { ...inputs, previousId: 4, resubmissionNote: '   ' }
  const revised = { ...returned, resubmissionNote: ' 补电子发票 ' }
  assert.match(checkSubmission(inputs, { ...formal, confirmed: false }, budget), /保存云草稿/)
  assert.equal(checkSubmission(inputs, formal, budget), '')
  assert.match(checkSubmission(returned, formal, budget), /补正说明/)
  assert.equal(checkSubmission(returned, rule, budget), '')
  assert.equal(checkSubmission(revised, formal, budget), '')
  assert.equal(draftPayload(revised).resubmissionNote, '补电子发票')
  assert.equal(draftPayload({ ...inputs, resubmissionNote: '无关' }).resubmissionNote, undefined)
  assert.equal(sameContent(returned, revised), false)
  const save = createDraftRequest()
  assert.notEqual(save(returned, 1).requestId, save(revised, 1).requestId)
})

test('可先保存材料，上传和金额边界与正式提交分开核对', () => {
  const file = { name:'材料.jpg', size:5 * 1024 * 1024 }
  assert.equal(checkUpload([file], 7), '')
  assert.ok(checkUpload([file], 8))
  assert.ok(checkUpload([{ ...file, size:file.size + 1 }], 0))
  assert.ok(checkUpload([{ ...file, name:'封面.jpg.exe' }], 0))
  assert.equal(checkAmount(''), '')
  assert.equal(checkAmount('999999999.99'), '')
  for (const value of ['-2', '1.001', '0', '1000000000']) assert.ok(checkAmount(value))
  const draft = { ...inputs, title:'', amountCents:0, ruleVersion:undefined, attachments:[{ ...inputs.attachments[0], code:'' }] }
  assert.deepEqual(draftPayload(draft).materialCodes, [''])
  assert.equal(draftPayload(draft).amountCents, 0)
  assert.ok(checkSubmission(draft, rule, funds))
})

test('退回单材料与来源锁定，编辑副本不影响历史档案', () => {
  const original = { ...inputs, id:49, state:'rejected', canResubmit:true,
    budget:{ year:2027, version:2, projectCode:'OFFICE' }, repair:{ id:19, amountCents:12345 }, category:'repair' }
  const draft = fromClaim(original)
  draft.attachments[0].code = 'receipt'
  assert.equal(original.attachments[0].code,'invoice')
  assert.equal(draft.previousId,49)
  assert.equal(draft.projectCode,'OFFICE')
  assert.equal(checkSource(draft,original.repair),'')
  assert.ok(checkSource({ ...draft, amountCents:50 },original.repair))
  assert.ok(checkSource(draft,{ ...original.repair, id:22 }))
  assert.throws(() => fromClaim({ ...original, canResubmit:false }))
})

test('云草稿只传原件编号及对应材料类型，复用同一版本与请求号', () => {
  const create = createDraftRequest()
  const draft = { ...inputs, ...selected }
  const a = create(draft,7)
  assert.equal(a.requestId,create(draft,7).requestId)
  assert.equal(a.version,7)
  assert.ok(!Object.hasOwn(a,'attachments'))
  assert.deepEqual(a.attachmentIds,[99])
  assert.deepEqual(a.materialCodes,['invoice'])
  assert.notEqual(create(draft,8).requestId,a.requestId)
  assert.notEqual(create({ ...draft,title:'调整' },7).requestId,a.requestId)
  assert.ok(sameContent({ ...draft, updatedAt:'2027-01-01', id:8 },draft))
  assert.ok(!sameContent({ ...draft, ruleVersion:6 },draft))
  assert.ok(!sameContent({ ...draft, budgetVersion:3 },draft))
  assert.ok(!sameContent({ ...draft, attachments:[{ id:1, code:'invoice' }] },draft))
})

test('材料过期、错类、缺失和超量均阻止提交，草稿仍可保存', () => {
  assert.equal(checkSubmission(inputs,rule,{ required:false }), '')
  assert.ok(checkSubmission({ ...inputs,ruleVersion:4 },rule,funds))
  assert.match(checkSubmission({ ...inputs,attachments:[] },rule,funds), /还缺/)
  assert.match(checkSubmission({ ...inputs,attachments:[{ code:'other' }] },rule,funds), /材料/)
  assert.match(checkSubmission({ ...inputs,attachments:[{ code:'invoice' },{ code:'invoice' }] },rule,funds), /最多/)
})

test('经费项目从有效选项选取，换版或超支时需重新核对', () => {
  assert.deepEqual(selection(funds,'OFFICE'),selected)
  assert.equal(selection(funds,'OLD'),undefined)
  assert.equal(selection({ required:false },'OFFICE'),undefined)
  const draft = { ...inputs, ...selected }
  assert.equal(checkSubmission(draft,rule,funds),'')
  assert.ok(checkSubmission(draft,rule,{ ...funds, year:2028 }))
  assert.ok(checkSubmission(draft,rule,{ ...funds, version:3 }))
  assert.match(checkSubmission(draft,rule,{ ...funds, projects:[{ code:'OFFICE',balance:{ availableCents:12344 } }] }),/不足/)
})

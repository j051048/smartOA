import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import * as domain from '../src/domain.ts'
import * as office from '../src/office.ts'
import * as budget from '../src/budget.ts'
import * as repairs from '../src/repairs.ts'
import * as scan from '../../shared/scan-fill.ts'
import * as previews from '../src/material-previews.ts'
import * as replies from '../src/correction-replies.ts'
import * as teacherEntry from '../../shared/teacher-entry.ts'
import * as resume from '../../shared/draft-resume.ts'

// 运行页面的实际表单逻辑，手动触发防抖定时器，控制响应返回顺序。
function form(api, draft) {
  const script = readFileSync(new URL('../src/pages/precheck/index.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const { outputText } = ts.transpileModule(script + '\nexport { amount, category, result, checking, files, updateFiles, submit, error, chooseProject, estimate, budgetIssue, refreshBudget, project, storeDraft, repair, loadError, title, description, syncDraft, reload, conflict, cloud, rejection, resubmissionNote, applyScan, scanMessage, scanForm, fileRules, step, showFiles, continueForm, review, dirty, autoBusy, saveError, recognize, previewEpoch, autoFill, automatic, undoScan, advance, guide, attachments, primaryLabel, previews, locateCorrection, replaceCorrection, fillTitle, applySentence, amountChanged, differences, compareCloud, applyMerge, failedTransfers, reconnect, editFromConfirmation, editFocus, editFile }', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  })
  const page = { user: { id: 1, roles: ['teacher'] } }
  const modules = {
    vue: { ...vue, onUnmounted(callback) { page.dispose = callback } },
    '@dcloudio/uni-app': { onLoad(callback) { page.load = callback }, onShow(callback) { page.show = callback }, onHide(callback) { page.hide = callback } },
    '@/domain': domain,
    '@/office': office,
    '@/budget': budget,
    '@/repairs': repairs,
    '@/material-previews': previews,
    '@/correction-replies': replies,
    '../../../../shared/teacher-entry': teacherEntry,
    '../../../../shared/draft-resume': resume,
    '../../../../shared/scan-fill': scan,
    '@/api': { listClaimDrafts: () => [], getBudgetOptions: () => ({ required: false }), ...api, errorText: err => err.message, requireUser: () => page.user, currentUser: () => page.user },
    '@/draft': { readDraft: () => draft, discardDraft() { page.discarded = true }, saveDraft(d) { page.saved = d } },
    '@/routing': { confirmAction: (_, text) => { page.confirmation = text; return page.agree ?? true },
      openDetail(id, replace, result) { page.opened = id; page.resultCard = [replace, result] } },
  }
  runInNewContext(outputText, {
    exports: page, require: name => modules[name], uni: { setNavigationBarTitle() {}, pageScrollTo({selector}){page.anchor=selector} },
    setTimeout(callback, delay) {
      const name = delay === 950 ? 'saveTimer' : 'timer'
      page[name] = callback
      return name
    },
    clearTimeout(name) { if (name) page[name] = undefined },
  })
  return page
}

const voucher = { code: 'voucher', label: '凭证', min: 1, max: 8 }
const invoice = { code: 'invoice', label: '发票', min: 1, max: 2 }
const policy = { ruleVersion: 1, requirements: [voucher] }

function scanned(id, code = '', cents = '250000', version = 1) {
  return { items: [{ id, code, taskId: 51, pages: 1, state: 'ready', version, name: 'invoice.pdf',
    voucher: { kind: 'invoice', totalCents: Number(cents) }, scan: [
      { field: 'amountCents', value: cents, page: 1, text: '价税合计' },
      { field: 'title', value: '运维服务报账', page: 1, text: '运维服务' },
      { field: 'description', value: '采购运维服务', page: 1, text: '运维服务' },
    ] }] }
}

test('首页续填只读取指定草稿，不把缺失、错号或无版本的返回当成新草稿', async () => {
  for (const linked of [null, { id:22,version:1 }, { id:23,version:0 }]) {
    const page = form({ getClaimDraft: id => { assert.equal(id,23); return linked } })
    await page.load({ cloudId:'23' })
    assert.match(page.loadError.value, /草稿信息有变化/)
    assert.equal(page.cloud.value, undefined)
    assert.equal(page.saveTimer, undefined)
  }
  const switched = form({ getClaimDraft: async () => cloud })
  const load = switched.load({ cloudId:'23' })
  switched.user = { id:2, roles:['teacher'] }
  await load
  assert.match(switched.loadError.value, /登录身份已变化/)
  assert.equal(switched.title.value,'')
  assert.equal(switched.cloud.value,undefined)
})

test('新上传发票自动补全，缺件直接指定签收单上传，齐件后才能确认提交', async () => {
  const receipt = { code: 'receipt', label: '签收单', min: 1, max: 2 }
  const submitted = []
  const page = form({
    precheck: () => ({ ...policy, requirements: [invoice, receipt] }),
    submitClaim(data) { submitted.push(data); return { id: 123 } },
  })
  await page.load({ scan: 'invoice' })
  assert.equal(page.primaryLabel.value, '直接手填')
  page.updateFiles([{ id: 50 }])
  assert.equal(page.primaryLabel.value, '下一步 · 核对信息')
  page.autoFill(scanned(51))
  assert.equal(page.amount.value, '')
  page.recognize(50, 'invoice')
  page.autoFill(scanned(50))
  assert.equal(page.amount.value, '2500.00')
  assert.equal(page.title.value, '运维服务报账')
  assert.equal(page.description.value, '采购运维服务')
  await page.timer()
  await page.advance()
  assert.equal(page.primaryLabel.value, '补充签收单')
  page.attachments.value = { completeMaterial: code => { assert.equal(code, 'receipt'); page.updateFiles([...page.files.value, { id: 82, code }]) } }
  await page.advance()
  assert.equal(page.step.value, 2)
  assert.equal(page.primaryLabel.value, '下一步 · 确认提交')
  await page.advance()
  assert.equal(page.step.value, 3)
  assert.equal(submitted.length, 0)
  await page.submit()
  assert.equal(submitted[0].amountCents, 250000)
  assert.deepEqual([...submitted[0].materialCodes], ['invoice', 'receipt'])
})

test('确认页退回金额、事由或附件会保留其余内容，修改后重新预检并再次确认', async () => {
  const sent=[]
  const page=form({precheck:()=>policy,submitClaim(data){sent.push(data);return { id:9 }}})
  await page.load({})
  page.continueForm()
  page.title.value='购置耗材'
  page.description.value='年级组使用'
  page.amount.value='120.00'
  page.updateFiles([{id:31,code:'voucher'},{id:49,code:'voucher'}])
  await page.timer()
  await page.review()
  assert.equal(page.step.value,3)
  await page.editFromConfirmation(23)
  assert.equal(page.step.value,3)
  await page.editFromConfirmation(49)
  assert.equal(page.anchor,'#attachment-49')
  assert.equal(page.editFile.value,49)
  assert.equal(page.step.value,2)
  await page.review()
  const staleSubmit=page.submit()
  await page.editFromConfirmation('amount')
  await staleSubmit
  assert.equal(page.editFocus.value,'#claim-amount')
  assert.equal(page.anchor,'#claim-amount')
  assert.equal(page.confirmation,undefined)
  assert.equal(page.title.value,'购置耗材')
  page.amount.value='0'
  await page.advance()
  assert.equal(page.step.value,2)
  page.amount.value='151.50'
  await page.timer()
  await page.review()
  await page.editFromConfirmation('description')
  assert.equal(page.editFocus.value,'#claim-description')
  assert.equal(page.description.value,'年级组使用')
  page.description.value='教研活动'
  await page.review()
  assert.equal(page.step.value,3)
  assert.equal(sent.length,0)
  await page.submit()
  assert.equal(sent.length,1)
  assert.equal(sent[0].amountCents,15150)
  assert.deepEqual([...sent[0].attachmentIds],[31,49])
  assert.equal(sent[0].description,'教研活动')
})

test('确认页不允许编辑已验收的维修金额，切换账号不执行旧定位',async()=>{
  const page=form({})
  await page.load({})
  page.repair.value={id:11}
  page.step.value=3
  await page.editFromConfirmation('amount')
  assert.equal(page.step.value,3)
  page.user={id:2,roles:['teacher']}
  await page.editFromConfirmation('description')
  assert.equal(page.step.value,3)
  assert.equal(page.anchor,undefined)
  assert.match(page.loadError.value,/登录身份已变化/)
})

test('人工清空、修改、撤销、换票、二次核对和多票到达均不覆盖手填字段', async () => {
  const page = form({ precheck: () => policy })
  await page.load({})
  page.title.value = '已手动输入'
  page.title.value = ''
  page.updateFiles([{ id: 80 }])
  page.autoFill(scanned(80))
  assert.equal(page.title.value, '')
  page.description.value = '经办教师填写'
  page.autoFill(scanned(80, '', '3500', 2))
  assert.equal(page.amount.value, '35.00')
  page.undoScan()
  page.autoFill(scanned(80, '', '3600', 3))
  assert.equal(page.amount.value, '')
  page.updateFiles([{ id: 81 }])
  page.autoFill(scanned(81))
  assert.equal(page.amount.value, '2500.00')
  page.updateFiles([{ id: 82 }])
  assert.equal(page.amount.value, '')
  page.autoFill(scanned(81))
  assert.equal(page.amount.value, '')
  page.autoFill(scanned(82))
  page.updateFiles([{ id: 82 }, { id: 83 }])
  page.autoFill({ items: [...scanned(82).items, ...scanned(83).items] })
  assert.equal(page.amount.value, '')
  assert.equal(page.description.value, '经办教师填写')
  assert.equal(page.title.value, '')
})

test('未核定档无须先填标题事由，保存指定版本并提醒一次，核定后回到必填项', async () => {
  const requests = []
  let confirmed = false
  const page = form({
    precheck: () => ({ ...policy, ruleVersion: confirmed ? 7 : 6, formal: true, confirmed }),
    createClaimDraft(data) { requests.push(data.ruleVersion); return cloud },
    remindClaimPolicy(id, version) { requests.push([id, version]); return { state: 'already', ruleVersion: 6 } },
  })
  await page.load({})
  await page.advance()
  page.amount.value = '2500.00'
  await page.timer()
  assert.equal(page.primaryLabel.value, '保存并提醒管理员')
  await page.advance()
  assert.deepEqual(requests, [6, [23, 3]])
  assert.equal(page.primaryLabel.value, '刷新材料清单')
  await page.advance()
  assert.equal(requests.length, 2)
  assert.equal(page.step.value, 2)
  confirmed = true
  await page.advance()
  assert.equal(page.primaryLabel.value, '填写报账事由')
  await page.advance()
  assert.equal(page.anchor, '#claim-description')
  page.description.value = '核对后补充用途'
  page.fillTitle()
  assert.equal(page.title.value, page.description.value)
  page.title.value = ''
  assert.equal(page.primaryLabel.value, '填写报账标题')
  await page.advance()
  assert.equal(page.anchor, '#claim-title')
})

test('草稿保存失败不发提醒，重试遇到制度变更只刷新清单，不代为提交', async () => {
  let saved = false, count = 0
  const page = form({
    precheck: () => ({ ...policy, formal: true, confirmed: !!count, ruleVersion: count + 1 }),
    createClaimDraft() { if (!saved) throw new Error('断网'); return cloud },
    remindClaimPolicy() { count++; return { state: 'changed', ruleVersion: 2 } },
  })
  await page.load({})
  page.continueForm()
  page.amount.value = '100'
  await page.timer()
  await page.advance()
  assert.match(page.saveError.value, /断网/)
  assert.equal(count, 0)
  saved = true
  await page.advance()
  assert.equal(count, 1)
  assert.equal(page.step.value, 2)
  assert.equal(page.result.value.ruleVersion, 2)
})

test('维修草稿带入最终批复，照片不抵报账材料，本机保存和退回重提延续同一工单', async () => {
  const repair = { id: 26, no: 'WX-0026', amountCents: 42000, files: [{ id: 2, name: '完工.png', size: 100 }] }
  const bill = { title: '投影仪维修', description: '配件 320，人工 100', repairId: 26, category: 'repair', amountCents: 42000, source: repair }
  const inputs = []
  const api = {
    precheck: () => policy,
    getRepairDraft: () => bill,
    submitClaim(data) { inputs.push(data); return { id: 18 } },
  }
  const page = form(api)
  await page.load({ repairId: '26' })
  await page.timer()
  assert.equal(page.amount.value, '420.00')
  assert.equal(page.category.value, 'repair')
  assert.equal(page.repair.value.no, repair.no)
  assert.equal(page.files.value.length, 0)
  page.updateFiles([{ id: 6, name: '发票.pdf', size: 103 }])
  page.applyScan({amount:'400.00'})
  assert.equal(page.amount.value,'420.00')
  assert.equal(page.scanForm.value.repairId,26)
  page.storeDraft()
  assert.equal(page.saved.repairId, 26)
  const restored = form(api, page.saved)
  await restored.load({ draft: '1' })
  await restored.timer()
  await restored.submit()
  assert.equal(inputs[0].repairId, 26)
  assert.equal(inputs[0].amountCents, 42000)
  assert.deepEqual([...inputs[0].attachmentIds], [6])
  const stale = form(api, { ...page.saved, amountCents: 48000 })
  await stale.load({ draft: '1' })
  assert.match(stale.loadError.value, /维修批复/)
  const returned = form({ ...api, getClaim: () => ({
    ...page.saved, repair, state:'rejected', submitterId:1, canResubmit:true, records:[],
  }) })
  await returned.load({ previousId:'18' })
  await returned.timer()
  await returned.submit()
  assert.equal(inputs[1].previousId, 18)
  assert.equal(inputs[1].repairId, 26)
})

test('金额和类别变化时仅接收最新预检，金额清空后不再请求', async () => {
  let finishOld
  const page = form({
    precheck(category, amountCents) {
      if (category === 'procurement') return new Promise(resolve => { finishOld = resolve })
      assert.equal(amountCents, 120)
      return { ...policy, ruleVersion: 2 }
    },
  })
  await page.load({})
  page.amount.value = '1'
  const old = page.timer()
  page.amount.value = '1.20'
  page.category.value = 'travel'
  await page.timer()
  finishOld(policy)
  await old
  assert.equal(page.result.value.ruleVersion, 2)
  assert.equal(page.checking.value, false)
  page.amount.value = ''
  assert.equal(page.result.value, undefined)
  assert.equal(page.timer, undefined)
})

test('补件草稿重提遇到版本冲突后重新预检，保留文件并阻止缺件提交', async () => {
  const draft = {
    title: '采购', description: '测试', amountCents: 120, category: 'procurement',
    previousId: 8, requestId: 'mp-2026-123456', ruleVersion: 1,
    attachments: [{ id: 5, name: 'a.pdf', size: 100, code: voucher.code, label: voucher.label }],
  }
  const submissions = []
  const page = form({
    getClaim: () => ({ ...draft, state: 'rejected', submitterId: 1, canResubmit: true, records: [] }),
    precheck: () => submissions.length ? { ruleVersion: 2, requirements: [voucher, invoice] } : policy,
    submitClaim(input) {
      submissions.push(input)
      if (submissions.length === 1) throw Object.assign(new Error('规则已变更'), { status: 409 })
      return { id: 9 }
    },
  }, draft)
  await page.load({ draft: '1' })
  await page.timer()
  await page.submit()
  assert.equal(submissions[0].requestId, draft.requestId)
  for (const key of ['budgetYear', 'budgetVersion', 'projectCode']) assert.ok(!(key in submissions[0]))
  assert.equal(submissions[0].previousId, 8)
  assert.equal(page.result.value.ruleVersion, 2)
  assert.match(page.error.value, /已重新预检/)
  assert.equal(page.files.value[0].id, 5)
  assert.equal(page.discarded, undefined)
  await page.submit()
  assert.match(page.error.value, /发票 缺 1 份/)
  assert.equal(submissions.length, 1)
  page.updateFiles([...page.files.value, { id: 3, name: 'b.pdf', size: 100, code: invoice.code }])
  await page.submit()
  assert.equal(submissions[1].ruleVersion, 2)
  assert.notEqual(submissions[1].requestId, draft.requestId)
  assert.deepEqual([...submissions[1].attachmentIds], [5, 3])
  assert.deepEqual([...submissions[1].materialCodes], ['voucher', 'invoice'])
  assert.equal(page.opened, 9)
  assert.equal(page.discarded, true)
})

test('退回单草稿保留合同分类并按最新版本重新提交，合同不能替代普通凭证', async () => {
  const contract = { code: 'contract', label: '合同', min: 0, max: 2 }
  const draft = {
    title: '采购', description: '测试', amountCents: 200000, category: 'procurement',
    previousId: 6, requestId: 'mp-2026-123456', ruleVersion: 3,
    attachments: [{ id: 9, name: '合同.pdf', size: 500, code: 'contract', label: '合同' }],
  }
  let submitted
  const page = form({
    getClaim: () => ({ ...draft, state: 'rejected', submitterId: 1, canResubmit: true, records: [] }),
    precheck: () => ({ ruleVersion: 4, requirements: [voucher, contract] }),
    submitClaim(input) { submitted = input; return { id: 12 } },
  }, draft)
  await page.load({ draft: '1' })
  await page.timer()
  await page.submit()
  assert.equal(submitted, undefined)
  assert.match(page.error.value, /凭证 缺 1 份/)
  page.updateFiles([...page.files.value, { id: 10, name: '发票.pdf', size: 100 }])
  await page.submit()
  assert.equal(submitted.previousId, 6)
  assert.equal(submitted.ruleVersion, 4)
  assert.deepEqual([...submitted.attachmentIds], [9, 10])
  assert.deepEqual([...submitted.materialCodes], ['contract', 'voucher'])
  assert.equal(page.opened, 12)
})

const draft = {
  title: '采购', description: '测试', amountCents: 500, category: 'procurement',
  requestId: 'mp-2026-123456', ruleVersion: 1,
  attachments: [{ id: 5, name: '凭证.pdf', size: 100, code: voucher.code, label: voucher.label }],
}
const selection = { budgetYear: 2026, budgetVersion: 1, projectCode: 'KY' }

test('填事由可带出标题，已手填或主动清空不再回填', async () => {
  const page = form({ precheck: () => policy })
  await page.load({})
  page.description.value = '教研活动耗材。用于公开课'
  page.fillTitle()
  assert.equal(page.title.value, '教研活动耗材')
  page.description.value = '语文备课资料'
  page.fillTitle()
  assert.equal(page.title.value, '语文备课资料')
  page.title.value = '我的标题'
  page.fillTitle()
  assert.equal(page.title.value, '我的标题')
  page.title.value = ''
  page.fillTitle()
  assert.equal(page.title.value, '')
})

test('退回换件后只看上版原件，沿用原件才跳至预审页行，切换身份后失效', async () => {
  const page = form({
    getClaim: () => ({ ...draft, state: 'rejected', canResubmit: true, submitterId: 1, records: [], resubmissionNote: '【回复1】上轮说明' }),
    precheck: () => policy,
  })
  await page.load({ previousId: 12 })
  assert.equal(page.resubmissionNote.value, '')
  const actions = []
  page.attachments.value = { previewPrevious: id => actions.push(['previous', id]), replaceMaterial: id => actions.push(['replace', id]) }
  page.previews.value = { locateCorrection: (...coords) => { actions.push(['preview', ...coords]); return true } }
  const hint = { attachmentId: 5, page: 2, line: 22 }
  page.locateCorrection(hint)
  page.replaceCorrection(5)
  page.updateFiles([{ ...draft.attachments[0], id: 9 }])
  page.locateCorrection(hint)
  page.locateCorrection({ attachmentId: 9 })
  page.user = { id: 6, roles: ['teacher'] }
  page.locateCorrection(hint)
  assert.deepEqual(actions, [['preview',5,2,22], ['replace',5], ['previous',5]])
})

test('补正采纳新金额前确认，取消保留整单，接受后重算且提示金额变化', async () => {
  const page = form({
    getClaim: () => ({ ...draft, state: 'rejected', canResubmit: true, submitterId: 1, records: [] }),
    precheck: () => policy,
  })
  await page.load({ previousId: 12 })
  await page.timer()
  page.agree = false
  await page.applyScan({ amount: '7.00', title: '新标题' })
  assert.match(page.confirmation, /5\.00.*7\.00/)
  assert.equal(page.title.value, draft.title)
  assert.equal(page.amountChanged.value, false)
  await page.applySentence({ amount: '8.00', title: '第二标题' })
  assert.match(page.confirmation, /5\.00.*8\.00/)
  assert.equal(page.title.value, draft.title)
  page.agree = true
  await page.applyScan({ amount: '6.00' })
  assert.equal(page.amount.value, '6.00')
  assert.equal(page.amountChanged.value, true)
})
function options(version = 1, availableCents = 700) {
  const balance = { limitCents: 1000, heldCents: 100, spentCents: 900 - availableCents, availableCents }
  return { year: 2026, version, required: true, warningPercent: 80,
    projects: [{ code: 'KY', name: '科研', balance }, { code: 'JS', name: '教室', balance }] }
}

test('整数分计算警戒线，已用和占用合并，恰好用完允许，超出一分阻止提交', async () => {
  const submissions = []
  const page = form({ getBudgetOptions: options, precheck: () => policy,
    submitClaim(input) { submissions.push(input); return { id: 10 } } }, draft)
  await page.load({ draft: '1' })
  await page.timer()
  await page.submit()
  assert.match(page.budgetIssue.value, /选择/)
  page.chooseProject('KY')
  page.amount.value = '4.99'
  assert.equal(page.estimate.value.warning, false)
  page.amount.value = '5.00'
  assert.equal(page.estimate.value.warning, true)
  assert.equal(page.estimate.value.after, 200)
  page.amount.value = '7.01'
  await page.submit()
  assert.match(page.budgetIssue.value, /超出.*0\.01/)
  assert.equal(submissions.length, 0)
  page.amount.value = '7'
  assert.equal(page.estimate.value.after, 0)
  await page.submit()
  assert.match(page.confirmation, /预警线/)
  for (const [key, value] of Object.entries(selection)) assert.equal(submissions[0][key], value)
  assert.equal(page.opened, 10)
})

test('预算加载异常、缺年度、缺项目和零余额均拦截，刷新后可继续填写', async () => {
  let plan
  const page = form({
    getBudgetOptions() { if (!plan) throw new Error('离线'); return plan },
    precheck: () => policy,
    submitClaim: () => ({ id: 10 }),
  }, draft)
  await page.load({ draft: '1' })
  await page.timer()
  await page.submit()
  assert.match(page.budgetIssue.value, /离线/)
  assert.equal(page.opened, undefined)
  plan = { ...options(0), projects: [] }
  await page.refreshBudget()
  assert.match(page.budgetIssue.value, /尚未发布/)
  plan = { ...options(), projects: [] }
  await page.refreshBudget()
  assert.match(page.budgetIssue.value, /尚未分配/)
  plan = options(1, 0)
  await page.refreshBudget()
  page.chooseProject('KY')
  assert.match(page.budgetIssue.value, /暂无可用/)
  plan = options()
  await page.refreshBudget()
  assert.equal(page.budgetIssue.value, '')
  await page.submit()
  assert.equal(page.opened, 10)
})

test('退回重提重新选项目，草稿保留选择不保存余额，跨年度不沿用旧项目', async () => {
  const previous = { ...draft, state: 'rejected', submitterId: 1, canResubmit: true, records: [],
    budget: { state: 'released', year: 2026, version: 1, projectCode: 'KY' } }
  let plan = options()
  const api = { getClaim: () => previous, getBudgetOptions: () => plan, precheck: () => policy }
  const page = form(api)
  await page.load({ previousId: 13 })
  await page.timer()
  assert.equal(page.project.value, undefined)
  page.chooseProject('KY')
  page.storeDraft()
  const saved = JSON.parse(JSON.stringify(page.saved))
  assert.deepEqual(saved.budgetSelection, selection)
  assert.equal(saved.previousId, 13)
  plan = { ...options(), year: 2027 }
  const next = form(api, saved)
  await next.load({ draft: '1' })
  assert.equal(next.project.value, undefined)
  assert.match(next.budgetIssue.value, /重新选择/)
})

test('余额竞争、版本冲突后刷新并保留表单，无自动重试，换版本重新生成请求号', async () => {
  const submissions = []
  const page = form({
    getBudgetOptions: () => [options(), options(1, 400), options(2)][submissions.length],
    precheck: () => policy,
    submitClaim(input) {
      submissions.push(input)
      if (submissions.length <= 2) throw Object.assign(new Error('经费更新'), { status: 409 })
      return { id: 14 }
    },
  }, { ...draft, budgetSelection: selection })
  await page.load({ draft: '1' })
  await page.timer()
  await page.submit()
  assert.equal(submissions[0].requestId, draft.requestId)
  assert.match(page.budgetIssue.value, /超出/)
  assert.equal(page.project.value.code, 'KY')
  await page.submit()
  assert.equal(submissions.length, 1)
  page.amount.value = '4'
  await page.submit()
  assert.match(page.budgetIssue.value, /重新选择/)
  assert.equal(page.amount.value, '4')
  assert.equal(page.files.value[0].id, 5)
  assert.equal(submissions.length, 2)
  page.chooseProject('KY')
  await page.submit()
  assert.equal(submissions[2].budgetVersion, 2)
  assert.equal(submissions[2].title, draft.title)
  assert.notEqual(submissions[2].requestId, submissions[1].requestId)
  assert.equal(page.opened, 14)
})

const cloud = { ...draft, id: 23, version: 3, createdAt: '2026-12-01T08:00:00Z', updatedAt: '2026-12-01T08:00:00Z' }

test('另一端更改标题，本端填写事由，核对后保留两边并使用最新版本保存', async () => {
  const writes=[]
  let current=cloud
  const page=form({
    getClaimDraft:()=>current, precheck:()=>policy,
    updateClaimDraft(id,data) {
      writes.push(data)
      if(data.version!==current.version)throw Object.assign(new Error('版本过期'),{status:409})
      return {...current,...data,version:current.version+1}
    },
  })
  await page.load({cloudId:23})
  await page.timer()
  current={...cloud,version:4,title:'Web 更新标题'}
  page.description.value='小程序填写用途'
  await page.syncDraft()
  await page.advance()
  assert.equal(page.title.value,current.title)
  assert.equal(page.description.value,'小程序填写用途')
  assert.equal(page.conflict.value,'')
  assert.equal(page.result.value.ruleVersion,1)
  await page.saveTimer()
  assert.deepEqual(writes.map(w=>w.version),[3,4])
  assert.equal(page.dirty.value,false)
})

test('跨端冲突按字段选择，未选完不能覆盖，金额和经费重新预检',async()=>{
  let current=cloud
  const page=form({getClaimDraft:()=>current,precheck:()=>policy,
    updateClaimDraft(){throw Object.assign(new Error('版本过期'),{status:409})}})
  await page.load({cloudId:23})
  await page.timer()
  current={...cloud,version:5,title:'Web 标题',amountCents:900}
  page.title.value='本端标题'
  page.amount.value='8.80'
  await page.timer()
  await page.syncDraft()
  await page.compareCloud()
  assert.equal(page.differences.value.length,2)
  page.differences.value.find(r=>r.key==='title').choice='local'
  await page.applyMerge()
  assert.ok(page.conflict.value)
  page.differences.value.find(r=>r.key==='amountCents').choice='cloud'
  await page.applyMerge()
  assert.equal(page.title.value,'本端标题')
  assert.equal(page.amount.value,'9.00')
  assert.equal(page.cloud.value.version,5)
  assert.equal(page.result.value.ruleVersion,1)
})

test('上传失败检测优先于确认提交，网络恢复沿用未决请求号',async()=>{
  const attempts=[]
  const page=form({precheck:()=>policy,
    createClaimDraft(data){
      attempts.push(data.requestId)
      if(attempts.length===1) throw new Error('断网')
      return cloud
    }})
  await page.load({})
  page.title.value='新单'
  page.failedTransfers.value=1
  await page.advance()
  assert.equal(page.anchor,'#claim-files')
  page.failedTransfers.value=0
  await page.syncDraft()
  page.reconnect({isConnected:true})
  await page.saveTimer()
  assert.equal(attempts.length,2)
  assert.equal(attempts[0],attempts[1])
})

test('先分类扫描后按金额预检，手选预算保留，未选内容不覆盖，云草稿可续填并提交', async () => {
  const saves=[],checks=[],submits=[]
  const api={
    precheck(category,cents){checks.push(cents);return {...policy,requirements:[invoice]}},
    getBudgetOptions:options,
    createClaimDraft(data){saves.push(data);return cloud},
    submitClaimDraft(id,data){submits.push([id,data.version]);return {id:41}},
  }
  const page=form(api)
  await page.load({})
  assert.deepEqual(Array.from(page.fileRules.value,r=>r.code),['invoice','receipt','contract'])
  page.updateFiles([{id:9,name:'发票.jpg',size:123,code:'invoice',label:'发票'}])
  page.title.value='原题'
  page.applyScan({amount:'7.01',description:'教学用品\n乙方：供应商'})
  assert.equal(page.anchor,'#claim-entry')
  assert.equal(page.project.value,undefined)
  await page.timer()
  assert.deepEqual(Array.from(page.fileRules.value,r=>r.code),['invoice'])
  page.chooseProject('KY')
  assert.match(page.budgetIssue.value,/超出/)
  await page.submit()
  assert.equal(page.opened,undefined)
  page.applyScan({amount:'1.15'})
  assert.equal(page.result.value,undefined)
  assert.equal(page.estimate.value.after,585)
  await page.timer()
  await page.syncDraft()
  assert.deepEqual(checks,[701,115])
  assert.equal(saves[0].amountCents,115)
  assert.equal(saves[0].title,'原题')
  assert.equal(saves[0].description,'教学用品\n乙方：供应商')
  assert.equal(saves[0].projectCode,'KY')
  assert.deepEqual([...saves[0].materialCodes],['invoice'])
  const next=form({...api,getClaimDraft:()=>({...cloud,...saves[0],attachments:page.files.value})})
  await next.load({cloudId:23})
  await next.timer()
  assert.equal(next.amount.value,'1.15')
  assert.equal(next.description.value,saves[0].description)
  await next.submit()
  assert.deepEqual(submits,[[23,3]])
  assert.equal(next.opened,41)
})

test('扫描金额不放宽正式制度与退回补正，预分类不适用时可按正式规则重选',async()=>{
  const submits=[]
  const page=form({
    getClaim:()=>({...draft,state:'rejected',canResubmit:true,submitterId:1,records:[]}),
    precheck:()=>({...policy,formal:true,confirmed:true}),
    submitClaim(input){submits.push(input);return {id:32}},
  })
  await page.load({previousId:12})
  page.amount.value=''
  page.updateFiles([{id:80,code:'invoice',name:'票.pdf',size:300}])
  page.applyScan({amount:'2.03'})
  await page.timer()
  assert.equal(page.fileRules.value[0].code,'voucher')
  await page.submit()
  assert.match(page.error.value,/补正说明/)
  page.resubmissionNote.value='补充发票'
  await page.submit()
  assert.match(page.error.value,/类别/)
  page.updateFiles([{...page.files.value[0],code:'voucher'}])
  await page.submit()
  assert.equal(submits.length,1)
  assert.equal(submits[0].amountCents,203)
  assert.equal(submits[0].previousId,12)
  assert.equal(submits[0].resubmissionNote,'补充发票')
  assert.deepEqual(page.resultCard, [true, 'submitted'])
})

test('未确认档可云存，正式补件必填说明，改说明后升版再提交', async () => {
  let confirmed = false
  const saved = [], submissions = []
  const api = {
    getClaim: () => ({ ...draft, canResubmit: true, state: 'rejected', submitterId: 1, records: [] }),
    precheck: () => ({ ...policy, formal: true, confirmed }),
    createClaimDraft(data) { saved.push(data); return cloud },
    updateClaimDraft(id, data) { saved.push(data); return { ...cloud, version: 4 } },
    submitClaimDraft(id, data) { submissions.push(data); return { id: 102 } },
  }
  const page = form(api)
  await page.load({ previousId: 42 })
  await page.timer()
  await page.submit()
  assert.match(page.error.value,/尚未确认/)
  await page.syncDraft()
  assert.equal(saved.length,1)
  confirmed = true
  const restored = form({ ...api, getClaimDraft: () => ({ ...cloud, previousId: 42, resubmissionNote:'补充发票' }) })
  await restored.load({ cloudId: 23 })
  await restored.timer()
  assert.equal(restored.resubmissionNote.value,'补充发票')
  restored.resubmissionNote.value = '  '
  await restored.submit()
  assert.match(restored.error.value,/补正说明/)
  assert.equal(submissions.length,0)
  restored.resubmissionNote.value = ' 校对票面金额 '
  restored.storeDraft()
  assert.equal(restored.saved.resubmissionNote,'校对票面金额')
  await restored.submit()
  assert.equal(saved[1].resubmissionNote,'校对票面金额')
  assert.equal(submissions[0].version,4)
})

test('只上传图片即可跨端保存，保存响应丢失后重试沿用相同编号，最新改动再按版本保存', async () => {
  const attempts = [], updates = []
  const page = form({
    createClaimDraft(data) {
      attempts.push(data)
      if (attempts.length === 1) throw new Error('离线')
      return { ...cloud, version: 1 }
    },
    updateClaimDraft(id, data) {
      updates.push({ id, ...data })
      return { ...cloud, version: 2 }
    },
  })
  await page.load({})
  page.updateFiles([{ id: 11, name: '照片.jpg', size: 125 }])
  await page.syncDraft()
  assert.match(page.error.value, /重试保存/)
  assert.equal(attempts[0].amountCents, 0)
  assert.deepEqual([...attempts[0].attachmentIds], [11])
  assert.deepEqual([...attempts[0].materialCodes], [''])
  page.title.value = '恢复后再补事由'
  await page.syncDraft()
  assert.equal(attempts[0].requestId, attempts[1].requestId)
  assert.equal(updates[0].id, cloud.id)
  assert.equal(updates[0].version, 1)
  assert.equal(updates[0].title, page.title.value)
  assert.notEqual(updates[0].requestId, attempts[0].requestId)
  assert.equal(page.cloud.value.version, 2)
})

test('另一端已更新，保存冲突保留本地修改，用户确认后恢复最新表单再按现行规则预检', async () => {
  let version = 3
  const page = form({
    getClaimDraft: () => ({ ...cloud, version, title: '云端草稿' + version, ...selection }),
    getBudgetOptions: options, precheck: () => policy,
    updateClaimDraft: () => { throw Object.assign(new Error('版本冲突'), { status: 409 }) },
  })
  await page.load({ cloudId: '23' })
  assert.equal(page.project.value.code, 'KY')
  await page.timer()
  version = 4
  page.title.value = '本端修改'
  await page.syncDraft()
  assert.equal(page.title.value, '本端修改')
  assert.match(page.conflict.value, /已保留/)
  await page.reload()
  assert.equal(page.cloud.value.version, 4)
  assert.equal(page.title.value, '云端草稿4')
  assert.equal(page.conflict.value, '')
  assert.equal(page.result.value, undefined)
  await page.timer()
  assert.equal(page.result.value.ruleVersion, 1)
})

test('首页继续补件直达核对页，沿用当前云端版本与退回意见', async () => {
  const page = form({
    getClaimDraft: () => ({ ...cloud, previousId:42, title:'跨端补件', version:6 }),
    getClaim: () => ({ ...cloud, id:42, state:'rejected', submitterId:1, canResubmit:true,
      records:[{ decision:'rejected', opinion:'补签收单' }] }),
    listClaimDrafts: () => { throw new Error('已有编号，无需加载草稿列表') },
  })
  await page.load({ cloudId:'23' })
  assert.equal(page.loadError.value,'')
  assert.equal(page.step.value,2)
  assert.equal(page.cloud.value.version,6)
  assert.equal(page.title.value,'跨端补件')
  assert.equal(page.rejection.value,'补签收单')
})

test('补件优先继续同源云草稿，按当前分类保存后提交该版本，超时重试不再修改草稿', async () => {
  const history = { ...cloud, id: 42, state: 'rejected', submitterId: 1, canResubmit: true,
    records: [{ decision: 'rejected', opinion: '补充发票' }] }
  const updates = [], submissions = []
  const page = form({
    getClaim: () => history,
    listClaimDrafts: () => [{ ...cloud, id: 19 }, { ...cloud, previousId: 42, title: '电脑端补件' }],
    precheck: () => ({ ruleVersion: 2, requirements: [invoice] }),
    updateClaimDraft(id, data) { updates.push({ id, ...data }); return { ...cloud, version: 4 } },
    submitClaimDraft(id, data) {
      submissions.push({ id, version: data.version })
      if (submissions.length === 1) throw new Error('连接中断')
      return { id: 44 }
    },
  })
  await page.load({ previousId: '42' })
  await page.timer()
  assert.equal(page.title.value, '电脑端补件')
  assert.equal(page.rejection.value, '补充发票')
  await page.submit()
  assert.equal(submissions.length, 0)
  assert.match(page.error.value, /类别/)
  page.updateFiles([{ id: 52, name: '新凭证.pdf', size: 234 }])
  await page.submit()
  assert.match(page.error.value, /连接中断/)
  await page.submit()
  assert.equal(updates.length, 1)
  assert.equal(updates[0].previousId, 42)
  assert.deepEqual([...updates[0].attachmentIds], [52])
  assert.deepEqual([...updates[0].materialCodes], ['invoice'])
  assert.equal(updates[0].ruleVersion, 2)
  assert.equal(updates[0].version, 3)
  assert.deepEqual(submissions, [{ id: 23, version: 4 }, { id: 23, version: 4 }])
  assert.equal(page.opened, 44)
})

test('本机旧稿可转存云端，本机备份打开后沿用云草稿版号，不会作为新申请提交', async () => {
  let edited
  const page = form({ precheck: () => policy, createClaimDraft: () => cloud }, draft)
  await page.load({ draft: '1' })
  await page.timer()
  await page.syncDraft()
  page.storeDraft()
  assert.equal(page.saved.cloud.id, 23)
  const restored = form({
    precheck: () => policy,
    updateClaimDraft(id, data) { edited = { id, ...data }; return { ...cloud, version: 4 } },
  }, page.saved)
  await restored.load({ draft: '1' })
  await restored.timer()
  restored.description.value = '本机备份'
  await restored.syncDraft()
  assert.equal(edited.version, 3)
  assert.equal(edited.description, '本机备份')
})

test('直接打开云草稿未改内容，提交回包丢失后重试始终复用原版，不重放保存', async () => {
  const attempts = []
  const page = form({
    getClaimDraft: () => ({ ...cloud, ...selection }),
    getBudgetOptions: options,
    precheck: () => policy,
    updateClaimDraft: () => { throw new Error('未改动不应升版') },
    submitClaimDraft(id, {version}) {
      attempts.push([id, version])
      if (attempts.length === 1) throw new Error('网络中断')
      return { id: 666 }
    },
  })
  await page.load({ cloudId: '23' })
  await page.timer()
  await page.submit()
  assert.match(page.error.value, /网络中断/)
  await page.submit()
  assert.deepEqual(attempts, [[23,3],[23,3]])
  assert.equal(page.opened, 666)
})

test('保存时允许金额留空，错误金额不能按零元保存，云端未定金额的材料可继续填写', async () => {
  const writes = []
  const page = form({
    getClaimDraft: () => ({ ...cloud, amountCents: 0, title: '', description: '', ruleVersion: undefined,
      attachments: [{ id: 32, name: '现场凭证.png', size: 89, code: '' }] }),
    precheck: () => policy,
    updateClaimDraft(id, data) { writes.push(data); return { ...cloud, version: 4 } },
  })
  await page.load({ cloudId: '23' })
  assert.equal(page.amount.value, '')
  assert.equal(page.timer, undefined)
  page.amount.value = '8.901'
  await page.syncDraft()
  assert.equal(writes.length, 0)
  assert.match(page.error.value, /两位小数/)
  page.amount.value = '8.90'
  await page.timer()
  await page.syncDraft()
  assert.equal(writes[0].amountCents, 890)
  assert.deepEqual([...writes[0].materialCodes], ['voucher'])
  assert.deepEqual([...writes[0].attachmentIds], [32])
})

test('维修来源云草稿金额与服务端批复不一致时拒绝载入', async () => {
  const source = { id: 15, amountCents: 500 }
  const page = form({
    getRepairDraft: () => ({ ...draft, category: 'repair', source }),
    listClaimDrafts: () => [{ ...cloud, repairId: 15, amountCents: 600, category: 'repair' }],
  })
  await page.load({ repairId: 15 })
  assert.match(page.loadError.value, /维修批复/)
  assert.equal(page.cloud.value, undefined)
})

test('三步报账可跳过扫描，缺件留在核对页，返回修改后仅最终确认才提交', async () => {
  const submissions = []
  const page = form({
    precheck: () => ({ ...policy, requirements: [invoice] }),
    submitClaim(data) { submissions.push(data); return { id: 42 } },
  })
  await page.load({ scan: 'invoice' })
  assert.equal(page.step.value, 1)
  assert.equal(page.saveTimer, undefined)
  page.continueForm()
  page.title.value = '教研用品'
  page.description.value = '教研会议用纸'
  page.amount.value = '1.15'
  await page.timer()
  await page.review()
  assert.equal(page.step.value, 2)
  assert.match(page.error.value, /凭证/)
  page.showFiles()
  page.updateFiles([{ id: 101, name: '票.jpg', size: 100 }])
  page.applyScan({ amount: '3.20' })
  await page.timer()
  await page.review()
  assert.equal(page.step.value, 3)
  assert.equal(submissions.length, 0)
  page.continueForm()
  page.description.value = '办公纸'
  await page.review()
  await page.submit()
  assert.equal(submissions.length, 1)
  assert.equal(submissions[0].description, '办公纸')
  assert.equal(submissions[0].amountCents, 320)
  assert.equal(page.saveTimer, undefined)
})

test('唯一可用项目默认带入，退回和跨年度均需重新选择，不因打开页面创建空草稿', async () => {
  const plan = { ...options(), projects: options().projects.slice(0, 1) }
  const api = { getBudgetOptions: () => plan, precheck: () => policy }
  const page = form(api)
  await page.load({})
  assert.equal(page.project.value.code, 'KY')
  assert.equal(page.saveTimer, undefined)
  const returned = form({ ...api, getClaim: () => ({ ...draft, state: 'rejected', submitterId: 1, canResubmit: true, records: [] }) })
  await returned.load({ previousId: 5 })
  await returned.timer()
  assert.equal(returned.project.value, undefined)
  assert.equal(returned.step.value, 1)
  assert.equal(returned.saveTimer, undefined)
  const stale = form({ ...api, getClaimDraft: () => ({ ...cloud, ...selection, budgetYear: 2025 }) })
  await stale.load({ cloudId: 23 })
  await stale.timer()
  await stale.refreshBudget()
  assert.equal(stale.step.value, 2)
  assert.equal(stale.project.value, undefined)
  assert.match(stale.budgetIssue.value, /重新选择/)
  assert.equal(stale.saveTimer, undefined)
})

test('自动保存串行写入，慢回包期间继续编辑只追加最新快照，不重置扫描结果', async () => {
  let complete
  const writes = []
  const page = form({
    createClaimDraft(data) { writes.push(data); return new Promise(resolve => { complete = resolve }) },
    updateClaimDraft(id, data) { writes.push({ id, ...data }); return { ...cloud, version: 4 } },
  })
  await page.load({})
  page.updateFiles([{ id: 12, name: '扫描.pdf', size: 123 }])
  const old = page.saveTimer()
  assert.equal(page.autoBusy.value, true)
  page.title.value = '修改中'
  page.title.value = '最终稿'
  await page.syncDraft()
  await page.submit()
  assert.equal(writes.length, 1)
  assert.equal(page.saveTimer, undefined)
  complete(cloud)
  await old
  assert.equal(page.dirty.value, true)
  assert.equal(page.title.value, '最终稿')
  await page.saveTimer()
  assert.equal(page.dirty.value, false)
  assert.equal(page.cloud.value.version, 4)
  assert.equal(writes[1].title, '最终稿')
  assert.equal(writes[1].version, 3)
  assert.equal(writes[1].id, 23)
  assert.equal(page.previewEpoch.value, 0)
  await page.syncDraft()
  assert.equal(writes.length, 2)
})

test('云草稿断网后保留请求号，重试成功时用最新修改，版本冲突暂停全部写入并可重新载入', async () => {
  const calls = [], updates = []
  const page = form({
    createClaimDraft(data) {
      calls.push(data)
      if (calls.length === 1) throw new Error('断网')
      return cloud
    },
    updateClaimDraft(id, data) {
      updates.push(data)
      throw Object.assign(new Error('草稿已更新'), { status: 409 })
    },
    getClaimDraft: () => ({ ...cloud, version: 4 }), precheck: () => policy,
  })
  await page.load({})
  page.title.value = '初稿'
  await page.saveTimer()
  assert.match(page.saveError.value, /重试保存/)
  assert.equal(page.saveTimer, undefined)
  page.title.value = '新修改'
  await page.saveTimer()
  assert.equal(calls[0].requestId, calls[1].requestId)
  assert.equal(updates[0].title, '新修改')
  assert.match(page.conflict.value, /暂停/)
  page.title.value = '本机保留'
  assert.equal(page.saveTimer, undefined)
  await page.syncDraft()
  await page.submit()
  assert.equal(updates.length, 1)
  assert.equal(page.title.value, '本机保留')
  await page.reload()
  await page.timer()
  assert.equal(page.conflict.value, '')
  assert.equal(page.dirty.value, false)
  assert.equal(page.cloud.value.version, 4)
  assert.equal(page.saveTimer, undefined)
})

test('金额错误不按零保存，隐藏及卸载时撤销定时任务，切换身份后不得重放旧草稿', async () => {
  const writes = []
  const api = { createClaimDraft(data) { writes.push(data); return cloud } }
  const page = form(api)
  await page.load({})
  page.title.value = '原经办人'
  page.amount.value = '0.001'
  assert.equal(page.saveTimer, undefined)
  page.amount.value = ''
  const delayed = page.saveTimer
  page.hide()
  assert.equal(page.saveTimer, undefined)
  await delayed()
  page.show()
  assert.equal(typeof page.saveTimer, 'function')
  page.user = { id: 2, roles: ['teacher'] }
  await page.saveTimer()
  assert.match(page.loadError.value, /身份/)
  assert.equal(writes.length, 0)
  const disposed = form(api)
  await disposed.load({})
  disposed.title.value = '离开页面'
  const late = disposed.saveTimer
  disposed.dispose()
  await late()
  assert.equal(writes.length, 0)
})

test('分类提示按文件和制度匹配，不替换手选类别，换件后旧提示无效', async () => {
  const receipt = { code: 'receipt', label: '签收单', min: 1, max: 2 }
  const page = form({ precheck: () => ({ ...policy, requirements: [invoice, receipt] }) })
  await page.load({})
  page.updateFiles([{ id: 1 }, { id: 2, code: 'receipt' }])
  page.recognize(1, 'invoice')
  page.recognize(2, 'invoice')
  page.amount.value = '9.90'
  await page.timer()
  assert.deepEqual(Array.from(page.files.value, f => f.code), ['invoice', 'receipt'])
  page.updateFiles([{ id: 3 }])
  page.recognize(1, 'invoice')
  assert.equal(page.files.value[0].code, undefined)
  page.recognize(3, 'receipt')
  assert.equal(page.files.value[0].code, 'receipt')
})

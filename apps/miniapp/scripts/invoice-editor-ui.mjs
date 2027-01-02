// Build H5 first. Assets and API responses are served entirely by Playwright.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const runtime = join(process.env.USERPROFILE || '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(existsSync(runtime) ? runtime : 'playwright')
const root = fileURLToPath(new URL('../dist/build/h5', import.meta.url))
const origin = 'http://127.0.0.1:5174'
assert.ok(existsSync(join(root, 'index.html')), '请先构建 H5')
const user = { id: 9, username: 'demo', name: '测试教师', unitId: 3, unitName: '教研室', enabled: true, roles: ['teacher'] }
const files = [{ id: 1, name: '数电发票.pdf', size: 120 }, { id: 2, name: '签收单.pdf', size: 120 }]
const requirements = [{ code: 'invoice', label: '发票', min: 1, max: 1 }, { code: 'receipt', label: '签收单', min: 1, max: 2 }]
const candidates = [
  { field: 'amountCents', value: '250000', text: '价税合计 2500.00', page: 1 },
  { field: 'title', value: '安装服务费', text: '安装服务', page: 1 },
  { field: 'description', value: '教室设备安装', text: '教室设备安装', page: 1 },
]
const number = '26880000001234567890'
const reads = new Set(['auth/me', 'auth/modules', 'workbench', 'workbench/preferences', 'schedules',
  'notifications/unread', 'budgets/options', 'claims/42', 'claims/42/brief', 'claims/42/resubmissions'])
const preferences = new Set()
let uploaded = 0, reminded = 0, submitted = 0, confirmed = false, draft, corrected = false, claim
function api(path, req) {
  assert.equal(req.method(), reads.has(path) ? 'GET' : 'POST', path)
  if (path === 'auth/login') {
    assert.equal(req.headers().authorization, undefined)
    return { user, token: 'sample' }
  }
  assert.equal(req.headers().authorization, 'Bearer sample')
  if (path === 'auth/me') return user
  if (path === 'auth/modules') return { version: 1, food: false, meals: false, purchases: false, budgets: false }
  if (path === 'workbench') return { today: '2026-12-30', pending: [], mine: [], tasks: [], todayCount: 0 }
  if (path === 'workbench/preferences') {
    // A fresh single-role account has no saved favorites or sorting preference.
    const views = new URL(req.url()).searchParams.getAll('view')
    assert.equal(views.length, 1)
    assert.ok(['all', 'todo_order'].includes(views[0]), 'Unexpected preference view')
    preferences.add(views[0])
    return { revision: 0, keys: [] }
  }
  if (path === 'schedules') return []
  if (path === 'notifications/unread') return { unread: 0 }
  if (path === 'budgets/options') return { required: false, projects: [], version: 0, year: 2026,
    unitId: user.unitId, unitName: user.unitName, warningPercent: 80 }
  if (path === 'claims/42') return claim
  if (path === 'claims/42/brief') return { id: 42, revision: 1, waiting: false, late: false, formal: true,
    pendingChecks: 1, materialGaps: 0, discrepancies: 0, needsVerification: false, contracts: 0, high: 0, medium: 0,
    manual: 0, contractsPending: 0, receipts: 1, pendingReceipts: 1, incompleteReceipts: 1, overLimit: 0,
    thresholdCents: 100000, thresholdBasis: 'unit_price', receiptPages: [] }
  if (path === 'claims/42/resubmissions') return { items: [] }
  if (path === 'attachments') return files[uploaded++]
  const body = req.postDataJSON()
  if (path === 'reimbursements/precheck') return { ...body, formal: true, confirmed, fromCents: 1, toCents: 9999999,
    ruleVersion: confirmed ? 2 : 1, policyName: '测试校制度', requirements, canSubmit: confirmed, band: 'below_10000',
    notices: [], approvalSteps: ['部门负责人', '财务人员', '分管领导', '校领导'], reviewRequired: false }
  if (path === 'material-previews') return { ruleVersion: 1, riskVersion: 1, thresholdCents: 100000, thresholdBasis: 'unit_price',
    invoiceTotalCents: 250000, receiptTotalCents: body.attachmentIds.length > 1 ? 250000 : null, issues: [],
    items: body.attachmentIds.map((id, i) => ({ ...files[id - 1], code: body.materialCodes[i], taskId: id,
      version: corrected && id === 1 ? 1 : 0, state: 'ready', pages: 1, history: [], contract: null,
      scan: id === 1 ? candidates : [], voucher: { kind: id === 1 ? 'invoice' : 'receipt', totalCents: 250000,
        number: id === 1 ? number : 'RE-001', buyer: user.unitName, seller: '测试安装服务部', evidence: [], lines: [] } })) }
  if (path === 'material-previews/1/corrections') {
    assert.ok(body.reason && !body.changes.length)
    corrected = true
    return { ok: true }
  }
  if (path === 'claim-drafts' || path === 'claim-drafts/11') {
    const { version = 0, attachmentIds, materialCodes, ...fields } = body
    assert.equal(version, draft?.version ?? 0)
    draft = { ...fields, id: 11, version: version + 1, updatedAt: '2026-12-30T09:00:00Z',
      attachments: attachmentIds.map((id, i) => ({ ...files[id - 1], code: materialCodes[i], label: requirements[id - 1].label })) }
    return draft
  }
  if (path === 'claim-drafts/11/policy-reminder') {
    assert.equal(draft.ruleVersion, 1)
    assert.equal(body.version, draft.version)
    reminded++
    return { state: 'sent', ruleVersion: 1 }
  }
  if (path === 'claim-drafts/11/submit') {
    assert.ok(confirmed)
    assert.equal(draft.ruleVersion, 2)
    assert.equal(body.version, draft.version)
    assert.equal(draft.amountCents, 250000)
    assert.deepEqual(draft.attachments.map(f => f.code), ['invoice', 'receipt'])
    submitted++
    claim = { ...draft, id: 42, claimNo: 'QA-01', state: 'in_review', stage: 1, revision: 1, records: [],
      submitterId: user.id, submitterName: user.name, unitName: user.unitName, createdAt: draft.updatedAt }
    return claim
  }
  throw new Error('Unexpected endpoint ' + path)
}

const browser = await chromium.launch({ channel: process.env.CAMPUS_BROWSER || (process.platform === 'win32' ? 'msedge' : undefined), headless: true })
const errors = []
try {
  const p = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })
  p.setDefaultTimeout(9000)
  p.on('pageerror', e => errors.push(e.message))
  await p.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname.startsWith('/api/v1/')) {
      try { return await route.fulfill({ json: api(url.pathname.slice('/api/v1/'.length), req) }) }
      catch (e) { errors.push(e.message); return route.abort() }
    }
    const file = resolve(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1))
    if (!file.startsWith(root + sep) || !existsSync(file)) return route.abort()
    return route.fulfill({ path: file })
  })
  async function upload(selector, i) {
    const [picker] = await Promise.all([p.waitForEvent('filechooser'), p.tap(selector)])
    await picker.setFiles({ name: files[i].name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') })
  }
  const noOverflow = async () => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  await p.goto(origin)
  await p.locator('input:visible').first().fill(user.username)
  await p.locator('input:visible').last().fill('sample')
  await p.getByText('登录', { exact: true }).last().tap()
  await p.tap('#home-scan')
  await upload('#attachment-pdf', 0)
  await p.waitForSelector('#scan-undo')
  await p.tap('#claim-next')
  await p.waitForSelector('#claim-next:has-text("保存并提醒管理员")')
  assert.equal(await p.inputValue('#claim-title input'), '安装服务费')
  assert.equal(await p.inputValue('#claim-amount input'), '2500.00')
  assert.equal(await p.inputValue('#claim-description textarea'), '教室设备安装')
  await p.tap('#preview-open-1')
  await p.tap('#preview-edit-1')
  assert.equal(await p.inputValue('#preview-number input'), number)
  assert.equal(await p.locator('#preview-invoiceCode').count(), 0)
  await p.tap('#preview-add-line')
  await p.fill('#preview-name-0 input', '设备安装')
  await p.fill('#preview-quantity-0 input', '3')
  await p.fill('#preview-unitPrice-0 input', '825.0825')
  await p.fill('#preview-taxRate-0 input', '1')
  await p.waitForFunction(() => document.querySelector('#preview-taxCents-0 input')?.value === '24.75')
  assert.equal(await p.inputValue('#preview-amountCents-0 input'), '2475.25')
  assert.equal(await p.inputValue('#preview-taxCents-0 input'), '24.75')
  assert.equal(await p.inputValue('#preview-totalCents input'), '2500.00')
  await noOverflow()
  await p.tap('#preview-delete-line-0')
  await p.tap('#preview-save')
  await p.waitForSelector('#preview-editor', { state: 'hidden' })
  assert.ok(corrected)
  assert.equal(await p.locator('[id^="scan-pick-"]').count(), 0)
  await noOverflow()
  await p.tap('#claim-next:has-text("保存并提醒管理员")')
  await p.waitForSelector('#claim-next:has-text("刷新材料清单")')
  assert.equal(reminded, 1)
  assert.equal(submitted, 0)
  confirmed = true
  await p.tap('#claim-next')
  await upload('#claim-next:has-text("补充签收单")', 1)
  await p.waitForSelector('#preview-open-2')
  await p.tap('#claim-next:has-text("确认提交")')
  await p.waitForSelector('#claim-summary')
  await noOverflow()
  assert.equal(submitted, 0)
  await p.tap('#claim-submit .primary:has-text("提交报账")')
  await p.getByText('提交', { exact: true }).last().tap()
  await p.waitForURL(/pages\/detail\/index\?id=42/)
  assert.equal(submitted, 1)
  await p.waitForSelector('#processing-result')
  assert.match(await p.innerText('#result-handler'), /部门负责人/)
  await p.goBack()
  await p.waitForSelector('#desk-submit')
  draft = undefined
  await p.setViewportSize({ width: 320, height: 640 })
  await noOverflow()
  await p.tap('#desk-submit')
  await p.tap('#claim-next')
  await p.waitForSelector('#claim-step-2.active')
  await p.fill('#claim-description textarea', '期末教研活动耗材。用于实验演示')
  await p.locator('#claim-description textarea').blur()
  await p.waitForFunction(() => document.querySelector('#claim-title input')?.value === '期末教研活动耗材')
  await p.fill('#claim-title input', '教师自定标题')
  await p.fill('#claim-description textarea', '补充了教研用途')
  await p.locator('#claim-description textarea').blur()
  assert.equal(await p.inputValue('#claim-title input'), '教师自定标题')
  await noOverflow()
  assert.equal(submitted, 1)
  assert.deepEqual(errors, [])
  assert.deepEqual(preferences, new Set(['all', 'todo_order']))
  console.log('PASS authenticated GET for favorites and todo order, fresh teacher defaults')
  console.log('PASS result role fallback, 320px home, suggested title and manual edit retained')
  console.log('PASS H5 invoice auto-fill, digital invoice check, no-edit confirmation, policy reminder, missing receipt and submission (mock API)')
} catch (error) {
  if (errors.length) console.error(errors)
  throw error
} finally { await browser.close() }

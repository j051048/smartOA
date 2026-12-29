// 只使用已构建的 H5 产物和内存响应。无需启动服务或读取试点账号。
import { strict as assert } from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const runtime = join(process.env.USERPROFILE || '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(existsSync(runtime) ? runtime : 'playwright')
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const p = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const base = 'http://127.0.0.1:5174/'
const user = { id: 1, username: 'demo', name: '示例', unitId: 3, enabled: true, roles: ['teacher', 'finance'] }
const requirements = [{ code: 'voucher', label: '报账凭证', min: 1, max: 8 }, { code: 'contract', label: '合同', min: 0, max: 2 }]
const attachments = []
const claim = { id: 3, stage: 2, state: 'in_review', title: '采购样例', revision: 1, amountCents: 200000, canDecide: true,
  category: 'procurement', ruleVersion: 4, attachments, records: [] }
const withBudget = process.env.CAMPUS_UI_BUDGET === '1'
const options = { year: 2026, version: withBudget ? 1 : 0, required: withBudget,
  unitId: user.unitId, unitName: '试点部门', warningPercent: 80, projects: [] }
if (withBudget) {
  options.projects.push({ code: 'KY', name: '教研经费', balance: {
    limitCents: 300000, spentCents: 20000, heldCents: 20000, availableCents: 260000, status: 'normal' } })
  claim.budget = { year: options.year, version: options.version, projectName: '教研经费', projectCode: 'KY',
    state: 'held', amountCents: 200000, availableAfterCents: 60000, heldAt: new Date().toISOString(), settledAt: null, warning: true }
}
const findings = ['付款条款', '验收条款'].map((title, i) => ({
  code: ['payment', 'acceptance'][i], title, level: i ? 'medium' : 'high', reason: '请核对约定时间', suggestion: '请核对原件',
  evidence: [{ page: 2, line: i + 1, text: title + '示例', box: [.1, .3 + i * .4, .7, .34 + i * .4] }],
}))
const doc = { id: 2, name: '合同.pdf', pages: 2, state: 'ready', analysis: { findings, partyA: '校方', notices: [] } }
let scope = 'full'
let complete = false
let submitted
let pageNumber
p.setDefaultTimeout(5000)
try {
  await p.route('**/*', async route => {
    const req = route.request()
    if (!req.url().startsWith(base)) return route.abort()
    const path = new URL(req.url()).pathname
    const reply = json => route.fulfill({ json })
    if (path === '/api/v1/auth/login') return reply({ user, token: 'test' })
    if (!path.startsWith('/api/')) {
      const file = new URL('../dist/build/h5' + (path === '/' ? '/index.html' : path), import.meta.url)
      return existsSync(file) ? route.fulfill({ body: readFileSync(file),
        contentType: { js: 'application/javascript', css: 'text/css', html: 'text/html', png: 'image/png' }[file.pathname.split('.').pop()] }) : route.abort()
    }
    assert.equal(req.headers().authorization, 'Bearer test')
    if (path === '/api/v1/auth/me') return reply(user)
    if (path.endsWith('/budgets/options')) return reply(options)
    if (path.endsWith('/workbench')) return reply({ today: '2026-12-28', pending: [], mine: [], tasks: [], todayCount: 0 })
    if (path.endsWith('/schedules')) return reply([])
    if (path.endsWith('/notifications/unread')) return reply({ unread: 0 })
    if (path.endsWith('/precheck')) return reply({ ...req.postDataJSON(), band: 'below_10000', reviewRequired: false, canSubmit: true,
      policyName: '试点', ruleVersion: 4, requirements, notices: [], approvalSteps: [] })
    if (path.endsWith('/attachments')) {
      const i = attachments.length
      const file = { id: i + 1, size: 512, name: ['票据.pdf', '合同.pdf'][i] }
      attachments.push({ ...file, ...requirements[i] })
      return reply(file)
    }
    if (path.endsWith('/claims')) {
      if (req.method() === 'GET') return reply([])
      submitted = req.postDataJSON()
      return reply(claim)
    }
    if (path.endsWith('/claims/3')) return reply(claim)
    if (path.endsWith('/contracts')) return reply({ status: 'ready', scope, complete, canReview: true, documents: [doc] })
    if (path.includes('/contracts/2/pages/')) {
      pageNumber = Number(path.split('/').pop())
      return route.fulfill({ contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="700" height="1000"><rect width="700" height="1000" fill="white"/></svg>' })
    }
    return route.abort()
  })
  await p.goto(base)
  const tap = text => p.getByText(text, { exact: true }).last().tap()
  await p.locator('input').first().fill('demo')
  await p.locator('input').last().fill('dummy')
  await tap('登录')
  await p.locator('uni-navigator.hero').tap()
  const amount = p.locator('#claim-amount input')
  if (withBudget) {
    await p.locator('.budget-option[data-project-code="KY"]').tap()
    await amount.fill('2600.01')
    await p.locator('#budget-error').filter({ hasText: /超出.*0\.01/ }).waitFor()
    await p.locator('.actions .primary[disabled]').waitFor()
    await amount.fill('2600')
    await p.locator('#budget-after').filter({ hasText: '¥0.00' }).waitFor()
    await p.locator('#budget-refresh').tap()
  }
  await amount.fill('2000')
  if (withBudget) {
    await p.locator('#budget-after').filter({ hasText: '¥600.00' }).waitFor()
    await p.locator('#budget-warning').filter({ hasText: '80%' }).waitFor()
  }
  await p.locator('input:visible').last().fill('采购样例')
  await p.locator('textarea:visible').last().fill('采购教学用品')
  await p.locator('.contract-upload').waitFor()
  for (const button of ['选择 PDF', '上传合同']) {
    const choosing = p.waitForEvent('filechooser')
    await tap(button)
    await (await choosing).setFiles({ name: 'demo.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') })
    await p.locator('.material-select').nth(button === '选择 PDF' ? 0 : 1).waitFor()
  }
  await tap('提交报账')
  await tap('提交')
  await p.locator('.evidence-link').first().waitFor()
  assert.deepEqual(submitted.materialCodes, ['voucher', 'contract'])
  if (withBudget) {
    assert.equal(submitted.projectCode, 'KY')
    assert.equal(submitted.budgetYear, 2026)
    assert.equal(submitted.budgetVersion, 1)
    await p.locator('#claim-budget').filter({ hasText: /已占用.*教研经费.*600\.00/ }).waitFor()
    console.log('PASS 项目余额、超额拦截、达到预警线、占用后余额与详情')
  } else {
    for (const key of ['budgetYear', 'budgetVersion', 'projectCode']) assert.ok(!(key in submitted))
  }
  assert.deepEqual(submitted.attachmentIds, [1, 2])
  assert.ok(await p.locator('.approve .primary[disabled]').count())
  assert.equal(await p.locator('.return[disabled]').count(), 0)
  await p.locator('.evidence-link').last().tap()
  const active = p.locator('.region.active')
  await active.waitFor()
  assert.equal(pageNumber, 2)
  const paper = await p.locator('.paper').boundingBox()
  const box = await active.boundingBox()
  assert.ok(Math.abs(box.x - paper.x - .1 * paper.width) < 1 && Math.abs(box.y - paper.y - .7 * paper.height) < 1)
  await tap('放大')
  await p.waitForFunction(() => document.querySelector('.paper').offsetHeight > 1000, undefined, { timeout: 1500 })
  const zoomed = await p.locator('.paper').boundingBox()
  assert.ok(Math.abs(zoomed.width / zoomed.height - .7) < .01)
  await tap('还原')
  await p.locator('.region.high').tap()
  await p.locator('.caption').getByText(/付款条款示例/).waitFor()
  await tap('上一页')
  await p.locator('.caption').getByText('本页暂无标注').waitFor()
  await p.locator('.contract-viewer .page').waitFor()
  assert.equal(pageNumber, 1)
  assert.equal(await p.locator('.region').count(), 0)
  await tap('关闭')
  complete = true
  doc.review = { reviewer: '示例', summary: '人工处置详情', decisions: [] }
  await tap('刷新结果')
  await p.locator('.review').waitFor()
  assert.equal(await p.locator('.approve .primary[disabled]').count(), 0)
  scope = 'preview'
  await tap('刷新结果')
  await p.locator('.review').waitFor({ state: 'detached' })
  assert.equal(await p.locator('.evidence-link').count(), 2)
  assert.equal(await p.locator('.info[disabled]').count(), 0)
  scope = 'summary'
  await tap('刷新结果')
  await p.locator('.evidence-link').first().waitFor({ state: 'detached' })
  assert.equal(await p.locator('.review').count(), 0)
  assert.ok(await p.locator('.info[disabled]').count())
  console.log('PASS 合同上传、材料分类、二审门槛、原文页坐标、点框切换及分管权限')
} finally {
  await browser.close()
}

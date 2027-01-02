// Local Vite assets and intercepted fixtures only. Never sign in or connect to a school.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

const require = createRequire(import.meta.url)
const runtime = join(process.env.USERPROFILE ?? '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(existsSync(runtime) ? runtime : 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const server = await createServer({
  root, configFile: false, envFile: false, plugins: [vue()],
  resolve: { preserveSymlinks: true },
  cacheDir: 'node_modules/.vite/payment-exceptions',
  optimizeDeps: { entries: ['src/PaymentsView.vue', 'src/main.ts'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null, fs: { allow: [join(root, '..')] } },
})
const now = '2027-01-01T02:00:00Z'
const amountCents = 19210
const claim = (id, title, status) => ({
  id, claimNo: 'BX-TEST-00' + id, archiveNo: 'DA-TEST-00' + id, title, status, unitName: '教务处',
  submitterId: 9, submitterName: '演练教师', projectCode: 'JX-2027', archivedAt: now,
  amountCents, budgetCents: amountCents, paidCents: 0, voucherCents: 0,
  selectable: status === 'waiting', issue: '', dispatchReason: '',
})
const claims = [
  { ...claim(1, '往年采购', 'blocked'), budgetCents: 0, issue: '没有匹配的预算占用与扣减流水' },
  claim(2, '课堂用品', 'waiting'), claim(3, '印刷费', 'ready'),
  { ...claim(4, '教学用品', 'paid'), paidCents: amountCents },
  { ...claim(5, '实训材料', 'paid'), paidCents: amountCents },
]
const item = (row, flags) => ({
  ...row, id: row.id + 10, revisionId: row.id, version: 2, state: row.status, ...flags,
})
const batch = (id, items) => ({
  id, batchNo: 'FK-TEST-' + id, unitName: '教务处', cashierId: 1, cashierName: '演练出纳',
  state: 'approved', createdAt: now, items, totalCents: items.length * amountCents,
})
const batches = [
  { ...batch(1, [item(claims[4], { receiptName: '回单.pdf', canPost: true }), item(claims[1], { state: 'failed' })]), cashierId: 2 },
  batch(2, [item(claims[3], { canUpload: true }), item(claims[2], { canPay: true })]),
]
let browser, leader = false
const errors = [], writes = [], cashiers = []
try {
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  browser = await chromium.launch({ channel: process.env.CAMPUS_BROWSER || (process.platform === 'win32' ? 'msedge' : undefined), headless: true })
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1160, height: 900 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message) })
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0,200)) })
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/src/main.ts') {
      const main = await (await route.fetch()).text()
      const user = { id: 1, roles: [leader ? 'school_leader' : 'finance'] }
      return route.fulfill({ contentType: 'text/javascript', body: main.slice(0, main.indexOf('import App from')) +
        "import Payments from '/src/PaymentsView.vue';createApp(Payments,{user:" + JSON.stringify(user) +
        ",onClaim:id=>document.body.dataset.claim=id}).mount('#app')" })
    }
    if (request.method() !== 'GET') {
      writes.push(url.pathname)
      return route.abort()
    }
    if (url.pathname === '/api/v1/payments') return route.fulfill({
      json: { claims: leader ? [] : claims, batches: leader ? [] : batches, cashiers, events: [], vouchers: [] },
    })
    if (url.pathname.startsWith('/api/')) { errors.push(url.pathname); return route.abort() }
    return route.continue()
  })
  await page.goto(origin)
  await page.click('#pay-issues')
  assert.match(await page.innerText('#pay-check'), /全校\s*1\s*笔需核查/)
  assert.equal(await page.locator('#pay-issues-table tbody tr').count(), 5)
  assert.match(await page.innerText('#pay-issue-row-2'), /付款失败.*出纳缺位.*学校管理员/s)
  assert.equal(await page.locator('#pay-handle-1, #pay-handle-2').count(), 0)
  await page.locator('#pay-issue-row-2').getByText('查看批次').click()
  await page.locator('.pay-detail article').first().getByText('本次核查明细').waitFor()
  assert.match(await page.innerText('.pay-detail'), /仅供核查.*课堂用品.*实训材料/s)
  assert.equal(await page.locator('#pay-submit, #pay-register-12, #pay-post-15').count(), 0)
  await closeDrawer()
  await page.click('#pay-issue-budget')
  await page.getByRole('button', { name: '核对原单' }).click()
  assert.equal(await page.getAttribute('body', 'data-claim'), '1')
  await page.locator('#pay-issue-row-1').getByText('四方对账').click()
  assert.match(await page.innerText('#pay-row-1'), /没有匹配的预算/)
  await page.click('#pay-issues')
  await page.fill('#pay-search', 'FK-TEST-2')
  assert.equal(await page.locator('#pay-issues-table tbody tr').count(), 2)
  await page.click('#pay-issue-bank')
  await page.click('#pay-handle-3')
  await page.locator('#pay-result').waitFor()
  assert.match(await page.innerText('.pay-detail .claim-summary'), /印刷费/)
  await page.selectOption('#pay-result', { index: 2 })
  assert.equal(await page.isDisabled('#pay-submit'), true)
  assert.match(await page.innerText('.pay-detail [role=status]'), /不释放待付/)
  await page.locator('.pay-detail form').evaluate(f => f.requestSubmit())
  await page.selectOption('#pay-result', { index: 0 })
  await page.fill('#pay-bank-ref', 'TEST-ONLY-333')
  await page.fill('#pay-bank-amount', '192.11')
  assert.equal(await page.isDisabled('#pay-submit'), true)
  await page.fill('#pay-bank-amount', '192.10')
  assert.equal(await page.isEnabled('#pay-submit'), true)
  await page.selectOption('#pay-result', { index: 1 })
  assert.equal(await page.isDisabled('#pay-submit'), true)
  await page.fill('#pay-reason', '核实未扣款')
  assert.equal(await page.isEnabled('#pay-submit'), true)
  async function closeDrawer() {
    await page.keyboard.press('Escape')
    await page.locator('.pay-detail').waitFor({ state: 'detached' })
  }
  await closeDrawer()
  await page.getByRole('button', { name: '清除筛选' }).click()
  await page.click('#pay-handle-4')
  await page.locator('#pay-file').waitFor()
  await closeDrawer()
  await page.click('#pay-handle-5')
  await page.locator('#pay-debit').waitFor()
  await closeDrawer()
  for (const width of [1160, 820, 390]) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    if (process.env.CAMPUS_PAYMENT_SCREENSHOTS) await page.screenshot({
      path: join(process.env.CAMPUS_PAYMENT_SCREENSHOTS, 'payment-cases-' + width + '.png'), fullPage: true,
    })
  }
  cashiers.push({ id: 2, name: '第二位财务' })
  await page.click('#pay-refresh')
  await page.click('#pay-handle-2')
  assert.equal(await page.inputValue('#pay-search'), claims[1].claimNo)
  assert.equal(await page.isChecked('#pay-select-2'), false)
  assert.equal(await page.isDisabled('#pay-create'), true)
  leader = true
  await page.reload()
  await page.locator('#pay-batches').waitFor()
  assert.equal(await page.locator('#pay-check, #pay-issues, #pay-export').count(), 0)
  assert.deepEqual(writes, [])
  assert.deepEqual(errors, [])
  console.log('PASS payment exceptions, reconciliation, cashier separation, unknown outcome, direct actions, responsive views, no writes')
} finally {
  await browser?.close()
  await server.close()
}

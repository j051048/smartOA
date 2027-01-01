// Run from apps/web with node tests/school-settings-ui.mjs. Only local assets and fixture responses are used.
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
  optimizeDeps: { entries: ['src/SchoolSettings.vue'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null, fs: { allow: [join(root, '..')] } },
})
let browser
try {
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  browser = await chromium.launch({ channel: process.env.CAMPUS_BROWSER || (process.platform === 'win32' ? 'msedge' : undefined), headless: true })
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1100, height: 760 } })
  page.setDefaultTimeout(12000)
  const errors = [], posts = []
  const core = { version: 1, food: false, meals: false, budgets: false, purchases: false }
  let current = core, mode = 'normal'
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/src/main.ts') {
      const main = await (await route.fetch()).text()
      return route.fulfill({ contentType: 'text/javascript', body: main.slice(0, main.indexOf('import App from')) +
        "import Settings from '/src/SchoolSettings.vue';createApp(Settings,{onSaved:v=>document.body.dataset.published=JSON.stringify(v)}).mount('#app')" })
    }
    if (url.pathname === '/api/v1/auth/modules' && request.method() === 'GET') return route.fulfill({ json: current })
    if (url.pathname === '/api/v1/admin/modules' && request.method() === 'POST') {
      const body = request.postDataJSON()
      posts.push(body)
      if (mode === 'disconnected') return route.abort()
      if (body.version !== current.version) return route.fulfill({ status: 409, json: { message: '配置已在其他窗口更新，请先重新加载' } })
      if (body.food) return route.fulfill({ status: 409, json: { message: '请先在学校食堂名册中登记至少一间食堂，再开通校园食安' } })
      current = { ...body, version: current.version + 1 }
      return route.fulfill({ json: current })
    }
    if (request.method() !== 'GET' || url.pathname.startsWith('/api/')) {
      errors.push('Unexpected request ' + url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  const published = async () => JSON.parse(await page.getAttribute('body', 'data-published'))
  const publish = async () => {
    await page.click('#save-modules')
    await page.getByRole('button', { name: '确认发布', exact: true }).click()
    await page.locator('.el-message-box:visible').waitFor({ state: 'hidden' })
  }
  const alert = page.locator('#school-modules [role=alert]')
  const summary = page.locator('#school-modules [role=status]')
  const undo = page.getByRole('button', { name: '撤销修改' })
  await page.goto(origin)
  await page.click('#choose-extended')
  assert.match(await summary.innerText(), /当前已发布.*V1.*仅核心服务/s)
  assert.match(await summary.innerText(), /4 项修改待发布.*发布配置.*确认/)
  assert.match(await page.innerText('#module-food'), /登记至少一间食堂/)
  assert.equal(await page.locator('.option b').filter({ hasText: '待开启' }).count(), 4)
  assert.equal(posts.length, 0)
  await publish()
  assert.match(await alert.innerText(), /未发布.*食堂名册.*只选「预算管理」/)
  assert.ok(await alert.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1))
  assert.deepEqual(await published(), core)
  assert.equal(await page.locator('.option[aria-checked=true]').count(), 4)
  await page.click('#module-food')
  assert.equal(await alert.count(), 0)
  assert.equal(await page.getAttribute('#module-meals', 'aria-checked'), 'false')
  await page.click('#choose-extended')
  await publish()
  await alert.waitFor()
  await undo.click()
  assert.equal(await alert.count(), 0)
  await page.click('#module-budgets')
  await publish()
  await page.locator('#save-modules:disabled').waitFor()
  assert.deepEqual(posts.at(-1), { ...core, budgets: true })
  assert.deepEqual(await published(), { ...core, version: 2, budgets: true })
  assert.match(await summary.innerText(), /当前已发布.*V2.*预算管理/s)
  assert.equal(await page.innerText('#module-budgets b'), '已开启')
  await page.setViewportSize({ width: 360, height: 740 })
  await page.click('#choose-extended')
  await publish()
  assert.match(await alert.innerText(), /预算管理已开启/)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await alert.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1))
  await page.click('#choose-core')
  assert.equal(await alert.count(), 0)
  assert.equal(await page.innerText('#module-budgets b'), '待关闭')
  current = { ...current, version: 3, purchases: true }
  await publish()
  assert.match(await alert.innerText(), /其他窗口更新/)
  assert.match(await summary.innerText(), /上次确认.*V2/)
  await page.getByRole('button', { name: '重新加载' }).click()
  await summary.getByText(/当前已发布.*V3/).waitFor()
  assert.equal(await alert.count(), 0)
  mode = 'disconnected'
  await page.click('#choose-core')
  await publish()
  assert.match(await alert.innerText(), /无法确认当前生效的配置/)
  assert.match(await summary.innerText(), /上次确认.*V3/)
  assert.doesNotMatch(await summary.innerText(), /待发布|当前已发布/)
  assert.deepEqual(await published(), current)
  assert.deepEqual(errors, [])
  console.log('PASS school settings draft, rejection, budget-only publication, conflict, offline and narrow viewport')
} finally {
  await browser?.close()
  await server.close()
}

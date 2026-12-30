// Run with a local Web Vite dev server on 5173. All business traffic is intercepted.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { approvalPath } from '../src/reimbursement.ts'

const require = createRequire(import.meta.url)
const runtime = join(process.env.USERPROFILE ?? '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(existsSync(runtime) ? runtime : 'playwright')
const origin = 'http://127.0.0.1:5173'
const files = [{ id:1, name:'数电发票.pdf', size:123 }, { id:2, name:'签收单.pdf', size:123 }]
const requirements = [{ code:'invoice', label:'发票', min:1, max:1 }, { code:'receipt', label:'签收单', min:1, max:2 }]
const candidates = [
  { field:'amountCents', value:'250000', text:'价税合计 2500.00', page:1 },
  { field:'title', value:'安装服务费', text:'安装服务', page:1 },
  { field:'description', value:'教室设备安装', text:'教室设备安装', page:1 },
]
let uploaded = 0, reminded = 0, submitted = 0, confirmed = false, draft, corrected = false
function api(path, body) {
  if (path === 'budgets/options') return { required:false, projects:[] }
  if (path === 'attachments') return files[uploaded++]
  if (path === 'reimbursements/precheck') return { ...body, formal:true, confirmed, fromCents:1, toCents:9999999,
    ruleVersion:confirmed ? 2 : 1, policyName:'测试校制度', requirements, canSubmit:confirmed, band:'below_10000',
    notices:[], approvalSteps:approvalPath, reviewRequired:false }
  if (path === 'material-previews') return { ruleVersion:1, riskVersion:1, thresholdCents:100000, thresholdBasis:'unit_price',
    invoiceTotalCents:250000, receiptTotalCents:null, issues:[],
    items:body.attachmentIds.map((id,i) => ({ ...files[id-1], code:body.materialCodes[i], taskId:id, version:corrected ? 1 : 0,
      state:'ready', pages:1, history:[], contract:null, scan:id === 1 ? candidates : [],
      voucher:{ id, state:'ready', kind:id === 1 ? 'invoice' : 'receipt', pages:1, totalCents:250000,
        number:'26880000001234567890', evidence:[], lines:[] } })) }
  if (path === 'material-previews/1/corrections') {
    assert.ok(body.reason && !body.changes.length)
    corrected = true
    return { ok:true }
  }
  if (path === 'claim-drafts' || path === 'claim-drafts/11') {
    const { version=0, attachmentIds, materialCodes, ...fields } = body
    draft = { ...fields, id:11, version:version + 1, updatedAt:'2026-12-30T09:00:00Z',
      attachments:attachmentIds.map((id,i) => ({ ...files[id-1], code:materialCodes[i] })) }
    return draft
  }
  if (path === 'claim-drafts/11/policy-reminder') {
    assert.equal(draft.ruleVersion,1)
    assert.equal(body.version,draft.version)
    reminded++
    return { state:'sent', ruleVersion:1 }
  }
  if (path === 'claim-drafts/11/submit') {
    assert.ok(confirmed)
    assert.equal(draft.ruleVersion,2)
    assert.equal(body.version,draft.version)
    assert.deepEqual(draft.attachments.map(f => f.code), ['invoice','receipt'])
    submitted++
    return { claimNo:'QA-01', revision:1 }
  }
  throw new Error('Unexpected endpoint ' + path)
}

const browser = await chromium.launch({ channel:process.env.CAMPUS_BROWSER || (process.platform === 'win32' ? 'msedge' : undefined), headless:true })
try {
  const page = await browser.newPage({ serviceWorkers:'block', viewport:{ width:1180, height:790 } })
  const errors = []
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/src/main.ts') {
      const main = await (await route.fetch()).text()
      const imports = main.slice(0,main.indexOf('import App from'))
      return route.fulfill({ contentType:'text/javascript', body:imports +
        "import Editor from '/src/DraftEditor.vue';createApp(Editor,{user:{id:9},target:{category:'procurement',amountCents:0},drafts:[],draftError:'',onSubmitted:()=>document.body.dataset.submitted='1'}).mount('#app')" })
    }
    if (url.pathname.startsWith('/api/v1/')) {
      const path = url.pathname.slice('/api/v1/'.length)
      if (path.endsWith('/pages/1')) return route.fulfill({ status:404, json:{ message:'测试未提供原件' } })
      return route.fulfill({ json:api(path, path === 'attachments' ? undefined : req.postDataJSON()) })
    }
    if (req.method() !== 'GET' || url.pathname.startsWith('/api/')) return route.abort()
    return route.continue()
  })
  const file = i => ({ name:files[i].name, mimeType:'application/pdf', buffer:Buffer.from('test') })
  await page.goto(origin)
  await page.setInputFiles('#draft-file', file(0))
  await page.waitForSelector('#draft-auto-summary')
  await page.click('#scan-manual')
  assert.equal(await page.inputValue('#draft-title'), '安装服务费')
  assert.equal(await page.inputValue('#draft-amount'), '2500.00')
  await page.waitForSelector('#draft-policy-note')
  await page.click('[data-preview-open="1"]')
  await page.waitForSelector('[data-preview-field="number"]')
  assert.equal(await page.locator('[data-preview-field="invoiceCode"]').count(),0)
  await page.click('#preview-add-line')
  await page.fill('#preview-line-0-name','设备安装')
  await page.fill('#preview-line-0-quantity','3')
  await page.fill('#preview-line-0-unitPrice','825.0825')
  await page.fill('#preview-line-0-taxRate','1')
  assert.equal(await page.inputValue('#preview-line-0-amountCents'),'2475.25')
  assert.equal(await page.inputValue('#preview-line-0-taxCents'),'24.75')
  assert.equal(await page.inputValue('[data-preview-field="totalCents"]'),'2500.00')
  assert.ok(await page.isDisabled('#preview-save'))
  await page.click('#preview-delete-line-0')
  await page.click('#preview-save')
  await page.waitForSelector('#preview-detail',{ state:'hidden' })
  assert.ok(corrected)
  assert.equal(await page.locator('[data-scan-field]').count(),0)
  const primary = page.locator('#draft-submit')
  assert.match(await primary.innerText(), /提醒管理员/)
  await primary.click()
  await page.waitForSelector('#draft-submit:has-text("刷新材料清单")')
  assert.equal(reminded,1)
  assert.equal(submitted,0)
  confirmed = true
  await primary.click()
  await page.waitForSelector('#draft-submit:has-text("补充签收单")')
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), primary.click()])
  await picker.setFiles(file(1))
  await page.waitForSelector('#draft-submit:has-text("确认提交")')
  await page.waitForSelector('[data-preview-id="2"][data-state="ready"]')
  await primary.click()
  await page.waitForSelector('#draft-confirmation')
  await page.click('.el-message-box .el-button--primary')
  await page.waitForSelector('body[data-submitted="1"]', { state:'attached' })
  assert.equal(submitted,1)
  assert.deepEqual(errors,[])
  console.log('PASS Web invoice, auto-fill, no-edit verification, policy reminder, required receipt and confirmation (mock API)')
} finally { await browser.close() }

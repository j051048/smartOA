import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { compileTemplate, parse } from '@vue/compiler-sfc'
import { Check, Circle, Clock3, Minus, X } from '@lucide/vue'

const states = ['approved', 'pending', 'rejected', 'waiting', 'closed']
const status = { approved: '已同意', pending: '待审批', rejected: '已退回', waiting: '未到达', closed: '已终止' }
const icons = { approved: Check, pending: Clock3, rejected: X, waiting: Circle, closed: Minus }

const source = readFileSync(new URL('../src/ClaimFlow.vue', import.meta.url), 'utf8')
const { descriptor, errors } = parse(source, { filename: 'ClaimFlow.vue' })
assert.deepEqual(errors, [])
const compiled = compileTemplate({
  source: descriptor.template.content,
  filename: 'ClaimFlow.vue',
  id: 'claim-flow',
  compilerOptions: { isCustomElement: tag => ['view', 'text'].includes(tag) },
})
assert.deepEqual(compiled.errors, [])
const { outputText } = ts.transpileModule(compiled.code, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})
const module = { exports: {} }
runInNewContext(outputText, {
  exports: module.exports, module, require: name => name === 'vue' ? vue : (() => { throw new Error(name) })(),
})

const groups = states.map((state, index) => ({
  stage: index + 1,
  name: '环节' + (index + 1),
  state,
  progress: state === 'pending' ? '1/2 已同意' : '',
  members: [{ name: '成员' + (index + 1), role: '主审', state, status: status[state], reason: state === 'rejected' ? '核对原件' : '' }],
}))

async function render() {
  const app = vue.createSSRApp({
    render: module.exports.render,
    setup: () => ({
      claim: { flow: { ruleName: '默认四级审批', ruleVersion: 2 } },
      groups, editable: false, disabled: false, open: false, loading: false,
      error: '', candidates: [], reason: '', selected: 0, stateIcons: icons,
    }),
  })
  app.component('ElButton', { setup: (_, { slots }) => () => vue.h('button', slots.default?.()) })
  app.component('UserRoundPlus', { setup: () => () => vue.h('svg') })
  return renderToString(app)
}

test('审批进度卡片按五种状态渲染独立角标、右侧水印与成员状态图标，并保留状态文案', async () => {
  const html = await render()
  for (const state of states) {
    assert.match(html, new RegExp(`<li class="${state}">`))
    assert.match(html, new RegExp(`class="state-badge ${state}"[^>]*aria-hidden="true"`))
    assert.match(html, new RegExp(`class="state-watermark ${state}"[^>]*aria-hidden="true"`))
    assert.match(html, new RegExp(`class="state-icon ${state}"[^>]*aria-hidden="true"`))
    assert.match(html, new RegExp(`</span>${status[state]}</strong>`))
  }
  for (const text of ['默认四级审批', '· V2', '环节1', '成员1', '1/2 已同意', '核对原件']) assert.ok(html.includes(text), text)
  assert.equal((html.match(/class="state-badge /g) || []).length, states.length)
  assert.equal((html.match(/class="state-watermark /g) || []).length, states.length)
  assert.equal((html.match(/class="state-icon /g) || []).length, states.length)
  assert.ok(html.includes('<svg'))
})

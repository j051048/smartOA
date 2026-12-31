import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { compileTemplate, parse } from '@vue/compiler-sfc'

const states = ['approved', 'pending', 'rejected', 'waiting', 'closed']
const status = { approved: '已同意', pending: '待审批', rejected: '已退回', waiting: '未到达', closed: '已终止' }

const source = readFileSync(new URL('../src/components/ClaimFlow.vue', import.meta.url), 'utf8')
const { descriptor, errors } = parse(source, { filename: 'ClaimFlow.vue' })
assert.deepEqual(errors, [])
const compiled = compileTemplate({
  source: descriptor.template.content,
  filename: 'ClaimFlow.vue',
  id: 'claim-flow',
  compilerOptions: { isCustomElement: tag => ['view', 'text', 'picker'].includes(tag) },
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
      claim: { canDecide: false, stage: 1, flow: { ruleName: '默认四级审批', ruleVersion: 2 } },
      groups, disabled: false, open: false, error: '', loading: false,
      issue: '', candidates: [], options: [], reason: '', selected: -1,
      stages: ['部门负责人', '财务人员', '分管领导', '校领导'],
    }),
  })
  return renderToString(app)
}

test('小程序审批进度按五种状态渲染独立角标、水印与成员图标，并保留状态文案', async () => {
  const html = await render()
  for (const state of states) {
    assert.match(html, new RegExp(`<view class="stage ${state}">`))
    assert.match(html, new RegExp(`<view class="state-badge ${state}"[^>]*aria-hidden="true">`))
    assert.match(html, new RegExp(`<view class="state-watermark ${state}"[^>]*aria-hidden="true">`))
    assert.match(html, new RegExp(`<view class="state-icon ${state}"[^>]*aria-hidden="true">`))
    assert.match(html, new RegExp(`<text class="status ${state}">${status[state]}</text>`))
  }
  for (const text of ['默认四级审批', '· V2', '环节1', '成员1', '1/2 已同意', '核对原件']) assert.ok(html.includes(text), text)
  assert.equal((html.match(/aria-hidden="true"/g) || []).length, states.length * 3)
})

test('小程序样式为每种状态提供对应的角标、水印或状态图标绘制规则', () => {
  const css = source.split('<style scoped>')[1]
  for (const state of states) assert.match(css, new RegExp(`\\.state-badge\\.${state}`), state)
  for (const state of ['approved', 'pending', 'rejected', 'closed']) assert.match(css, new RegExp(`\\.state-watermark\\.${state}::before`), state)
  assert.match(css, /\.state-badge\.waiting::before/)
  assert.match(css, /\.state-badge\.pending::after/)
  assert.match(css, /\.state-badge\.rejected::after/)
})

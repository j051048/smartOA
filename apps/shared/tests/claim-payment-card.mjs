import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { paymentView } from '../claim-payment.ts'

// Build and exercise each real SFC with its own app's Vue version and a controlled HTTP transport.
export function testPaymentCard(source, mobile) {
  const local = createRequire(source)
  const { compileScript, parse } = local('@vue/compiler-sfc')
  const vue = local('vue')
  const { renderToString } = local('vue/server-renderer')
  const ts = local('typescript')
  const { descriptor } = parse(readFileSync(source, 'utf8'), { filename: 'ClaimPayment.vue' })
  const compiled = compileScript(descriptor, {
    id: 'claim-payment', inlineTemplate: true,
    templateOptions: { compilerOptions: { isCustomElement: tag => ['view', 'text'].includes(tag) } },
  })
  const { outputText } = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const paid = { state: 'paid', label: '已登记付款', description: '到账以银行记录为准。', paidOn: '2027-01-06',
    receiptUploaded: false, entryDate: '', bankReference: 'private-reference' }

  test('本人归档单查询付款进度，按单据刷新，忽略过期响应，错误时清除旧记录', async () => {
    const calls = []
    const request = (path, body, auth, signal, register) => new Promise((resolve, reject) => {
      const call = { path, body, auth, resolve, reject }
      calls.push(call)
      if (mobile) register(() => { call.aborted = true })
      else signal.addEventListener('abort', () => { call.aborted = true })
    })
    const exports = {}
    runInNewContext(outputText, {
      exports, AbortController, require: name => {
        if (name === 'vue') return vue
        if (name.endsWith('/api')) return { request }
        if (name.endsWith('/claim-payment')) return { paymentView }
        throw new Error(name)
      },
    })
    const scope = vue.effectScope()
    try {
      const props = vue.reactive({ claimId: 41, revisionKey: 1, amountCents: 19210 })
      const render = scope.run(() => exports.default.setup(props, { expose() {} }))
      const html = async () => { await new Promise(setImmediate); return renderToString(render({}, [])) }
      assert.match(await html(), /正在查询付款进度/)
      assert.equal(calls[0].path, (mobile ? '/' : '') + 'claims/41/payment')
      assert.equal(calls[0].body, undefined)
      if (mobile) assert.equal(calls[0].auth, true)
      props.claimId = 42
      await vue.nextTick()
      assert.equal(calls[0].aborted, true)
      assert.equal(calls[1].path, (mobile ? '/' : '') + 'claims/42/payment')
      calls[1].resolve(paid)
      calls[0].resolve({ ...paid, state: 'posted', label: '前一笔已入账' })
      const current = await html()
      for (const word of ['审批已通过', '192.10', '已登记付款', '2027-01-06', '待上传', '待入账', '到账以银行记录为准','下一步由出纳补充银行回单']) assert.ok(current.includes(word), current)
      assert.doesNotMatch(current, /前一笔|private-reference/)
      if (mobile) props.revisionKey++
      else render({}, []).children[0].children.at(-1).props.onClick()
      await vue.nextTick()
      calls[2].reject(new Error('internal details'))
      const error = await html()
      assert.match(error, /重新查询/)
      assert.doesNotMatch(error, /2027-01-06|已登记付款|internal details/)
      const button = render({}, []).children[0].children.at(-1)
      button.props[mobile ? 'onTap' : 'onClick']()
      await vue.nextTick()
      calls[3].resolve({ ...paid, state: 'posted', label: '已入账', entryDate: '2027-01-09', receiptUploaded: true })
      assert.match(await html(), /已上传.*2027-01-09/s)
      render({}, []).children[0].children.at(-1).props[mobile ? 'onTap' : 'onClick']()
      await vue.nextTick()
      calls[4].resolve({ ...paid, state: 'failed', label: '付款未成功', receiptUploaded: true })
      const released = await html()
      assert.match(released, /审批已通过.*财务将重新核对付款.*无需重复报账/s)
      assert.doesNotMatch(released, /已上传|2027-01-06|已入账|private-reference/)
    } finally { scope.stop() }
  })
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { toCents, getStatus, precheck } from '../src/reimbursement.ts'

test('金额按字符串转分，不丢失小数', () => {
  for (const [value, cents] of [
    ['0.01', 1], ['1.1', 110], ['19.99', 1999], ['10000', 1000000],
    ['100000.00', 10000000], ['999999999.99', 99999999999],
  ]) assert.equal(toCents(value), cents)
})

test('拒绝非法格式、非正数与超限金额', () => {
  for (const input of ['', '0', '0.00', '1.999', '1.', '-1', '1e2', 'NaN', '1000000000']) {
    assert.equal(toCents(input), null)
  }
})

const expense = { category: 'rental', amountCents: 1000000 }
const response = {
  ...expense, band: 'boundary', reviewRequired: true, canSubmit: false,
  ruleVersion: 1, policyName: '试点', requirements: [{code:'voucher', label:'报账凭证', min:1, max:8}],
  notices: ['金额边界待确认'], approvalSteps: ['部门负责人', '财务人员', '分管领导', '校领导'],
}

test('只发送类型和整数分，展示后端返回的边界与复核提示', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json(response))
  assert.deepEqual(await precheck(expense), response)
  const [path, init] = send.mock.calls[0].arguments
  assert.equal(path, '/api/v1/reimbursements/precheck')
  assert.equal(init.method, 'POST')
  assert.deepEqual(JSON.parse(init.body), expense)
})

test('金额不匹配或缺少校领导终审时拒绝结果', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...response, amountCents: 1 }))
  await assert.rejects(precheck(expense), { disconnected: false })
  send.mock.mockImplementation(async () => Response.json({ ...response, approvalSteps: response.approvalSteps.slice(0, 3) }))
  await assert.rejects(precheck(expense), { disconnected: false })
})

test('允许本机与单校服务，拒绝未知部署模式', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  for (const mode of ['local', 'school', 'unknown']) {
    send.mock.mockImplementation(async () => Response.json({status:'ok', service:'campus-office', mode, rulesReady:false}))
    if (mode === 'unknown') await assert.rejects(getStatus(), { disconnected: true })
    else assert.deepEqual(await getStatus(), { mode, rulesReady:false })
  }
})

test('后端不可达时显式离线，不提供模拟预检', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('offline') })
  await assert.rejects(getStatus(), { disconnected: true })
  await assert.rejects(precheck(expense), { disconnected: true })
})

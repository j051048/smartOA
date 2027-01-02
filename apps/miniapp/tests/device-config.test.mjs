import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wechatTarget, checkPublicSettings } from '../scripts/device-config.ts'

const id = 'wx123456abcdef0987'
const root = 'https://oa.test-campus.cn'

test('微信本地游客包和真机包使用独立目标并拒绝混用', () => {
  assert.deepEqual(wechatTarget(), { appId: 'touristappid', device: false })
  assert.equal(wechatTarget('', 'http://127.0.0.1:18080').device, false)
  assert.throws(() => wechatTarget('', '', true))
  for (const v of ['', 'touristappid', 'wx0000000000000000', id + ' ']) assert.throws(() => wechatTarget(v, root, true))
  assert.deepEqual(wechatTarget(id, root + '/', true), { appId: id, device: true })
  assert.equal(wechatTarget(id, root).device, true)
})

test('示例配置仅限离线演练，不能与真机配置混用', () => {
  const sampleId = 'wxRehearsalOnly123'
  const sampleUrl = 'https://campus-rehearsal.example.org'
  assert.deepEqual(wechatTarget(sampleId, sampleUrl, true, true), { appId: sampleId, device: true })
  for (const [app, url] of [[sampleId, root], [id, sampleUrl], [id, root]]) {
    assert.throws(() => wechatTarget(app, url, true, true))
  }
  for (const [app, url] of [[sampleId, root], [id, sampleUrl], [sampleId, sampleUrl], [id, 'https://oa.example.com']]) {
    assert.throws(() => wechatTarget(app, url, true))
  }
})

test('真机域名检查禁止回环、内网 IP、非根路径、明文和夹带凭据', () => {
  for (const origin of ['', 'https://localhost', 'https://a.local', 'http://campus.cn', 'https://127.1',
    'https://[::1]', 'https://192.168.0.1', 'https://oa.localhost', 'https://name:pw@campus.cn', root + ':443',
    root + '/api/v1', root + '?k=v', root + '#page', root + '/./', root + ' ']) {
    assert.throws(() => wechatTarget(id, origin, true), error => !origin || !error.message.includes(origin))
  }
})

test('前端环境变量不得带入服务端凭据，报错中不回显配置值', () => {
  assert.doesNotThrow(() => checkPublicSettings({ VITE_CAMPUS_WECHAT_APP_ID:id, VITE_CAMPUS_API_BASE_URL:root }))
  for (const key of ['VITE_CAMPUS_WECHAT_APPSECRET','VITE_CAMPUS_API_KEY','VITE_CAMPUS_PASSWORD',
    'VITE_CAMPUS_COMPANY_AI_KEY','VITE_DEEPSEEK_KEY','VITE_DEEPSEEK_APIKEY','VITE_CAMPUS_GATEWAY_KEY']) {
    assert.throws(() => checkPublicSettings({ [key]: 'not-for-output' }), e => !e.message.includes('not-for-output'))
  }
})

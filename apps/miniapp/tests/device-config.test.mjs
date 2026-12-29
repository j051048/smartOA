import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wechatTarget, checkPublicSettings } from '../scripts/device-config.ts'

const id = 'wx123456abcdef0987'
const root = 'https://oa.campus.example.com'

test('微信本地游客包和真机包使用独立目标并拒绝混用', () => {
  assert.deepEqual(wechatTarget(), { appId: 'touristappid', device: false })
  assert.equal(wechatTarget('', 'http://127.0.0.1:18080').device, false)
  assert.throws(() => wechatTarget('', '', true))
  for (const v of ['', 'touristappid', 'wx0000000000000000', id + ' ']) assert.throws(() => wechatTarget(v, root, true))
  assert.deepEqual(wechatTarget(id, root + '/', true), { appId: id, device: true })
  assert.equal(wechatTarget(id, root).device, true)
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
  for (const key of ['VITE_CAMPUS_WECHAT_APPSECRET','VITE_CAMPUS_API_KEY','VITE_CAMPUS_PASSWORD']) {
    assert.throws(() => checkPublicSettings({ [key]: 'not-for-output' }), e => !e.message.includes('not-for-output'))
  }
})

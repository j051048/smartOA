import test from 'node:test'
import assert from 'node:assert/strict'
import { compareVersions, endpoint, fetchVersions, normalizeRevision } from './version-check.mjs'
import { releasePattern } from './delivery-format.mjs'

const status = { status: 'ok', service: 'campus-office', mode: 'local', rulesReady: true, version: '1.0.0-rc.2', revision: 'abc1234' }
const web = { version: '1.0.0-rc.2', revision: 'abc1234' }

test('站点与交付单接受相同的 RC 补丁版本，拒绝多余段和非数字后缀', () => {
  for (const version of ['1.0.0', '1.0.0-rc.4', '1.0.0-rc.4.1']) {
    assert.ok(releasePattern.test(version))
    assert.equal(compareVersions({ ...status, version }, { ...web, version }).version, version)
  }
  for (const version of ['1.0.0.1', '1.0.0-rc.4.', '1.0.0-rc.4.1.2', '1.0.0-rc.4.x']) {
    assert.ok(!releasePattern.test(version))
    assert.throws(() => compareVersions({ ...status, version }, { ...web, version }), /API 未返回有效/)
  }
})

test('版本与构建标识一致时返回发布证明', () => {
  assert.deepEqual(compareVersions(status, web), { version: '1.0.0-rc.2', revision: 'abc1234' })
  assert.equal(normalizeRevision('  abc1234 '), 'abc1234')
  assert.equal(normalizeRevision(''), null)
  assert.equal(normalizeRevision(undefined), null)
})

test('缺少版本或构建标识、版本或标识不一致均拒绝发布', () => {
  assert.throws(() => compareVersions({ ...status, service: 'other' }, web), /不是校园服务响应/)
  assert.throws(() => compareVersions({ ...status, version: undefined }, web), /API 未返回有效的 version/)
  assert.throws(() => compareVersions(status, { version: 'not-semver', revision: 'abc1234' }), /Web 未返回有效的 version/)
  assert.throws(() => compareVersions(status, { ...web, version: '1.0.0-rc.3' }), /版本不一致/)
  assert.throws(() => compareVersions({ ...status, revision: undefined }, web), /缺少构建标识.*API=unknown.*Web=abc1234/)
  assert.throws(() => compareVersions(status, { version: '1.0.0-rc.2' }), /缺少构建标识.*API=abc1234.*Web=unknown/)
  assert.throws(() => compareVersions(status, { ...web, revision: 'def5678' }), /构建标识不一致/)
  assert.throws(() => compareVersions({ ...status, revision: 'bad revision' }, web), /构建标识格式无效/)
  assert.throws(() => normalizeRevision('tag\ninjected'), /构建标识格式无效/)
  assert.throws(() => normalizeRevision(123), /构建标识格式无效/)
})

test('站点地址只接受 HTTPS 根地址，本机回环允许 HTTP', () => {
  assert.equal(endpoint('https://office.school.example/', '/version.json'), 'https://office.school.example/version.json')
  assert.equal(endpoint('http://127.0.0.1:18080', '/api/v1/status'), 'http://127.0.0.1:18080/api/v1/status')
  assert.equal(endpoint('http://localhost:18080', '/version.json'), 'http://localhost:18080/version.json')
  for (const bad of ['http://office.school.example', 'ftp://office.school.example', 'https://user:secret@office.school.example', 'https://office.school.example/subpath', 'https://office.school.example/?x=1', 'not-a-url']) {
    assert.throws(() => endpoint(bad, '/version.json'))
  }
})

test('抓取两端 JSON 并拒绝 HTTP 错误、HTML 回退和非 JSON 内容', async () => {
  const seen = []
  const fetchImpl = async (url) => {
    seen.push(url)
    return String(url).endsWith('/version.json')
      ? Response.json(web)
      : Response.json(status)
  }
  const result = await fetchVersions('https://office.school.example', 'https://office.school.example', { fetchImpl })
  assert.deepEqual(result, {
    version: '1.0.0-rc.2',
    revision: 'abc1234',
    apiUrl: 'https://office.school.example/api/v1/status',
    webUrl: 'https://office.school.example/version.json',
  })
  assert.deepEqual(seen.sort(), [result.apiUrl, result.webUrl])

  const htmlFallback = async (url) => String(url).endsWith('/version.json')
    ? new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } })
    : Response.json(status)
  await assert.rejects(fetchVersions('https://office.school.example', 'https://office.school.example', { fetchImpl: htmlFallback }), /未返回 JSON/)

  const missing = async () => new Response('not found', { status: 404 })
  await assert.rejects(fetchVersions('https://office.school.example', 'https://office.school.example', { fetchImpl: missing }), /HTTP 404/)

  const invalidJson = async () => new Response('{', { status: 200, headers: { 'content-type': 'application/json' } })
  await assert.rejects(fetchVersions('https://office.school.example', 'https://office.school.example', { fetchImpl: invalidJson }), /JSON 无法解析/)

  const timeout = async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) }
  await assert.rejects(fetchVersions('https://office.school.example', 'https://office.school.example', { fetchImpl: timeout }), /请求超时/)
})

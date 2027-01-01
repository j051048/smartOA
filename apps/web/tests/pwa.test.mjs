import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { registerPwa } from '../src/pwa.ts'
import { buildInfo } from '../pwa/build-info.ts'
import {
  createServiceWorker,
  PWA_CACHE_PREFIX,
  PWA_PUBLIC_ASSETS,
  PWA_STATIC_REVISION,
} from '../pwa/service-worker.ts'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const read = (path) => readFileSync(join(root, path), 'utf8')

test('PWA manifest 可安装，图标文件真实且尺寸一致', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'))
  assert.equal(manifest.lang, 'zh-CN')
  assert.equal(manifest.name, '校园智慧办公')
  assert.equal(manifest.short_name, '智慧办公')
  assert.equal(manifest.start_url, '/')
  assert.equal(manifest.scope, '/')
  assert.equal(manifest.display, 'standalone')
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i)
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i)
  assert.ok(manifest.description.length > 20)
  assert.ok(Array.isArray(manifest.icons))
  const seen = new Set()
  for (const icon of manifest.icons) {
    const file = join(root, 'public', icon.src)
    assert.ok(existsSync(file), `缺少图标 ${icon.src}`)
    const bytes = readFileSync(file)
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${icon.src} 不是 PNG`)
    const [width, height] = icon.sizes.split('x').map(Number)
    assert.equal(bytes.readUInt32BE(16), width)
    assert.equal(bytes.readUInt32BE(20), height)
    assert.equal(icon.type, 'image/png')
    assert.ok(['any', 'maskable'].includes(icon.purpose))
    assert.ok(icon.src.startsWith('/icons/'))
    seen.add(`${width}:${icon.purpose}`)
  }
  for (const required of ['192:any', '512:any', '192:maskable', '512:maskable']) assert.ok(seen.has(required), `缺少 ${required} 图标`)
  for (const icon of manifest.icons) assert.ok(PWA_PUBLIC_ASSETS.includes(icon.src), `预缓存缺少 ${icon.src}`)
  const apple = readFileSync(join(root, 'public/icons/apple-touch-icon.png'))
  assert.equal(apple.readUInt32BE(16), 180)
  assert.equal(apple.readUInt32BE(20), 180)
})

test('index.html 接入 manifest 与 iOS 元信息，仅生产构建注册 Service Worker', () => {
  const html = read('index.html')
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest" \/>/)
  assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png" sizes="180x180" \/>/)
  assert.match(html, /<meta name="theme-color" content="#104b58" \/>/)
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes" \/>/)
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="校园智慧办公" \/>/)
  for (const [, href] of html.matchAll(/(?:rel="manifest"|rel="apple-touch-icon")[^>]*href="([^"]+)"|href="([^"]+)"[^>]*rel="(?:manifest|apple-touch-icon)"/g)) {
    const path = href || ''
    if (path) assert.ok(existsSync(join(root, 'public', path)), `缺少 ${path}`)
  }
  assert.match(read('src/main.ts'), /registerPwa\(\{ enabled: import\.meta\.env\.PROD \}\)/)
  const app = read('src/App.vue')
  assert.match(app, /<InstallApp \/>/)
  assert.match(app, /无需安装微信，浏览器可直接用校园账号（职工账号）和密码登录/)
  assert.doesNotMatch(app, /wechat\/login/)
})

test('PWA 静态资源列表均存在，且不包含接口或业务数据', () => {
  assert.match(PWA_STATIC_REVISION, /^\d{4}-\d{2}-\d{2}\.\d+$/)
  assert.equal(new Set(PWA_PUBLIC_ASSETS).size, PWA_PUBLIC_ASSETS.length)
  for (const path of PWA_PUBLIC_ASSETS) {
    assert.ok(existsSync(join(root, 'public', path)), `缺少 public${path}`)
    assert.doesNotMatch(path, /^\/api(?:\/|$)/)
  }
})

test('registerPwa 仅在启用且浏览器支持时注册，失败不影响页面', async () => {
  let calls = 0
  assert.equal(await registerPwa({ enabled: false, container: { async register() { calls += 1 } } }), false)
  assert.equal(calls, 0)
  assert.equal(await registerPwa({ enabled: true }), false)

  const options = []
  const success = await registerPwa({
    enabled: true,
    container: { async register(...args) { options.push(args); return {} } },
  })
  assert.equal(success, true)
  assert.deepEqual(options, [['/sw.js', { scope: '/', updateViaCache: 'none' }]])

  const errors = []
  const failure = await registerPwa({
    enabled: true,
    container: { async register() { throw new Error('registration denied') } },
    onError: (error) => errors.push(error),
  })
  assert.equal(failure, false)
  assert.equal(errors.length, 1)
  assert.equal(errors[0].message, 'registration denied')
})

function fakeResponse(body, { ok = true, type = 'basic', vary = null, requestOrigin = false } = {}) {
  return {
    body,
    ok,
    type,
    vary,
    requestOrigin,
    clone() { return fakeResponse(body, { ok, type, vary, requestOrigin }) },
  }
}

function makeWorker(version, precache, network) {
  const listeners = {}
  const stores = new Map()
  const state = { networkCalls: [], claimed: 0, network }
  const keyOf = (request) => new URL(typeof request === 'string' ? request : request.url, 'https://school.example').href
  class FakeRequest {
    constructor(input, init = {}) {
      this.url = keyOf(input)
      this.method = init.method || (typeof input === 'object' && input?.method) || 'GET'
      this.headers = new Headers(init.headers || (typeof input === 'object' && input?.headers) || {})
      this.mode = init.mode || (typeof input === 'object' && input?.mode) || 'cors'
    }
  }
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map())
      const store = stores.get(name)
      return {
        async match(request, options) { return caches.match(request, options) },
        async put(request, response) { store.set(keyOf(request), response) },
        async addAll(requests) {
          for (const request of requests) store.set(keyOf(request), fakeResponse(`precache:${keyOf(request)}`))
        },
      }
    },
    async keys() { return [...stores.keys()] },
    async delete(name) { return stores.delete(name) },
    async match(request, options = {}) {
      for (const store of stores.values()) {
        const found = store.get(keyOf(request))
        if (!found) continue
        // 模拟真实静态服务器的 Vary: Origin：缓存响应与请求的 Origin 头不一致时默认不命中。
        if (found.vary === 'Origin' && !options.ignoreVary) {
          const incomingOrigin = Boolean(request.headers && request.headers.has && request.headers.has('origin'))
          if (incomingOrigin !== Boolean(found.requestOrigin)) continue
        }
        return fakeResponse(found.body, {
          ok: found.ok,
          type: found.type,
          vary: found.vary,
          requestOrigin: found.requestOrigin,
        })
      }
      return undefined
    },
  }
  const sandbox = {
    self: {
      location: { origin: 'https://school.example' },
      addEventListener(type, fn) { listeners[type] = fn },
      clients: { async claim() { state.claimed += 1 } },
    },
    caches,
    URL,
    Headers,
    Request: FakeRequest,
    Response: { error: () => fakeResponse('', { ok: false, type: 'error' }) },
    fetch: async (request) => {
      state.networkCalls.push(keyOf(request))
      return state.network(request)
    },
  }
  vm.runInNewContext(createServiceWorker({ version, precache }), sandbox)
  state.listeners = listeners
  state.stores = stores
  state.cacheName = PWA_CACHE_PREFIX + version
  state.request = (url, init = {}) => new FakeRequest(url, init)
  state.dispatch = (request) => {
    let responded
    listeners.fetch({
      request,
      respondWith(promise) { responded = promise },
      waitUntil() {},
    })
    return responded
  }
  return state
}

test('Service Worker 预缓存应用外壳，API 与带凭据请求全部直连网络', async () => {
  const worker = makeWorker('test-1', ['/', '/index.html', '/assets/app-abc.js'], async () => fakeResponse('<html>online</html>'))
  let installing
  worker.listeners.install({ waitUntil(promise) { installing = promise } })
  await installing
  assert.deepEqual([...worker.stores.get(worker.cacheName).keys()], [
    'https://school.example/',
    'https://school.example/index.html',
    'https://school.example/assets/app-abc.js',
  ])

  const bypass = [
    worker.request('/api/v1/auth/login', { method: 'POST' }),
    worker.request('/api/v1/status'),
    worker.request('/api/v1/auth/me', { headers: { Authorization: 'Bearer secret' } }),
    worker.request('/api/v1/admin/export?token=secret', { method: 'POST' }),
    worker.request('/assets/app-abc.js', { method: 'POST' }),
    worker.request('/assets/app-abc.js', { headers: { Range: 'bytes=0-10' } }),
    worker.request('/api/v1/wechat/messages'),
    worker.request('/version.json'),
    worker.request('https://other.example/assets/app-abc.js'),
    worker.request('https://school.example:8443/api/v1/status'),
  ]
  for (const request of bypass) assert.equal(worker.dispatch(request), undefined, `不应拦截 ${request.method} ${request.url}`)
  assert.equal(worker.networkCalls.length, 0)

  // 已预缓存的静态资源命中缓存，不发网络请求。
  const cachedAsset = await worker.dispatch(worker.request('/assets/app-abc.js'))
  assert.equal(cachedAsset.body, 'precache:https://school.example/assets/app-abc.js')
  assert.equal(worker.networkCalls.length, 0)

  // 导航在线时更新外壳缓存。
  const online = await worker.dispatch(worker.request('/expenses?id=1', { mode: 'navigate' }))
  assert.equal(online.body, '<html>online</html>')
  assert.equal(worker.stores.get(worker.cacheName).get('https://school.example/index.html').body, '<html>online</html>')
  assert.deepEqual([...worker.stores.get(worker.cacheName).keys()], [
    'https://school.example/',
    'https://school.example/index.html',
    'https://school.example/assets/app-abc.js',
  ])
  assert.equal(worker.stores.get(worker.cacheName).size, 3)
})

test('Web 构建版本文件只包含公开版本信息并校验构建标识', () => {
  assert.deepEqual(buildInfo('1.0.0-rc.2', ''), { version: '1.0.0-rc.2' })
  assert.equal(buildInfo('1.0.0-rc.4.1').version, '1.0.0-rc.4.1')
  assert.throws(() => buildInfo('1.0.0-rc.4.1.2'), /package version/)
  assert.deepEqual(buildInfo('1.0.0-rc.2', ' abc123.rc-2 '), { version: '1.0.0-rc.2', revision: 'abc123.rc-2' })
  assert.throws(() => buildInfo('1.0.0-rc.2', 'bad revision'), /CAMPUS_BUILD_REVISION/)
  assert.throws(() => buildInfo('not-a-version', 'abc123'), /package version/)
})

test('Service Worker 命中带 Vary: Origin 的预缓存静态资源与离线外壳', async () => {
  const worker = makeWorker('vary-1', ['/index.html', '/assets/app-abc.js'], async () => {
    throw new TypeError('offline')
  })
  let installing
  worker.listeners.install({ waitUntil(promise) { installing = promise } })
  await installing
  const store = worker.stores.get(worker.cacheName)
  // 预缓存请求没有 Origin；带 crossorigin 的模块/样式请求会带 Origin，二者 URL 相同。
  store.set('https://school.example/assets/app-abc.js', fakeResponse('precached-with-vary', { vary: 'Origin' }))
  store.set('https://school.example/index.html', fakeResponse('<html>offline-shell</html>', { vary: 'Origin' }))

  const asset = await worker.dispatch(worker.request('/assets/app-abc.js', {
    headers: { Origin: 'https://school.example' },
  }))
  assert.equal(asset.body, 'precached-with-vary')
  assert.equal(worker.networkCalls.length, 0)

  const shell = await worker.dispatch(worker.request('/expenses', {
    mode: 'navigate',
    headers: { Origin: 'https://school.example' },
  }))
  assert.equal(shell.body, '<html>offline-shell</html>')
  assert.equal(shell.ok, true)
  assert.equal(worker.networkCalls.length, 1)
})

test('Service Worker 断网回退应用外壳，旧缓存清理且不缓存接口响应', async () => {
  let online = false
  const worker = makeWorker('test-2', ['/index.html'], async () => {
    if (!online) throw new TypeError('offline')
    return fakeResponse('network')
  })
  let installing
  worker.listeners.install({ waitUntil(promise) { installing = promise } })
  await installing

  const offline = await worker.dispatch(worker.request('/', { mode: 'navigate' }))
  assert.equal(offline.body, 'precache:https://school.example/index.html')
  assert.equal(offline.ok, true)
  assert.equal(worker.networkCalls.length, 1)

  online = true
  assert.equal((await worker.dispatch(worker.request('/report', { mode: 'navigate' }))).body, 'network')
  online = false
  assert.equal((await worker.dispatch(worker.request('/report', { mode: 'navigate' }))).body, 'network')

  // 未缓存的同源静态资源联网后会进入运行时缓存；离线未缓存资源则报错，不伪造页面。
  const image = worker.request('/icons/icon-192.png')
  worker.network = async () => fakeResponse('png-bytes')
  assert.equal((await worker.dispatch(image)).body, 'png-bytes')
  worker.network = async () => { throw new TypeError('offline') }
  assert.equal((await worker.dispatch(image)).body, 'png-bytes')
  await assert.rejects(worker.dispatch(worker.request('/assets/not-cached.js')))

  // 业务 GET 即使在线也不写入任何缓存。
  worker.network = async () => fakeResponse('{"items":[]}')
  const apiRequest = worker.request('/api/v1/workbench/todos')
  assert.equal(worker.dispatch(apiRequest), undefined)
  for (const store of worker.stores.values()) {
    for (const key of store.keys()) assert.doesNotMatch(key, /\/api\//)
  }

  worker.stores.set('campus-office-pwa-old', new Map([
    ['https://school.example/old', fakeResponse('old')],
  ]))
  worker.stores.set('other-app-cache', new Map([
    ['https://school.example/other', fakeResponse('other')],
  ]))
  let activating
  worker.listeners.activate({ waitUntil(promise) { activating = promise } })
  await activating
  assert.deepEqual([...worker.stores.keys()], [worker.cacheName, 'other-app-cache'])
  assert.equal(worker.claimed, 1)
})

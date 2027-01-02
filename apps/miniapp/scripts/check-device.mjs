// Offline checks only. No credentials, network, upload or login to a WeChat account.
import { strict as assert } from 'node:assert'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { runInNewContext } from 'node:vm'
import { loadEnv } from 'vite'
import { checkPublicSettings, wechatTarget } from './device-config.ts'
import { compiledClaimPhoto, compiledMaterialUpload } from './compiled-client.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const device = process.argv.includes('--device')
const build = join(root, 'dist', device ? 'device' : 'build', 'mp-weixin')
const env = loadEnv(device ? 'device' : 'production', root)
checkPublicSettings(env)
const target = wechatTarget(env.VITE_CAMPUS_WECHAT_APP_ID, env.VITE_CAMPUS_API_BASE_URL, device,
  process.env.CAMPUS_DEVICE_REHEARSAL === '1')
const origin = (env.VITE_CAMPUS_API_BASE_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '')
assert.ok(existsSync(join(build, 'app.json')), '请先构建对应的微信包。')

function collect(folder) {
  const files = []
  for (const item of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, item.name)
    assert.ok(!item.isSymbolicLink(), '包内存在符号链接')
    if (item.isDirectory()) files.push(...collect(path))
    else files.push(relative(build, path).split(sep).join('/'))
  }
  return files
}
const files = new Set(collect(build))
const read = file => readFileSync(join(build, file), 'utf8')
const json = file => JSON.parse(read(file))
const app = json('app.json')
const project = json('project.config.json')
const manifest = JSON.parse(readFileSync(join(root, 'src/pages.json'), 'utf8'))
assert.deepEqual(app.pages, manifest.pages.map(p => p.path), '编译包页面与源码不一致，请重新构建')
assert.deepEqual(app.tabBar.list.map(t => t.pagePath), manifest.tabBar.list.map(t => t.pagePath))
assert.ok(project.appid === target.appId, '微信项目 AppID 与本次配置不一致')
assert.equal(project.setting.urlCheck, target.device, '微信项目域名检查开关不符合构建目标')
if (target.device && files.has('project.private.config.json')) {
  assert.notEqual(json('project.private.config.json').setting?.urlCheck, false, '开发者工具私有配置关闭了域名检查')
}
const parts = ['.js', '.wxml', '.json']
function checkRef(owner, ref, suffixes) {
  const path = ref.startsWith('/') ? join(build, ref) : resolve(build, dirname(owner), ref)
  const name = relative(build, path).split(sep).join('/')
  for (const ext of suffixes) assert.ok(files.has(name + ext), owner + ' 引用缺失或大小写不符 ' + name + ext)
}
assert.equal(app.pages[0], 'pages/login/index')
const packages = app.subPackages || app.subpackages || []
const routes = packages.flatMap(p => p.pages.map(page => p.root + '/' + page))
assert.deepEqual(routes.slice().sort(),manifest.subPackages.flatMap(p => p.pages.map(page => p.root + '/' + page.path)).sort())
const allRoutes = [...app.pages, ...routes]
assert.equal(new Set(allRoutes).size, allRoutes.length)
for (const page of allRoutes) checkRef('app.json', page, parts)
for (const tab of app.tabBar.list) {
  assert.ok(app.pages.includes(tab.pagePath))
  for (const path of [tab.iconPath, tab.selectedIconPath]) checkRef('app.json', path, [''])
}
let bytes = 0
for (const file of files) {
  bytes += statSync(join(build, file)).size
  assert.doesNotMatch(file, /(?:\.map|\.pem|\.pfx|\.key|\.env(?:\..*)?)$/i)
  if (file.endsWith('.json')) {
    for (const ref of Object.values(json(file).usingComponents || {})) checkRef(file, ref, parts)
  }
  if (file.endsWith('.js')) {
    const code = read(file)
    for (const match of code.matchAll(/\brequire\(["']([^"']+)["']\)/g)) checkRef(file, match[1], [''])
    assert.ok(!/\?\?|\?\.\w|\.(?:matchAll|flatMap|fromEntries)\(/.test(code), file + ' 含未降级的 JS 特性')
    if (target.device) assert.ok(!/https?:\/\/(?:127\.0\.0\.1|localhost)\b/.test(code), '真机包残留本机接口')
  }
}
// Conservative project budget for the combined build, including developer config.
assert.ok(bytes <= 2 * 1024 * 1024, '本项目微信包超过 2 MiB 试点预警线')
const mainBytes = [...files].filter(f => !packages.some(p => f.startsWith(p.root+'/'))).reduce((sum, f) => sum + statSync(join(build,f)).size,0)
assert.ok(mainBytes < 1450000, '主包体积超出项目性能预算')
console.log('PASS miniapp main package', mainBytes, 'bytes,', packages.length, 'subpackages')
console.log('PASS WeChat bundle', allRoutes.length, 'pages,', app.tabBar.list.length, 'tabs,', bytes, 'bytes,',
  target.device ? 'HTTPS + URL validation' : 'tourist local only')

// Execute only our generated modules. All uni/wx functions below are in-memory test doubles.
const calls = []
const uni = {
  request: opts => calls.push(opts),
  uploadFile: opts => calls.push(opts),
  downloadFile: opts => calls.push(opts),
  reLaunch: opts => calls.push(opts),
}
function module(name) {
  if (name === './common/vendor.js') return { index: uni }
  assert.ok(['./api.js', './domain.js', './budget.js', './office.js'].includes(name))
  const exports = {}
  runInNewContext(read(name.slice(2)), { exports, require: module }, { timeout: 3000 })
  return exports
}
const api = module('./api.js')
assert.ok(api.baseURL === origin, '编译后的 API 根地址与配置不符')
function take(path, authenticated = true) {
  const call = calls.shift()
  assert.ok(call, '未发出预期的请求 ' + path)
  assert.ok(call.url === origin + '/api/v1' + path, '接口路径错误')
  assert.equal(call.header.Authorization, authenticated ? 'Bearer sample-token' : undefined)
  return call
}
const signed = api.login('sample', 'demo')
take('/auth/login', false).success({ statusCode: 200, data: { token: 'sample-token', user: { id: 1, roles: ['teacher'], enabled: true } } })
await signed
const sample = { id: 7, name: 'demo.pdf', size: 120 }
function uploaded() {
  const opts = take('/attachments')
  assert.equal(opts.name, 'file')
  opts.success({ statusCode: 200, data: JSON.stringify(sample) })
  return opts.filePath
}
const pending = api.uploadAttachment('demo.pdf')
assert.equal(uploaded(), 'demo.pdf')
assert.equal((await pending).id, 7)
const dropped = api.uploadAttachment('offline.pdf')
take('/attachments').fail({ errMsg: 'uploadFile:fail timeout' })
await assert.rejects(dropped, /上传失败/)
const download = api.downloadAttachment(7)
take('/attachments/7').success({ statusCode: 200, tempFilePath: 'wxfile://tmp/document' })
assert.equal(await download, 'wxfile://tmp/document')
if (!device) {
  const legacy = compiledClaimPhoto(api, 'sample.png', 120)
  assert.equal(uploaded(), 'sample.png')
  await legacy
}

// Fire the compiled camera, album, and chat buttons, not a copy of their handlers.
const template = read('components/Attachments.wxml')
let component, selection, changed, exposed
const staged = new Set()
const storage = {
  copyFile(opts) {
    assert.ok(['wxfile://tmp/opaque', 'wxfile://tmp/mismatch.jpg', 'wxfile://tmp/mismatch.pdf'].includes(opts.srcPath))
    staged.add(opts.destPath)
    opts.success()
  },
  unlink(opts) { assert.ok(staged.delete(opts.filePath)) },
}
const vendor = {
  materialUpload: compiledMaterialUpload(read('common/vendor.js')),
  defineComponent: v => v, _export_sfc: v => v, watch() {}, onUnmounted() {},
  ref: value => ({ value }), computed: fn => ({ get value() { return fn() } }),
  e: (...items) => Object.assign({}, ...items), f: (rows, fn) => rows.map(fn), unref: v => v, o: handler => handler, t: String,
  index: {
    showActionSheet: opts => opts.success({ tapIndex: 0 }),
    chooseMessageFile: opts => { selection = opts },
    getFileSystemManager: () => storage,
    getImageInfo: opts => opts.success({ type: 'jpeg' }),
  },
}
const imports = { '../common/vendor.js': vendor, '../api.js': api, '../office.js': module('./office.js') }
const wx = {
  env: { USER_DATA_PATH: 'wxfile://usr' },
  chooseMedia: opts => { selection = opts },
  createComponent: value => { component = value },
}
vendor.wx$1 = wx
runInNewContext(read('components/Attachments.js'), { wx, require: key => imports[key] })
const props = { editable: true, files: [], rules: [] }
let failures
const render = component.setup(props, { expose(actions) { exposed = actions }, emit(name, value) {
  if (name === 'change') changed = value
  if (name === 'failures') failures = value
} })
function click(kind) {
  changed = selection = undefined
  const tag = template.match(new RegExp('<button[^>]*id="attachment-' + kind + '"[^>]*>'))?.[0]
  const handler = tag?.match(/bindtap="\{\{(\w+)}}"/)?.[1]
  assert.ok(handler)
  render(props, [])[handler]()
  assert.equal(selection.count, kind === 'camera' ? 1 : (props.capacity ?? 8) - props.files.length)
  return selection
}
const tick = () => new Promise(resolve => setImmediate(resolve))
for (const kind of ['camera', 'image', 'pdf']) {
  const opts = click(kind)
  const path = 'wxfile://tmp/opaque'
  if (kind === 'pdf') {
    assert.ok(opts.extension.includes('pdf'))
    opts.success({ tempFiles: [{ path, name: '合同.PDF', size: 120 }] })
  } else {
    assert.deepEqual([...opts.sourceType], [kind === 'camera' ? 'camera' : 'album'])
    assert.deepEqual([...opts.mediaType], ['image'])
    opts.success({ tempFiles: [{ tempFilePath: path, size: 120 }] })
  }
  await tick()
  const file = uploaded()
  assert.ok(staged.has(file))
  assert.match(file, kind === 'pdf' ? /\.pdf$/ : /\.jpeg$/)
  await tick()
  assert.equal(changed[0].id, 7)
  assert.equal(staged.size, 0)
}
// An opaque temporary file may also carry another supported extension.
// The document picker and image picker must not exchange the upload type.
for (const [kind, file, suffix] of [
  ['pdf', { path: 'wxfile://tmp/mismatch.jpg', name: '合同.PDF', size: 120 }, '.pdf'],
  ['image', { tempFilePath: 'wxfile://tmp/mismatch.pdf', size: 120 }, '.jpeg'],
]) {
  click(kind).success({ tempFiles: [file] })
  await tick()
  const path = uploaded()
  assert.ok(staged.has(path) && path.endsWith(suffix))
  await tick()
  assert.equal(changed[0].id, 7)
  assert.equal(staged.size, 0)
}
console.log('PASS compiled mismatched photo and chat PDF suffixes, staged copy cleanup')
props.rules = [{ code: 'receipt', label: '签收单', min: 1, max: 2 }]
for (const kind of ['pdf','image']) {
  const paths = [1,2,3].map(n => 'wxfile://tmp/invoice-' + n + (kind === 'pdf' ? '.pdf' : '.jpg'))
  const opts = click(kind)
  opts.success({ tempFiles: paths.map(path => ({ path, tempFilePath: path, name: path.split('/').pop(), size: 100 })) })
  for (const [i,path] of paths.entries()) {
    await tick()
    assert.equal(changed, undefined)
    const upload = take('/attachments')
    assert.equal(upload.filePath, path)
    if (i === 1) upload.fail({errMsg:'uploadFile:fail timeout'})
    else upload.success({statusCode:200,data:JSON.stringify({...sample,id:10+i})})
  }
  await tick()
  assert.deepEqual(Array.from(changed,file=>file.id),[10,12])
}
// Finish #2 before #1, fail #3, then trigger the actual retry control in the
// compiled markup. Neither a premature change event nor a whole-batch retry is OK.
props.resumable = true
const paths = [1,2,3,4].map(n => 'wxfile://tmp/file-' + n + '.pdf')
click('pdf').success({ tempFiles: paths.map(path => ({path, name:path.split('/').pop(), size:120})) })
await tick()
assert.equal(calls.length,2)
const first = take('/attachments')
const second = take('/attachments')
function finish(upload, index) {
  assert.equal(upload.filePath,paths[index])
  upload.success({statusCode:200,data:JSON.stringify({...sample,id:20+index})})
}
finish(second,1)
await tick()
assert.equal(changed,undefined)
assert.equal(calls.length,1)
const third = take('/attachments')
assert.equal(third.filePath,paths[2])
third.fail({errMsg:'uploadFile:fail timeout'})
await tick()
finish(take('/attachments'),3)
await tick()
assert.equal(changed,undefined)
finish(first,0)
await tick()
assert.deepEqual(Array.from(changed,file=>file.id),[20,21,23])
assert.equal(failures,1)
props.files = changed
changed = undefined
const listKey = template.match(/wx:for="\{\{(\w+)}}" wx:for-item="row"/)?.[1]
const retryKey = template.match(/bindtap="\{\{row\.(\w+)}}">重试上传<\/button>/)?.[1]
assert.ok(listKey && retryKey, '找不到单份重试按钮')
const progress = render(props,[])[listKey]
assert.equal(progress.length,4)
assert.equal(progress.filter(row=>row[retryKey]).length,1)
progress[2][retryKey]()
await tick()
assert.equal(calls.length,1)
finish(take('/attachments'),2)
await tick()
assert.deepEqual(Array.from(changed,file=>file.id),[20,21,22,23])
assert.equal(failures,0)
assert.equal(calls.length,0)
Object.assign(props,{resumable:false,files:[]})
console.log('PASS compiled bounded parallel uploads, out-of-order completion, single retry and original order')
selection = changed = undefined
exposed.completeMaterial('receipt')
selection.success({ tempFiles: [{ path: 'wxfile://tmp/receipt.pdf', name: '签收单.pdf', size: 120 }] })
await tick()
assert.equal(uploaded(), 'wxfile://tmp/receipt.pdf')
await tick()
assert.equal(changed[0].code, 'receipt')
assert.equal(changed[0].label, '签收单')
click('pdf').success({ tempFiles: [{ path: 'wxfile://tmp/opaque', name: '合同.pdf', size: 120 }] })
await tick()
assert.equal(staged.size, 1)
take('/attachments').fail({ errMsg: 'uploadFile:fail timeout' })
await tick()
assert.equal(staged.size, 0)
assert.equal(changed, undefined)
click('camera').fail({ errMsg: 'chooseMedia:fail cancel' })
click('image').success({ tempFiles: [{ tempFilePath: 'large.jpg', size: 5242881 }] })
await tick()
click('pdf').success({ tempFiles: [{ path: 'wrong.zip', name: 'wrong.zip', size: 10 }] })
assert.equal(changed, undefined)
assert.equal(calls.length, 0)
// A returned leave keeps the original proof. Respect its remaining slots and preview via the signed-in API.
Object.assign(props,{capacity:5, heading:'证明材料', rules:[], files:[sample]})
const extra = click('pdf')
assert.equal(extra.count,4)
extra.success({tempFiles:[{name:'返岗证明.pdf',path:'wxfile://tmp/proof.pdf',size:120}]})
await tick()
take('/attachments').success({statusCode:200,data:JSON.stringify({...sample,id:8})})
await tick()
assert.deepEqual(Array.from(changed,f=>f.id),[7,8])
Object.assign(props,{editable:false, files:changed})
let opened
vendor.index.openDocument = options => { opened = options }
const preview = template.match(/<button[^>]*class="row info[^>]*bindtap="\{\{file\.(\w+)}}"/)?.[1]
assert.ok(preview)
const rows = Object.values(render(props,[])).find(Array.isArray)
const view = rows[0][preview]()
take('/attachments/7').success({statusCode:200,tempFilePath:'wxfile://tmp/leave'})
await view
assert.equal(opened.filePath,'wxfile://tmp/leave')
assert.equal(opened.fileType,'pdf')
assert.equal(opened.showMenu,false)
opened = undefined
const denied = rows[1][preview]()
take('/attachments/8').success({statusCode:403})
await denied
assert.equal(opened,undefined)
console.log('PASS retained leave proof, upload capacity, authorized PDF preview and denied download')
const expired = api.downloadAttachment(7)
take('/attachments/7').success({ statusCode: 401 })
await assert.rejects(expired, { status: 401 })
assert.equal(calls.shift().url, '/pages/login/index?expired=1')
assert.equal(api.currentUser(), undefined)
console.log('PASS compiled upload/download, camera, album, chat PDF, extensionless paths, cleanup, cancellation, limits, timeout and expiry (offline callbacks)')

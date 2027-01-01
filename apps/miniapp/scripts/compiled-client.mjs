// 复用微信编译产物。传输层仅允许本机回环地址，不跟随重定向。
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { runInNewContext } from 'node:vm'
import { strict as assert } from 'node:assert'

const port = Number(process.env.CAMPUS_PORT || 8080)
const build = new URL('../dist/build/mp-weixin/', import.meta.url)
const releaseQA = process.env.CAMPUS_RELEASE_QA === '1'
if (releaseQA) assert.ok([18180, 18181].includes(port), '隔离试点只能访问 18180 或 18181')
const accounts = new URL(releaseQA
  ? '../../../.local/verification/release/pilot/.local/campus-accounts.txt'
  : '../../../.local/campus-accounts.txt', import.meta.url)

export function teacherAccount(source = readFileSync(accounts, 'utf8')) {
  const teacher = source.replace(/^\uFEFF/, '').split(/\r?\n/)
    .map(line => line.split('\t')).find(fields => fields[0] === 'teacher')
  assert.ok(teacher?.[1])
  // Extra columns are staff metadata. Never forward them to password or OTP parameters.
  return [teacher[0], teacher[1]]
}

// Feed an image decoder's result through the compiled WeChat scan adapter. No camera or network here.
export async function compiledMeetingScan(id, raw) {
  const scanner = {}, rules = {}
  const scanCode = options => {
    assert.equal(options.onlyFromCamera, true)
    assert.equal(options.scanType.join(','), 'qrCode')
    if (raw === null) options.fail({errMsg: 'scanCode:fail cancel'})
    else options.success({result: raw})
  }
  runInNewContext(readFileSync(new URL('scan-meeting.js', build), 'utf8'), {
    exports: scanner, require: name => {
      assert.equal(name, './common/vendor.js')
      return {index: {scanCode}}
    },
  })
  runInNewContext(readFileSync(new URL('meetings.js', build), 'utf8'), {exports: rules})
  const code = await scanner.scanMeetingCode()
  return code && !rules.codeIssue(id, code) ? code : ''
}

// 本机联调样例只使用本部门有足额余额的项目，允许指定联调项目编码。
export async function sampleBudget(api, amountCents) {
  const { required, year, version, projects } = await api.getBudgetOptions()
  if (!required) return {}
  const code = process.env.CAMPUS_PROJECT_CODE
  const project = projects.find(p => (!code || p.code === code) && p.balance.availableCents >= amountCents)
  assert.ok(project, '联调项目不可用或余额不足')
  return { budgetYear: year, budgetVersion: version, projectCode: project.code }
}

// uni-app bundles the shared uploader into vendor.js. Load that exact build
// with stubbed wx globals rather than duplicating the upload scheduler here.
export function compiledMaterialUpload(source = readFileSync(new URL('common/vendor.js', build), 'utf8')) {
  const exports = {}
  runInNewContext(source, {
    exports, global: {}, wx: { getSystemInfoSync() { return {} } }, Page() {}, Component() {}, App() {},
  }, { timeout: 3000 })
  assert.equal(typeof exports.materialUpload, 'function', '编译包缺少材料上传调度器')
  return exports.materialUpload
}

// 在编译产物中触发「拍照上传」，模拟微信返回已压缩的本机合成图片。
// 上传和鉴权仍由调用方提供的 compiledClient().api 处理。
export async function compiledClaimPhoto(api, path, size) {
  assert.match(path, /\.(png|jpe?g)$/i)
  return (await compiledAttachments(api, [{path, size}], 'camera'))[0]
}

export async function compiledAttachments(api, picks, kind = 'pdf') {
  const component = new URL('components/Attachments.js', build)
  const template = readFileSync(new URL('Attachments.wxml', component), 'utf8')
  const button = template.match(new RegExp('<button[^>]*id="attachment-' + kind + '"[^>]*>'))?.[0]
  const action = button?.match(/bindtap="\{\{(\w+)}}"/)?.[1]
  assert.ok(action, '找不到拍照上传按钮')
  let compiled, changed, error
  const uploads = [], completed = []
  let changes = 0, active = 0, peak = 0
  const vendor = {
    materialUpload: compiledMaterialUpload(),
    wx$1: {}, // No chooseMedia in this legacy camera fixture.
    defineComponent: v => v, _export_sfc: v => v, watch() {}, onUnmounted() {},
    ref: value => ({value}), computed: fn => ({get value() { return fn() }}),
    e: (...items) => Object.assign({}, ...items), f: (rows, fn) => rows.map(fn), unref: v => v,
    o: handler => handler, t: String,
    index: {
      chooseMessageFile({count, success}) {
        assert.ok(picks.length <= count)
        success({tempFiles:picks.map(p=>({...p, name:basename(p.path)}))})
      },
      chooseImage({count, sourceType, sizeType, success}) {
        const [{path,size}]=picks
        assert.equal(count, 1)
        assert.deepEqual([...sourceType], ['camera'])
        assert.deepEqual([...sizeType], ['compressed'])
        success({tempFiles: [{path, size}], tempFilePaths: [path]})
      },
    },
  }
  const imports = {
    '../common/vendor.js': vendor, '../office.js': {},
    '../api.js': {
      currentUser: api.currentUser,
      uploadAttachment(selected) {
        assert.equal(selected, picks[uploads.length].path)
        const index = uploads.length
        peak = Math.max(peak, ++active)
        const upload = api.uploadAttachment(selected).then(file => {
          completed[index] = file.id
          return file
        }).finally(() => { active-- })
        uploads.push(upload)
        return upload
      },
      errorText(reason) { error = reason; return '模拟上传失败' },
    },
  }
  runInNewContext(readFileSync(component, 'utf8'), {
    wx: { createComponent(value) { compiled = value } },
    require: name => imports[name],
  })
  const props = { editable: true, files: [], rules: [] }
  const render = compiled.setup(props, { expose() {}, emit(name, items) {
    if (name === 'change') {
      changes++
      assert.equal(active, 0, '文件尚未全部上传就写入了草稿')
      assert.equal(uploads.length, picks.length)
      changed = items
    }
  } })
  render(props, [])[action]()
  for(let i=0;i<picks.length;i++){
    assert.ok(uploads[i], '未触发附件上传')
    await uploads[i]
    await new Promise(resolve => setImmediate(resolve))
    if (error) throw error
    if(active || uploads.length < picks.length) assert.equal(changed,undefined)
  }
  assert.equal(changes, 1, '一批只应写入一次草稿')
  assert.equal(peak, Math.min(2, picks.length))
  assert.deepEqual(Array.from(changed, f => f.id), completed, '上传结果须按选择顺序写入')
  return Array.from(changed)
}

export function compiledClient(readUpload, onDownload) {
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
  let status = 0
  async function transfer(opts, type) {
    try {
      status = 0
      const url = new URL(opts.url)
      assert.equal(url.hostname, '127.0.0.1')
      assert.equal(url.protocol, 'http:')
      assert.ok(url.pathname.startsWith('/api/v1/'))
      url.port = String(port)
      let body
      if (type === 'upload') {
        assert.equal(opts.name, 'file')
        body = new FormData()
        body.append(opts.name, new Blob([readUpload(opts.filePath)], { type: 'application/pdf' }), basename(opts.filePath))
      } else if (opts.data !== undefined) {
        body = JSON.stringify(opts.data)
      }
      const result = await fetch(url, {
        method: opts.method || (type === 'upload' ? 'POST' : 'GET'),
        headers: opts.header, body, signal: AbortSignal.timeout(opts.timeout), redirect: 'error',
      })
      status = result.status
      if (type === 'download') {
        const bytes = Buffer.from(await result.arrayBuffer())
        if (result.ok) {
          assert.ok(bytes.length > 0)
          onDownload(bytes)
        }
        opts.success({ statusCode: status, tempFilePath: 'memory://sample' })
      } else {
        const text = await result.text()
        opts.success({ statusCode: status, data: type === 'upload' ? text : JSON.parse(text) })
      }
    } catch {
      opts.fail()
    }
  }

  const uni = {
    request: options => transfer(options, 'json'),
    uploadFile: options => transfer(options, 'upload'),
    downloadFile: options => transfer(options, 'download'),
    reLaunch() {},
  }
  function load(name) {
    if (name === './common/vendor.js') return { index: uni }
    if (!['./api.js', './budget.js', './domain.js', './office.js'].includes(name)) throw new Error('Unexpected import')
    const exports = {}
    runInNewContext(readFileSync(new URL(name, build), 'utf8'), { exports, require: load })
    return exports
  }

  return { api: load('./api.js'), office: load('./office.js'), get status() { return status } }
}

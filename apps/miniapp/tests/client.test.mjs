import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as domain from '../src/domain.ts'
import * as budget from '../src/budget.ts'

// 小程序 API 在微信环境注入。替身仅模拟网络及本机存储，不接触账号文件。
function client() {
  const storage = new Map()
  const transport = {}
  const uni = {
    setStorageSync(key, value) { storage.set(key, value) },
    getStorageSync(key) { return storage.get(key) },
    removeStorageSync(key) { storage.delete(key) },
    showModal: ({ success }) => success({ confirm: true }),
    showToast() {},
    reLaunch({ url }) { transport.redirect = url },
    request(options) { return transport.handle(options) },
    uploadFile(options) { return transport.handle(options) },
    downloadFile(options) { transport.handle(options) },
  }
  const modules = { './domain': domain, './budget': budget }
  for (const name of ['api', 'draft']) {
    const source = readFileSync(new URL('../src/' + name + '.ts', import.meta.url), 'utf8')
    const { outputText } = ts.transpileModule(source.replace('import.meta.env', '({})'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    })
    const exports = {}
    runInNewContext(outputText, { require: path => modules[path], exports, uni })
    modules['./' + name] = exports
  }
  const api = modules['./api']
  async function login(id) {
    transport.handle = opts => {
      assert.ok(!opts.header.Authorization)
      opts.success({ statusCode: 200, data: { user: { id, unitId: 5, username: 'sample' + id, roles: ['teacher'], enabled: true }, token: 'test-' + id } })
    }
    await api.login('sample' + id, 'dummy')
  }
  return { api, drafts: modules['./draft'], storage, transport, login }
}

test('学校首次改密与动态码挑战不能进入工作台，验证后才保存内存会话', async () => {
  const { api, transport, storage } = client()
  transport.handle = req => {
    assert.equal(req.header.Authorization, undefined)
    req.success({ statusCode: 200, data: { passwordChangeRequired: true, otpRequired: true } })
  }
  const challenge = await api.login('staff01', 'old')
  assert.ok(challenge.passwordChangeRequired && challenge.otpRequired)
  assert.equal(api.currentUser(), undefined)
  await assert.rejects(api.request('/auth/me'), /登录/)
  transport.handle = req => {
    assert.equal(req.data.newPassword, 'personal-one')
    assert.equal(req.data.otp, '012345')
    assert.equal(req.header.Authorization, undefined)
    req.success({ statusCode: 200, data: { user: { id: 1, roles: ['super_admin'], enabled: true }, token: 'test' } })
  }
  assert.equal((await api.login('staff01', 'old', 'personal-one', '012345')).id, 1)
  assert.equal(api.currentUser()?.id, 1)
  assert.equal(storage.size, 0)
})

test('智能审核建议复用登录令牌，关闭时可取消微信请求，换号后拒绝旧响应', async () => {
  const { login, api, transport } = client()
  const body = { scene: 'supplement', claimId: 3, revision: 2 }
  await assert.rejects(api.request('/ai/advice', body), /登录/)
  await login(1)
  let cancel, late
  transport.handle = opts => {
    assert.equal(opts.header.Authorization, 'Bearer test-1')
    assert.ok(opts.url.endsWith('/api/v1/ai/advice'))
    assert.equal(opts.method, 'POST')
    assert.equal(opts.data, body)
    late = opts
    return { abort: () => opts.fail() }
  }
  const first = api.request('/ai/advice', body, true, undefined, abort => { cancel = abort })
  cancel()
  await assert.rejects(first)
  const next = api.request('/ai/advice', body)
  await login(2)
  late.success({ statusCode: 200, data: { scene: 'supplement' } })
  await assert.rejects(next, /切换/)
})

test('食安公示、工单、反馈和办理沿用会话，不在切换账号后回显旧详情', async () => {
  const { login, api, transport } = client()
  await assert.rejects(api.getFoodBoard(), /登录/)
  await assert.rejects(api.createFood({}), /登录/)
  await assert.rejects(api.foodAction(4, {}), /登录/)
  await login(1)
  const calls = []
  transport.handle = opts => {
    assert.equal(opts.header.Authorization, 'Bearer test-1')
    calls.push([opts.method, opts.url.split('/api/v1/')[1], opts.data])
    opts.success({ statusCode: 200, data: { id: 4 } })
  }
  const input = { kind: 'feedback', hallId: 2, description: '取餐区照明故障', category: '设备设施', attachmentIds: [] }
  const action = { version: 3, action: 'fix', note: '已更换灯管', attachmentIds: [123] }
  await api.getFoodBoard()
  await api.createFood(input)
  await api.getFood(4)
  await api.foodAction(4, action)
  assert.deepEqual(calls, [['GET', 'food', undefined], ['POST', 'food', input], ['GET', 'food/4', undefined], ['POST', 'food/4/actions', action]])
  let late
  transport.handle = opts => { late = opts }
  const waiting = api.getFood(4)
  await login(2)
  late.success({ statusCode: 200, data: { id: 4 } })
  await assert.rejects(waiting, /切换/)
})

test('预审、标注原文、修正均需本人登录，旧会话迟到的响应不可回显', async () => {
  const { login, api, transport } = client()
  const data = { attachmentIds: [11], materialCodes: ['invoice'], amountCents: 1200 }
  await assert.rejects(api.previewMaterials(data), /登录/)
  await assert.rejects(api.downloadMaterialPage(71, 2), /登录/)
  await assert.rejects(api.correctMaterial(71, {}), /登录/)
  await login(1)
  const calls = []
  transport.handle = options => {
    assert.equal(options.header.Authorization, 'Bearer test-1')
    calls.push([options.url.split('/api/v1/')[1], options.data])
    options.success({ statusCode: 200, data: { ok: true }, tempFilePath: 'page.jpg' })
  }
  await api.previewMaterials(data)
  assert.equal(await api.downloadMaterialPage(71, 2), 'page.jpg')
  const fix = { version: 0, reason: '请核对单据日期', changes: [] }
  await api.correctMaterial(71, fix)
  assert.deepEqual(calls, [['material-previews', data], ['material-previews/71/pages/2', undefined],
    ['material-previews/71/corrections', fix]])
  let late
  transport.handle = options => { late = options }
  const waiting = api.previewMaterials(data)
  await login(2)
  late.success({ statusCode: 200, data: { items: [] } })
  await assert.rejects(waiting, /切换/)
})

test('微信登录复用会话，绑定、订阅、消息与解绑必须登录，解绑成功后清除会话', async () => {
  const { api, storage, transport } = client()
  await assert.rejects(api.getWechatStatus(), /登录/)
  await assert.rejects(api.listMessages(), /登录/)
  const session = { token: 'demo', user: { id: 6, enabled: true, roles: ['teacher'] } }
  const requests = []
  transport.handle = options => {
    const path = options.url.split('/api/v1/')[1]
    assert.equal(options.header.Authorization, requests.length < 2 ? undefined : 'Bearer demo')
    const body = options.data ? JSON.parse(JSON.stringify(options.data)) : null
    requests.push([path, options.method, body])
    options.success({ statusCode: 200, data: path === 'auth/wechat/login' ? session : { ok: true } })
  }
  await api.getWechatConfig()
  assert.equal((await api.wechatLogin('login-code')).id, 6)
  await api.getWechatStatus()
  await api.bindWechat('bind-code', 'demo-password')
  const input = { requestId: 'test-request-1', code: 'fresh-code', decisions: { todo: 'accept', progress: 'reject' } }
  await api.subscribeWechat(input)
  await api.disableWechat('todo')
  await api.listMessages()
  await api.readMessage(11)
  await api.unbindWechat('demo-password')
  assert.equal(storage.size, 0)
  assert.equal(api.currentUser(), undefined)
  await assert.rejects(api.readMessage(11), /登录/)
  assert.deepEqual(requests, [
    ['auth/wechat/config', 'GET', null], ['auth/wechat/login', 'POST', { code: 'login-code' }],
    ['auth/wechat', 'GET', null], ['auth/wechat/bind', 'POST', { code: 'bind-code', password: 'demo-password' }],
    ['auth/wechat/subscribe', 'POST', input], ['auth/wechat/disable', 'POST', { kind: 'todo' }],
    ['messages', 'GET', null], ['messages/11/read', 'POST', {}], ['auth/wechat/unbind', 'POST', { password: 'demo-password' }],
  ])
})

test('未绑定不能微信登录，解绑失败保留校园登录，打开消息时会话过期保留消息编号', async () => {
  const { api, transport, login } = client()
  function reject(statusCode) {
    transport.handle = options => options.success({ statusCode, data: { message: 'test' } })
  }
  reject(409)
  await assert.rejects(api.wechatLogin('unbound'), { status: 409 })
  assert.equal(api.currentUser(), undefined)
  await login(1)
  reject(400)
  await assert.rejects(api.unbindWechat('wrong'), { status: 400 })
  assert.equal(api.currentUser().id, 1)
  reject(401)
  await assert.rejects(api.readMessage(25), { status: 401 })
  assert.equal(transport.redirect, '/pages/login/index?expired=1&message=25')
  assert.equal(api.currentUser(), undefined)
})

test('场馆目录与空闲、申请、查询、审批均使用登录会话', async () => {
  const {login,api,transport}=client()
  await assert.rejects(api.listVenues(), /登录/)
  await login(1)
  const calls=[]
  transport.handle=opts=>{
    assert.ok(opts.header.Authorization)
    calls.push([opts.url.split('/api/v1/')[1],opts.method,opts.data])
    opts.success({statusCode:200,data:{id:1}})
  }
  const slot={venueId:3,start:'2028-02-29T09:00',end:'2028-02-29T11:00',people:12}
  const form={...slot,purpose:'教研会议',requestId:'book-2028-001'}
  const approval={action:'approve',version:1,note:''}
  await api.listVenues()
  await api.getAvailability(3,'2028-02-29')
  await api.checkAvailability(slot)
  await api.createBooking(form)
  await api.listBookings()
  await api.getBooking(1)
  await api.bookingAction(1,approval)
  assert.deepEqual(calls,[['venues','GET',undefined],['venues/3/availability?date=2028-02-29','GET',undefined],
    ['bookings/check','POST',slot],['bookings','POST',form],['bookings','GET',undefined],
    ['bookings/1','GET',undefined],['bookings/1/actions','POST',approval]])
})

test('请假预检、申请和审批走登录接口，关联日程不能直接编辑或取消', async () => {
  const { login, api, transport } = client()
  await assert.rejects(api.listLeaves(), /登录/)
  await login(1)
  const calls = []
  transport.handle = opts => {
    assert.ok(opts.header.Authorization)
    calls.push([opts.url.split('/api/v1/')[1], opts.method, opts.data])
    opts.success({statusCode:200, data: {id:1}})
  }
  const period = {start:'2026-12-29T09:00',end:'2026-12-29T12:00'}
  const form = { ...period, requestId:'demo-test-12345',kind:'事假',reason:'交接完毕',acknowledge:true }
  const approval = {version:1,action:'approve',note:''}
  await api.checkLeave(period)
  await api.createLeave(form)
  await api.getLeave(1)
  await api.listLeaves()
  await api.leaveAction(1,approval)
  for (const item of [{id:-1,leaveId:1},{id:1,leaveId:1},{id:-1}]) {
    await assert.rejects(api.saveSchedule({}, 'request', item), /请假详情/)
    await assert.rejects(api.setScheduleState(item,'cancelled'), /请假详情/)
  }
  assert.deepEqual(calls,[['leaves/check','POST',period],['leaves','POST',form],['leaves/1','GET',undefined],
    ['leaves','GET',undefined],['leaves/1/actions','POST',approval]])
})

test('考勤固定查询本人，拒绝越权或错期响应，证明与制度版本跟随提交和重提', async () => {
  const { api, login, transport } = client()
  await assert.rejects(api.ownAttendance(2026,3), /登录/)
  await login(7)
  const calls = []
  let result = {scope:'self', year:2026, month:3, entries:[{userId:7}]}
  transport.handle = opts => {
    assert.ok(opts.header.Authorization)
    calls.push([opts.url.split('/api/v1/')[1],opts.method,opts.data])
    opts.success({statusCode:200,data:result})
  }
  const draft = {kind:'年假',start:'2026-03-02T08:00',end:'2026-03-02T18:00'}
  const form = {...draft, reason:'已完成工作交接', proofIds:[3,6], policyVersion:5}
  const resubmit = {...form, action:'resubmit', version:2, proofIds:[6]}
  await api.checkLeave(draft)
  await api.createLeave(form)
  await api.leaveAction(3,resubmit)
  assert.equal((await api.ownAttendance(2026,3)).entries[0].userId,7)
  assert.deepEqual(calls,[['leaves/check','POST',draft],['leaves','POST',form],['leaves/3/actions','POST',resubmit],
    ['leaves/attendance?year=2026&month=3&mine=true','GET',undefined]])
  const original = result
  for (const patch of [{scope:'unit'},{year:2025},{month:2},{entries:[{userId:7},{userId:8}]}]) {
    result = {...original,...patch}
    await assert.rejects(api.ownAttendance(2026,3), /考勤范围/)
  }
})

test('项目接口校验认证、部门、启用标记和可用余额，异常响应不得误判为免预算', async () => {
  const { login, api, transport } = client()
  await assert.rejects(api.getBudgetOptions(), /登录/)
  await login(1)
  const plan = { year: 2026, version: 0, unitId: 5, unitName: '教务处', warningPercent: 80, required: false, projects: [] }
  let data = plan
  transport.handle = opts => {
    assert.ok(opts.url.endsWith('/budgets/options'))
    assert.equal(opts.method, 'GET')
    assert.ok(opts.header.Authorization)
    opts.success({ statusCode: 200, data })
  }
  assert.equal((await api.getBudgetOptions()).required, false)
  for (const invalid of [{ unitId: 6 }, { required: undefined }, { warningPercent: 101 }, { version: 1 }]) {
    data = { ...plan, ...invalid }
    await assert.rejects(api.getBudgetOptions(), /预算信息/)
  }
  const balance = { limitCents: 100, heldCents: 1, spentCents: 2, availableCents: 97, status: 'normal' }
  const project = { code: 'JS-01', name: '设施', balance }
  data = { ...plan, version: 2, required: true, projects: [project] }
  assert.equal((await api.getBudgetOptions()).projects[0].code, project.code)
  data.projects.push(project)
  await assert.rejects(api.getBudgetOptions(), /预算信息/)
  data.projects.pop()
  balance.availableCents = 100
  await assert.rejects(api.getBudgetOptions(), /预算信息/)
})

test('账号间隔离草稿，退出后无权限读取，登录凭据不入本机存储', async () => {
  const { login, api, drafts, storage, transport } = client()
  await login(1)
  assert.equal(storage.size, 0)
  const draft = { title: '示例', category: 'travel', description: '', amountCents: 8, attachments: [], requestId: 'mp-2026-123456' }
  drafts.saveDraft(draft)
  assert.equal(drafts.readDraft().title, '示例')
  transport.handle = opts => opts.fail()
  await assert.rejects(api.logout())
  assert.equal(api.currentUser(), undefined)
  assert.equal(drafts.readDraft(), undefined)
  await login(2)
  assert.equal(drafts.readDraft(), undefined)
  drafts.saveDraft({ ...draft, title: '第二位教职工' })
  assert.equal(storage.size, 2)
  assert.ok(drafts.discardDraft())
  await login(1)
  assert.equal(drafts.readDraft().title, '示例')
})

test('微信上传转发单文件实际字节数，宿主无回调也可完成，换号后旧任务不再上报', async () => {
  const { login, api, transport } = client()
  await login(1)
  const bytes=[]
  let update,request
  transport.handle=opts=>{
    request=opts
    assert.equal(opts.timeout,45000)
    assert.equal(opts.header.Authorization,'Bearer test-1')
    return {onProgressUpdate(fn){update=fn}}
  }
  const send=()=>api.uploadAttachment('test.pdf',undefined,(...progress)=>bytes.push(progress))
  const pending=send()
  update({progress:51,totalBytesSent:39,totalBytesExpectedToSend:100})
  assert.deepEqual(bytes,[[39,100]])
  await login(2)
  update({progress:100,totalBytesSent:100,totalBytesExpectedToSend:100})
  const success={statusCode:200,data:JSON.stringify({id:7,name:'test.pdf',size:100})}
  request.success(success)
  await assert.rejects(pending,/账号已切换/)
  for(const task of [undefined,{onProgressUpdate(){throw new Error('unsupported')}}]){
    transport.handle=opts=>{queueMicrotask(()=>opts.success(success));return task}
    assert.equal((await send()).id,7)
  }
  assert.deepEqual(bytes,[[39,100]])
})

test('上传与下载携带会话凭证，401 清理并回到登录页', async () => {
  const { login, api, transport } = client()
  await login(1)
  transport.handle = opts => {
    assert.equal(opts.header.Authorization, 'Bearer test-1')
    assert.equal(opts.name, 'file')
    opts.success({ statusCode: 200, data: JSON.stringify({ id: 7, size: 12, name: 'test.pdf' }) })
  }
  assert.equal((await api.uploadAttachment('test.pdf')).id, 7)
  transport.handle = opts => {
    assert.equal(opts.header.Authorization, 'Bearer test-1')
    assert.match(opts.url, /attachments\/7$/)
    opts.success({ statusCode: 401 })
  }
  await assert.rejects(api.downloadAttachment(7))
  assert.equal(api.currentUser(), undefined)
  assert.equal(transport.redirect, '/pages/login/index?expired=1')
  await assert.rejects(api.listClaims('mine'))
})

test('前一会话迟到的响应不会泄露给新账号或撤销新会话', async () => {
  const { login, api, transport } = client()
  await login(1)
  let finish
  transport.handle = opts => { finish = opts.success }
  const pending = api.getClaim(3)
  await login(2)
  finish({ statusCode: 401 })
  await assert.rejects(pending, /账号已切换/)
  assert.equal(api.currentUser().id, 2)
  assert.equal(transport.redirect, undefined)
})

test('微信登录回调迟于另一校园账号成功登录时不会覆盖当前身份', async () => {
  const { api, login, transport } = client()
  let finish
  transport.handle = opts => { finish = opts.success }
  const slow = api.wechatLogin('delayed')
  await login(2)
  finish({ statusCode: 200, data: { token: 'old', user: { id: 1, enabled: true, roles: ['teacher'] } } })
  await assert.rejects(slow, /切换/)
  assert.equal(api.currentUser().id, 2)
})

test('弱网退出期间登录新账号，旧的退出回调不会清除新会话', async () => {
  const { api, login, transport } = client()
  await login(1)
  let finish
  transport.handle = opts => { finish = opts.fail }
  const leaving = api.logout()
  await login(2)
  finish()
  await assert.rejects(leaving)
  assert.equal(api.currentUser()?.id, 2)
})

test('换账号后旧凭证下载和上传的回调都应失效', async () => {
  const { api, login, transport } = client()
  await login(1)
  const transfers = []
  transport.handle = opts => transfers.push(opts)
  const pending = Promise.allSettled([api.downloadAttachment(7), api.uploadAttachment('document.pdf')])
  await login(2)
  transfers[0].success({ statusCode: 200, tempFilePath: 'wxfile://preview' })
  transfers[1].success({ statusCode: 401 })
  for (const result of await pending) {
    assert.equal(result.status, 'rejected')
    assert.match(result.reason.message, /切换/)
  }
  assert.equal(api.currentUser().id, 2)
  assert.equal(transport.redirect, undefined)
})

test('草稿保留原单号、材料分类和版本，兼容旧草稿', async () => {
  const { login, drafts } = client()
  await login(1)
  const draft = {
    title: '示例', category: 'travel', description: '', amountCents: 8, requestId: 'mp-2026-123456',
    attachments: [{ id: 7, size: 100, name: 'a.pdf', code: 'invoice', label: '发票' }],
    ruleVersion: 4, previousId: 6,
  }
  drafts.saveDraft(draft)
  assert.deepEqual(drafts.readDraft(), draft)
  drafts.saveDraft({ ...draft, ruleVersion: 0 })
  assert.equal(drafts.readDraft(), undefined)
})

test('通知列表、未读数、打开对应旧版本与全部已读均携带当前会话', async () => {
  const { login, api, transport } = client()
  await login(1)
  const cases = [
    ['GET', '/notifications/unread', () => api.unreadCount(), { unread: 1 }],
    ['GET', '/notifications', () => api.listNotices(), { unread: 1, items: [{ id: 9, claimId: 7 }] }],
    ['POST', '/notifications/9/open', () => api.openNotice(9), { id: 7, revision: 1, canResubmit: false }],
    ['POST', '/notifications/read-all', () => api.readAllNotices(), { ok: true }],
    ['GET', '/announcements/inbox', () => api.listAnnouncements(), [{ id: 9, unread: true, readAt: null, ackAt: null }]],
    ['POST', '/announcements/9/open', () => api.openAnnouncement(9), { id: 9, unread: false, readAt: '2026-12-29T02:00:00Z', ackAt: null }],
    ['POST', '/announcements/9/ack', () => api.ackAnnouncement(9), { id: 9, unread: false, ackAt: '2026-12-29T02:03:00Z' }],
  ]
  for (const [method, path, action, data] of cases) {
    transport.handle = opts => {
      assert.equal(opts.header.Authorization, 'Bearer test-1')
      assert.equal(opts.url, api.baseURL + '/api/v1' + path)
      assert.equal(opts.method, method)
      if (method === 'POST') assert.equal(JSON.stringify(opts.data), '{}')
      opts.success({ statusCode: 200, data })
    }
    assert.deepEqual(await action(), data)
  }
})

test('会议、签到及纪要任务仅使用当前身份，签到码与落实反馈只进入请求体', async () => {
  const { login, api, transport } = client()
  await login(1)
  const code = 'campus-meeting:v1:3:' + 'A'.repeat(43)
  const data = { id: 3, status: 'pending' }
  const feedback = { requestId: 'meeting-task-1', version: 4, action: 'feedback', note: '完成', attachmentIds: [8,9] }
  const task = { id: 21, version: 4, state: 'pending' }
  for (const [path, action, body, result] of [
    ['/mine', () => api.listMeetings(), undefined, [data]],
    ['/3', () => api.getMeeting(3), undefined, data],
    ['/3/check-in', () => api.checkInMeeting(3, code), { code }, { id: 3, status: 'present' }],
    ['/tasks', () => api.listMeetingTasks(), undefined, [task]],
    ['/tasks/21', () => api.getMeetingTask(21), undefined, task],
    ['/tasks/21/actions', () => api.decideMeetingTask(21, feedback), feedback, { ...task, version: 5, state: 'submitted' }],
  ]) {
    transport.handle = opts => {
      assert.equal(opts.header.Authorization, 'Bearer test-1')
      assert.equal(opts.url, api.baseURL + '/api/v1/meetings' + path)
      assert.equal(opts.method, body ? 'POST' : 'GET')
      assert.equal(JSON.stringify(opts.data), JSON.stringify(body))
      opts.success({ statusCode: 200, data: result })
    }
    assert.deepEqual(await action(), result)
  }
})

test('规则版本冲突保留状态码及服务端提示', async () => {
  const { login, api, transport } = client()
  await login(1)
  transport.handle = opts => opts.success({ statusCode: 409, data: { message: '材料规则已更新' } })
  await assert.rejects(api.submitClaim({}), { status: 409, message: '材料规则已更新' })
})

test('版本合同及原文页独立鉴权，拒绝后不复用上次取得的原文', async () => {
  const { login, api, transport } = client()
  await login(7)
  transport.handle = opts => {
    assert.equal(opts.header.Authorization, 'Bearer test-7')
    assert.match(opts.url, /claims\/3\/contracts$/)
    assert.equal(opts.method, 'GET')
    opts.success({ statusCode: 200, data: { status: 'ready', scope: 'preview' } })
  }
  assert.equal((await api.getContracts(3)).scope, 'preview')
  transport.handle = opts => {
    assert.equal(opts.header.Authorization, 'Bearer test-7')
    assert.match(opts.url, /claims\/3\/contracts\/8\/pages\/2$/)
    opts.success({ statusCode: 200, tempFilePath: 'test-page.jpg' })
  }
  assert.equal(await api.downloadContractPage(3, 8, 2), 'test-page.jpg')
  transport.handle = opts => opts.success({ statusCode: 403 })
  await assert.rejects(api.downloadContractPage(3, 8, 2), { status: 403 })
  assert.equal(api.currentUser().id, 7)
})

test('加签和决策使用当前会话及单据版本，冲突原样交给页面处理', async () => {
  const { api, transport, login, storage } = client()
  await assert.rejects(api.listSigners(8), /登录/)
  await login(5)
  const calls = []
  transport.handle = opts => {
    assert.equal(opts.header.Authorization,'Bearer test-5')
    calls.push([opts.method,opts.url.split('/api/v1/')[1],opts.data && {...opts.data}])
    opts.success({statusCode:200,data:{id:8,flow:{version:1}}})
  }
  const body = {stage:2,version:0,userId:8,reason:'核对附件'}
  await api.listSigners(8)
  const result = await api.addSigner(8, body)
  await api.decide(8, 2, 'approved', '同意', result.flow.version)
  await api.decide(9, 3, 'approved', '')
  assert.deepEqual(calls,[
    ['GET','claims/8/signers',undefined],
    ['POST','claims/8/signers',body],
    ['POST','claims/8/decisions',{stage:2,decision:'approved',opinion:'同意',version:1}],
    ['POST','claims/9/decisions',{stage:3,decision:'approved',opinion:''}],
  ])
  transport.handle = opts => opts.success({statusCode:409,data:{message:'已变更'}})
  await assert.rejects(api.addSigner(8,body), {status:409})
  assert.equal(storage.size,0)
})

test('云草稿请求复用登录会话，更新、提交和删除保留指定版本', async () => {
  const { api, transport, login, storage } = client()
  await assert.rejects(api.listClaimDrafts(), /登录/)
  await login(5)
  const calls = []
  transport.handle = opts => {
    assert.equal(opts.header.Authorization, 'Bearer test-5')
    calls.push([opts.url.split('/api/v1/')[1], opts.method, opts.data])
    opts.success({ statusCode: 200, data: { id: 6 } })
  }
  const body = { category: 'service', amountCents: 0, title: '', description: '', requestId: 'mp-claim-new-001',
    attachmentIds: [19], materialCodes: [''] }
  const updated = { ...body, version: 1, title: '电脑端续填', requestId: 'mp-claim-edit-002' }
  await api.listClaimDrafts()
  await api.createClaimDraft(body)
  await api.getClaimDraft(6)
  await api.updateClaimDraft(6, updated)
  await api.submitClaimDraft(6, { version: 2 })
  await api.deleteClaimDraft(7, { version: 1 })
  assert.deepEqual(calls, [
    ['claim-drafts','GET',undefined], ['claim-drafts','POST',body],
    ['claim-drafts/6','GET',undefined], ['claim-drafts/6','POST',updated],
    ['claim-drafts/6/submit','POST',{version:2}], ['claim-drafts/7/discard','POST',{version:1}],
  ])
  assert.equal(storage.size, 0)
})

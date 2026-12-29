import assert from 'node:assert/strict'
import test from 'node:test'
import { actionInput, actionLabel, newFields, invalidPhotos, repairLabel, providerIssue, providerPayload } from '../src/repairs.ts'
import { queues, deskSearch, preview } from '../src/desk.ts'
import { request, setToken } from '../src/api.ts'
import { alertCounts, bindingRequest, deliveryIssue, inAlert, newBinding } from '../../shared/repair-service.ts'

const row = { id: 7, version: 4, title: '投影仪散热故障', state: 'working', place: '教学楼 A302',
  applicant: '林老师', no: 'WX-0026', quoteVersion: 1, actions: ['quote','finish'], todo: true, mine: false }
const fields = { ...newFields(), amount: '420.05', basis: ' 检测 ', note: ' 更换风扇 ' }
const files = [{id: 13}]

test('进度只带记录和可选照片，忽略报价字段', () => {
  const repair = { ...row, actions:['progress'] }
  const input = { version:4,action:'progress',note:'更换风扇' }
  assert.deepEqual(actionInput(repair,'progress',fields,[]),{ ...input, attachmentIds:[] })
  assert.deepEqual(actionInput(repair,'progress',fields,files),{ ...input, attachmentIds:[13] })
  assert.equal(actionInput(repair,'progress',{...fields,note:' '},[]),null)
  assert.equal(actionInput(repair,'progress',fields,[...files,...files]),null)
  assert.equal(actionInput(row,'progress',fields,files),null)
})
test('行政区分逾期未接、工单拒接、服务号拒收及投递不确定', () => {
  const waiting = { state:'assigned',overdue:true,followup:{delivery:'denied'} }
  const declined = { state:'new',overdue:false,followup:{declined:true,delivery:'none'} }
  assert.equal(inAlert(waiting,'declined'),false)
  assert.deepEqual(alertCounts([waiting,declined,{...waiting,state:'working'}]).map(i=>i.count),[1,1,2])
  for (const delivery of ['failed','unknown','skipped','denied']) assert.ok(deliveryIssue({delivery}))
  for (const delivery of ['sent','queued','retry','none','inbox']) assert.equal(deliveryIssue({delivery}),false)
})
test('服务号授权仅使用微信地址，绑定须本人密码及八位码，确认后清空敏感字段', async () => {
  const model = newBinding()
  const active = {enabled:true,eligible:true,bound:false,boundAt:null}
  const calls = []
  const mock = value => async (path,body) => { calls.push([path,body]); return value }
  await bindingRequest(model,'refresh',mock(active))
  const expiresAt = new Date(Date.now()+60000).toISOString()
  const url = 'https://open.weixin.qq.com/connect/oauth2/authorize?state=xyz#wechat_redirect'
  await bindingRequest(model,'start',mock({url:url.replace('.com/','.com.example/'),expiresAt}))
  assert.equal(model.link,undefined)
  assert.ok(model.error)
  await bindingRequest(model,'start',mock({url,expiresAt}))
  assert.equal(model.link.url,url)
  model.code='123'
  await bindingRequest(model,'confirm',mock(active))
  assert.equal(calls.length,3)
  model.code='01234567'
  model.password='sample'
  await bindingRequest(model,'confirm',mock({...active,bound:true}))
  assert.deepEqual(calls[3],['repairs/official/confirm',{password:'sample',verifyCode:'01234567'}])
  assert.equal(model.password+model.code,'')
  assert.equal(model.link,undefined)
  model.password='sample'
  await bindingRequest(model,'unbind',mock(active))
  assert.deepEqual(calls[4],['repairs/official/unbind',{password:'sample'}])
  assert.equal(model.password,'')
})
test('绑定不可用、确认码过期时不提交，失败不保留密码', async () => {
  const model = newBinding()
  let count = 0
  const fail = async () => { count++; throw new Error('验证失败') }
  model.status={enabled:false,eligible:true,bound:false}
  await bindingRequest(model,'start',fail)
  model.status.enabled=true
  model.link = {expiresAt:new Date(Date.now()-1000).toISOString()}
  model.password='sample'
  await bindingRequest(model,'confirm',fail)
  assert.equal(count,0)
  assert.equal(model.link,undefined)
  assert.equal(model.password,'')
  model.status.bound=true
  model.password='sample'
  await bindingRequest(model,'unbind',fail)
  assert.equal(model.error,'验证失败')
  assert.equal(model.password,'')
  assert.equal(model.busy,false)
})

test('调价只发送该动作需要的字段，金额精确到分，操作绑定版本', () => {
  assert.equal(actionLabel(row,'quote'), '变更费用')
  assert.deepEqual(actionInput(row,'quote',fields,files), { version:4,action:'quote',amountCents:42005,
    basis:'检测',note:'更换风扇',attachmentIds:[13] })
  assert.deepEqual(actionInput(row,'finish',fields,files), { version:4,action:'finish',note:'更换风扇',attachmentIds:[13] })
  assert.equal(actionInput(row,'quote',fields,[]), null)
  assert.equal(actionInput(row,'finish',{...fields,note:' '},files), null)
  assert.equal(actionInput(row,'approve',fields,files), null)
  for (const amount of ['420.005','0','-10','1e3','0xff']) assert.equal(actionInput(row,'quote',{...fields,amount},files), null)
  for (const key of ['return','reject','decline','pause','terminate','rework']) {
    assert.equal(actionInput({...row, actions:[key]},key,newFields(),[]), null)
  }
  assert.equal(repairLabel({...row,state:'closed',actions:['convert']}),'待转报账')
})
test('跨类型编号碰撞不丢失，报修验收同在待办和申请，全局搜索去重', () => {
  const mine = { id:7, canResubmit:true, claimNo:'BX-0026', category:'repair', createdAt:'2026-01-01T09:30:00Z' }
  const desk = { today:'2026-01-02', mine:[mine], pending:[], tasks:[{id:7,date:'2026-01-02',state:'open',inTodo:true}],
    repairs:[{...row,mine:true,createdAt:'2026-01-01T09:40:00Z'}, {...row,id:10,mine:false,todo:false}] }
  const { todo, mine: applications } = queues(desk)
  assert.deepEqual(todo.map(r => r.key), ['task-7','repair-7','claim-7'])
  assert.deepEqual(applications.map(r => r.key), ['repair-7','claim-7'])
  assert.deepEqual(deskSearch(desk,'wx-0026').map(r => r.key),['repair-7'])
  assert.equal(deskSearch(desk,'a302').length,1)
  assert.equal(preview([...applications.slice(0,1),...Array(4).fill(applications[0]),applications[1]])[3].kind,'application')
})
test('照片大小、数量和格式校验', () => {
  const file = { name:'现场.JPEG', size: 5*1024*1024 }
  assert.equal(invalidPhotos([file]),'')
  for (const photos of [[],Array(5).fill(file),[{...file,name:'file.pdf'}],[{...file,size:file.size + 1}]]) {
    assert.ok(invalidPhotos(photos))
  }
})
test('外协合约到期日当天有效，校内账号可以不填到期日，停用后可清空名册字段', () => {
  const person = { id:1,kind:'external',company:' 签约公司 ',phone:'12345',contact:' 张工 ',expiresOn:'2026-12-28',enabled:true }
  assert.equal(providerIssue(person,'2026-12-28'),'')
  assert.ok(providerIssue(person,'2026-12-29'))
  assert.ok(providerIssue({...person,phone:'+---2'},'2026-12-28'))
  assert.equal(providerIssue({...person,kind:'internal',expiresOn:''},'2026-12-28'),'')
  assert.equal(providerIssue({...person,enabled:false,company:'',phone:'',contact:'',expiresOn:''},'2026-12-28'),'')
  assert.deepEqual(providerPayload(person),{company:'签约公司',contact:'张工',phone:'12345',expiresOn:'2026-12-28',enabled:true})
})
test('照片沿用登录令牌和原附件接口，浏览器生成 multipart 边界', async t => {
  const prev = globalThis.fetch
  t.after(() => { globalThis.fetch = prev; setToken() })
  const data = new FormData()
  data.append('file',new File(['photo'],'现场.jpg'))
  let call
  setToken('sample-test')
  globalThis.fetch = async (path, init) => { call = {path,...init}; return Response.json({id:1}) }
  await request('attachments',data)
  assert.equal(call.path,'/api/v1/attachments')
  assert.equal(call.headers.has('Content-Type'),false)
  assert.equal(call.headers.get('Authorization'),'Bearer sample-test')
  assert.equal(call.body,data)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { addMinutes, canRemind, codeWindow, meetingTimes, nextPhase, recipients, windowIssue } from '../src/admin-publishing.ts'
import { serviceCatalog, searchServices } from '../src/desk-services.ts'
import { canReview, repairRole, roleNames } from '../src/office.ts'

test('行政、系统管理员专属通知和会议入口同时支持首页和全部应用搜索', () => {
  for (const role of Object.keys(roleNames)) {
    const user = { roles: [role] }
    const allowed = role === 'super_admin' || role === 'administrator'
    const { favorites, sections } = serviceCatalog(user,canReview(user),repairRole(user))
    for (const [key,term] of [['publish','催办'],['host','动态签到码']]) {
      assert.equal(favorites.some(item => item.key === key),allowed)
      assert.equal(searchServices(sections,term).some(group => group.entries.some(item => item.key === key)),allowed)
    }
  }
})

test('通知和会议指定部门、指定人员按名册并集预览，催办只允许在岗且未回执的人员', () => {
  const users = [ { id: 1, unitId: 10 }, { id: 2, unitId:10 }, { id: 3,unitId:20 }, { id:4,unitId:21 } ]
  assert.deepEqual(recipients(users,{unitIds:[10],userIds:[2,3]}).map(p=>p.id),[1,2,3])
  assert.deepEqual(recipients(users,{unitIds:[11],userIds:[5]}),[])
  assert.equal(canRemind({ available:true,readAt:'2026-12-29',ackAt:null }),true)
  assert.equal(canRemind({ available:false,ackAt:null }),false)
  assert.equal(canRemind({ available:true,ackAt:'2026-12-29' }),false)
})

test('签到时间和开会时间在手机跨年、早于开放、已截止、无效日期场景均使用服务端北京时间', () => {
  const now = '2026-12-31T23:50:45'
  const input = meetingTimes(addMinutes(now,10))
  assert.deepEqual(input, { opens:'2026-12-31T23:45',start:'2027-01-01T00:00',closes:'2027-01-01T01:00',end:'2027-01-01T01:00' })
  assert.equal(windowIssue(input,now),'')
  assert.ok(windowIssue(input,input.closes+':00'))
  assert.ok(windowIssue({...input,opens:input.end},now))
  assert.ok(windowIssue({...input,closes:input.start},now))
  assert.ok(windowIssue({...input,closes:addMinutes(input.end,1)},now))
  assert.ok(windowIssue({...input,end:'2027-02-29T00:00'},now))
  assert.equal(nextPhase({...input,phase:'upcoming',now:'2026-12-31T23:44:58'}),2250)
  assert.equal(nextPhase({...input,phase:'open',now:'2027-01-01T00:59:58'}),2250)
  assert.equal(nextPhase({...input,phase:'closed',now}),Infinity)
})

test('90 秒动态码预留 30 秒换码，临近截止不再续码且到期隐藏', () => {
  const now = '2026-12-31T23:59:00'
  const stamp = { now, expiresAt:'2027-01-01T00:00:30' }
  assert.deepEqual(codeWindow(stamp,'2027-01-01T01:00'),{ lifetime:90000, renew:60000 })
  assert.deepEqual(codeWindow(stamp,'2027-01-01T00:00'),{ lifetime:60000, renew:null })
  assert.deepEqual(codeWindow({...stamp,expiresAt:'2027-01-01T00:00:00'},'2027-01-01T00:00'),{ lifetime:60000, renew:null })
  assert.deepEqual(codeWindow({...stamp,expiresAt:now},'2027-01-01T01:00'),{ lifetime:0, renew:null })
  assert.deepEqual(codeWindow({...stamp,expiresAt:'bad'},'2027-01-01T01:00'),{ lifetime:0, renew:null })
})

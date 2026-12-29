// Synthetic administrative workflow. Only the dedicated release sandbox may receive test records.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import pilot from './pilot-client.cjs'
import { compiledClient, compiledMeetingScan } from '../apps/miniapp/scripts/compiled-client.mjs'

const [mode] = process.argv.slice(2)
assert.equal(process.env.CAMPUS_RELEASE_QA, '1')
assert.equal(pilot.api,'http://127.0.0.1:'+process.env.CAMPUS_PORT+'/api/v1/')
assert.ok(mode === 'run' || mode === 'verify')
assert.equal((await pilot.request(null,'status')).mode,'local')
const marker = pilot.resultsDir + 'mobile-admin.json'
const bundle = new URL('../apps/miniapp/dist/build/mp-weixin/',import.meta.url)
for (const name of ['publish','published','publication'])
  assert.match(readFileSync(new URL('pages/'+name+'/index.wxml',bundle),'utf8'), /<view/)
const admin = compiledClient().api, staff = compiledClient().api
const api = {}
runInNewContext(readFileSync(new URL('admin-api.js',bundle),'utf8'), {
  exports: api, require(name) { assert.equal(name,'./api.js'); return admin },
})
const users = pilot.localUsers()
// Generate the code in the published mobile UI and scan its rendered pixels, without saving an image.
async function displayCode(id,noticeId,personId) {
  const require = createRequire(import.meta.url)
  const runtime = join(process.env.USERPROFILE || '','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
  const { chromium } = require(existsSync(runtime) ? runtime : 'playwright')
  const { PNG } = require('../apps/miniapp/node_modules/pngjs')
  const jsQR = require('../apps/miniapp/node_modules/jsqr')
  const browser = await chromium.launch({ channel:'msedge', headless:true })
  try {
    const base = pilot.clientOrigin(true)
    const p = await browser.newPage({ viewport:{width:408,height:920},deviceScaleFactor:1.5,isMobile:true,hasTouch:true })
    p.setDefaultTimeout(11000)
    await p.route('**/*',route => route.request().url().startsWith(base) ? route.continue() : route.abort())
    await p.goto(base)
    await p.locator('input').first().fill('admin')
    await p.locator('input').last().fill(users.get('admin'))
    await p.getByText('登录',{exact:true}).last().tap()
    await p.locator('#desk-host').tap()
    await p.locator('#admin-create').tap()
    await p.locator('#publish-title input').fill('教学工作例会')
    await p.locator('#publish-place input').fill('校内模拟地点')
    await p.locator('[data-person="'+personId+'"]').tap()
    await p.getByText('预览与核对',{exact:true}).last().tap()
    await p.getByText('核对发布内容',{exact:true}).waitFor()
    await p.getByText('最终名单 · 1 人',{exact:true}).waitFor()
    await p.waitForTimeout(350)
    await p.screenshot({path:pilot.resultsDir+'admin-confirm.png',animations:'disabled'})
    await p.goto(new URL('/#/pages/published/index?kind=meeting',base).href)
    await p.locator('[data-publication="' + id + '"]').tap()
    await p.getByText('出示动态签到码',{exact:true}).last().waitFor()
    await p.waitForTimeout(350)
    await p.screenshot({path:pilot.resultsDir+'admin-meeting.png',animations:'disabled'})
    await p.getByText('出示动态签到码',{exact:true}).last().tap()
    const image = p.locator('#host-code')
    await image.waitFor()
    await p.waitForTimeout(450)
    const png = PNG.sync.read(await image.screenshot({animations:'disabled'}))
    const result = jsQR(new Uint8ClampedArray(png.data.buffer,png.data.byteOffset,png.data.length),png.width,png.height)
    assert.ok(result?.data,'Mobile QR did not decode')
    const scan = await compiledMeetingScan(id,result.data)
    assert.ok(scan,'Mobile QR rejected by compiled WeChat adapter')
    await p.getByText('关闭签到码',{exact:true}).tap()
    await image.waitFor({ state:'hidden' })
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await p.goto(new URL('/#/pages/publication/index?kind=notice&id='+noticeId,base).href)
    await p.getByText('已回执 1 / 1',{exact:true}).last().waitFor()
    await p.waitForTimeout(350)
    await p.screenshot({path:pilot.resultsDir+'admin-notice.png',animations:'disabled'})
    console.log('PASS 408px H5 administrator workbench, native QR bitmap and compiled scan adapter')
    return scan
  } finally { await browser.close() }
}
const minute = (date,n) => new Date(Date.parse(date.slice(0,16)+':00Z') + n*60000).toISOString().slice(0,16)
try {
  await admin.login('admin',users.get('admin'))
  const person = await staff.login('teacher',users.get('teacher'))
  assert.ok(api.manager())
  if (mode === 'run') {
    const roster = await api.audience('notice')
    assert.ok(roster.users.some(u => u.id === person.id))
    const to = { unitIds: [], userIds: [person.id], recipientIds: [person.id] }
    const input = { ...to, requestId: randomUUID(), title: '移动发布 · 联调通知', body: '仅供本机合成测试。', due: roster.today }
    await assert.rejects(api.publishNotice({ ...input, recipientIds: [person.id+100000] }), e=>e.status===409)
    const memo = await api.publishNotice(input)
    assert.equal((await api.publishNotice(input)).id, memo.id)
    assert.ok((await api.sent()).some(r=>r.id===memo.id))
    await staff.openAnnouncement(memo.id)
    const reminder = randomUUID()
    assert.equal((await api.remind(memo.id,reminder,[person.id])).sent,1)
    assert.equal((await api.remind(memo.id,reminder,[person.id])).detail.remindCount,1)
    await staff.openAnnouncement(memo.id)
    await staff.ackAnnouncement(memo.id)
    assert.equal((await api.remind(memo.id,randomUUID(),[person.id])).sent,0)
    const {now} = await api.audience('meeting')
    const draft = { ...to, requestId: randomUUID(), title: '移动发布 · 联调会议', place: '校内模拟地点', note:'',
      opens:minute(now,-5), start:minute(now,10), closes:minute(now,30), end:minute(now,60) }
    const meeting = await api.publishMeeting(draft)
    assert.equal((await api.publishMeeting(draft)).id,meeting.id)
    assert.ok((await api.hosted()).some(m=>m.id===meeting.id))
    await assert.rejects(staff.request('/meetings/'+meeting.id+'/code',{}), e=>e.status===403)
    const first = await api.issueCode(meeting.id), next = await api.issueCode(meeting.id)
    assert.ok(first.code !== next.code)
    const code = await displayCode(meeting.id,memo.id,person.id)
    const signed = await staff.checkInMeeting(meeting.id,code)
    assert.ok(signed.signedAt)
    assert.equal((await staff.checkInMeeting(meeting.id,next.code)).signedAt,signed.signedAt)
    writeFileSync(marker,JSON.stringify({ notice:memo.id, meeting:meeting.id }))
    console.log('PASS compiled mobile publish, audience mismatch, reminder replay, receipt, code rotation, duplicate check-in')
  }
  const ids = JSON.parse(readFileSync(marker,'utf8'))
  const memo = await api.announcement(ids.notice), meeting = await api.attendance(ids.meeting)
  assert.equal(memo.ackCount,1)
  assert.equal(memo.readCount,1)
  assert.equal(meeting.present+meeting.late,1)
  await pilot.request('root','announcements/'+ids.notice,null,403)
  await pilot.request('root','meetings/'+ids.meeting+'/attendance',null,403)
  console.log('PASS publisher scope and persisted counts',memo.no,meeting.no)
} finally {
  await Promise.allSettled([admin.logout(),staff.logout(),pilot.signOut()])
}

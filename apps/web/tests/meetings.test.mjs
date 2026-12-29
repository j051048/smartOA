import test from 'node:test'
import assert from 'node:assert/strict'
import { targets } from '../src/announcements.ts'
import { codeWindow, matches, validate } from '../src/meetings.ts'
import { deskSearch, queues } from '../src/desk.ts'
import { downloadAttendance, setToken } from '../src/api.ts'

const now = '2026-12-29T09:10:15'
const draft = { title:'教研工作会', place:'综合楼 201', start:'2026-12-29T09:00', end:'2026-12-29T10:00',
  opens:'2026-12-29T08:45', closes:'2026-12-29T09:15', unitIds:[2], userIds:[1,3] }

test('复用选人去重，允许已开始但仍在签到中的会议', () => {
  const people = [{ id:1, unitId:2 }, { id:2, unitId:2 }, { id:3, unitId:5 }]
  assert.deepEqual(targets(people,draft),people)
  assert.equal(validate(draft,now,3),'')
  assert.equal(validate({ ...draft, opens:draft.start, closes:draft.end },now,1),'')
  assert.ok(validate(draft,now,0))
  for (const key of ['title','place','start','end','opens','closes']) assert.ok(validate({ ...draft, [key]:'' },now,3))
})

test('签到窗口含开放时刻、不含截止时刻，截止不晚于会议结束', () => {
  for (const extra of [{ opens:draft.closes }, { closes:draft.start }, { closes:'2026-12-29T10:01' }, { end:draft.start },
      { opens:'2026-02-29T09:00' }, { end:'2100-01-01T08:00' }, { start:'2026-12-29T09:00:01' }]) {
    assert.ok(validate({ ...draft, ...extra },now,1))
  }
  assert.ok(validate(draft,draft.closes + ':00',1))
  assert.equal(validate(draft,'2026-12-29T09:14:59',1),'')
})

test('签到二维码以服务时间计算剩余时长，临近截止不再轮换', () => {
  assert.deepEqual(codeWindow({ now, expiresAt:'2026-12-29T09:11:45' },draft.closes),{ lifetime:90000, renew:60000 })
  assert.deepEqual(codeWindow({ now:'2026-12-29T09:14:59', expiresAt:'2026-12-29T09:15:00' },draft.closes),{ lifetime:1000, renew:null })
  assert.deepEqual(codeWindow({ now:'2026-12-29T23:59:59', expiresAt:'2026-12-30T00:00:01' },'2026-12-30T00:00:01'),{ lifetime:2000, renew:null })
})

test('待签到排在待回执前，可按地点、编号、时间检索，签到或截止后自动移出', () => {
  const meeting = { ...draft, id:2, no:'HY-123', phase:'open', status:'pending', publisher:'校办' }
  const data = { mine:[], pending:[], today:'2026-12-29', meetings:[meeting],
    announcements:[{id:1}], tasks:[{ id:3, state:'open', inTodo:true, date:'2026-12-29' }] }
  assert.deepEqual(queues(data).todo.map(r => r.key), ['task-3','meeting-2','announcement-1'])
  assert.deepEqual(queues(data).mine,[])
  assert.equal(deskSearch(data,'综合楼')[0].item,meeting)
  for (const text of ['hy-123','工作会','综合楼','12-29','校办']) assert.ok(matches(meeting,text))
  for (const [phase,status] of [['open','present'],['open','late'],['closed','absent'],['closed','pending']]) {
    assert.deepEqual(deskSearch({ ...data, meetings:[{ ...meeting,phase,status }] },'会议签到'),[])
  }
})

test('导出出勤表使用认证 POST，拒绝无效编号和错误文件类型', async t => {
  setToken('mock')
  t.after(() => setToken())
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response('bad', { headers: { 'content-type': 'text/html' } }))
  await assert.rejects(downloadAttendance(-1,'HY'), /编号/)
  assert.equal(mock.mock.callCount(),0)
  await assert.rejects(downloadAttendance(7,'HY'), /文件响应/)
  const [path, init] = mock.mock.calls[0].arguments
  assert.equal(path,'/api/v1/meetings/7/export')
  assert.equal(init.method,'POST')
  assert.equal(init.headers.get('Authorization'),'Bearer mock')
  assert.deepEqual(JSON.parse(init.body),{})
})

// Runs against the same isolated pilot and synthetic accounts as the approval-center test.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const shift = (now, minutes) => new Date(Date.parse(now + ':00Z') + minutes * 60000).toISOString().slice(0, 16)

export async function extra({raw, unitId, headId, agentId}) {
  const center = (sub = '', body) => raw('root', 'admin/approval-center' + sub, body)
  const [head, agent, vendor, initial] = await Promise.all([
    raw('newhead', 'auth/me'), raw('agent', 'auth/me'), raw('vendor', 'auth/me'), center()
  ])
  assert.equal(head.id, headId)
  assert.equal(agent.id, agentId)
  const photo = async who => {
    const file = new FormData()
    file.append('file', new Blob([image], {type: 'image/png'}), 'site.png')
    return (await raw(who, 'attachments', file)).id
  }
  const period = {kind: '其他', reason: '联调请假', acknowledge: true}
  for (let days = 1; days <= 365; days++) {
    const date = shift(initial.now, -days * 1440).slice(0, 10)
    period.start = date + 'T09:00'
    period.end = date + 'T10:00'
    if (!(await raw('teacher', 'leaves/check', {start: period.start, end: period.end})).conflicts.length) break
  }
  let leave = await raw('teacher', 'leaves', {...period, requestId: randomUUID()})
  const leaveAction = async (who, action, fields = {}) => {
    leave = await raw(who, 'leaves/' + leave.id + '/actions', {version: leave.version, action, ...fields})
  }
  assert.equal(leave.approver, head.name)
  await leaveAction('newhead', 'return', {note: '补充说明'})
  await leaveAction('teacher', 'resubmit', {...period, reason: '已补充说明'})
  assert.equal(leave.approver, head.name)
  const site = await photo('teacher')
  let repair = await raw('teacher', 'repairs', {requestId: randomUUID(), title: '联调维修', place: '教室',
    description: '检查插座', attachmentIds: [site]})
  const repairAction = async (who, action, fields = {}) => {
    repair = await raw(who, 'repairs/' + repair.id + '/actions',
      {version: repair.version, action, note: '联调核验', ...fields})
  }
  const quote = async amountCents => repairAction('vendor', 'quote',
    {amountCents, basis: '联调报价', attachmentIds: [await photo('vendor')]})
  await repairAction('admin', 'assign', {providerId: vendor.id})
  await repairAction('vendor', 'accept')
  await quote(18000)

  const tasks = data => data.tasks.filter(t => (t.module === 'leave' && t.objectId === leave.id)
    || (t.module === 'repair' && t.objectId === repair.id))
  async function verify(data, original, active, inactive) {
    const target = active === 'agent' ? agent : head
    assert.equal(tasks(data).length, 2)
    for (const t of tasks(data)) {
      assert.equal(t.userId, original.id)
      assert.equal(t.effectiveId, target.id)
      assert.ok(t.current)
    }
    for (const who of [active, inactive]) {
      const desk = await raw(who, 'workbench')
      const messages = (await raw(who, 'messages')).items.filter(m => m.kind === 'todo' && m.openable)
      for (const [module, route, item] of [['leave', 'leaves', leave], ['repair', 'repairs', repair]]) {
        const path = route + '/' + item.id
        const rows = desk[route].filter(r => r.id === item.id && r.todo)
        assert.equal(rows.length, who === active ? 1 : 0, who + ' workbench ' + path)
        assert.equal(messages.filter(m => m.module === module && m.objectId === item.id).length,
          who === active ? 1 : 0, who + ' inbox ' + path)
        if (who === active) {
          assert.equal(rows[0].approver, target.name)
          assert.equal((await raw('teacher', path)).approver, target.name)
        } else {
          await raw(who, path, undefined, 403)
          await raw(who, path + '/actions', {version: item.version, action: 'approve'}, 403)
        }
      }
    }
    await raw(inactive, 'attachments/' + site, undefined, 403)
  }
  const before = await center()
  await verify(before, head, 'newhead', 'agent')
  await raw('head', 'repairs/' + repair.id, undefined, 403)
  const delegated = await center('/delegates', {unitId, stage: 1, userId: headId, agentId,
    start: shift(before.now, -1), end: shift(before.now, 60), reason: '联调临时代理'})
  const delegation = delegated.delegates.find(d => d.unitId === unitId && d.stage === 1 &&
    d.userId === headId && d.agentId === agentId && d.status === 'active')
  assert.ok(delegation)
  let revoked
  try {
    await verify(delegated, head, 'agent', 'newhead')
    await leaveAction('agent', 'approve')
    assert.equal(leave.events.at(-1).actor, agent.name)
    await raw('agent', 'leaves/' + leave.id, undefined, 403)
    await leaveAction('teacher', 'report', {actualEnd: period.end})
    await repairAction('agent', 'return')
    assert.equal(repair.events.at(-1).actor, agent.name)
    await quote(12000)
    assert.equal(repair.quoteVersion, 2)
    const reported = await center()
    await verify(reported, head, 'agent', 'newhead')
    for (const no of [leave.no, repair.no]) {
      assert.ok(reported.history.some(e => e.action === '代理审批' && e.actor === agent.name && e.detail.includes(no)))
    }
  } finally {
    revoked = await center('/delegates/' + delegation.id + '/revoke', {reason: '联调代理结束'})
  }
  await verify(revoked, head, 'newhead', 'agent')
  const handed = await center('/handover', {keys: tasks(revoked).map(t => t.key), toId: agentId, reason: '联调在途交接'})
  await verify(handed, agent, 'agent', 'newhead')
  await leaveAction('agent', 'confirm')
  assert.equal(leave.state, 'closed')
  assert.equal(leave.events.find(e => e.action === 'return').actor, head.name)
  assert.equal(leave.events.at(-1).actor, agent.name)
  await repairAction('agent', 'approve')
  assert.equal(repair.state, 'working')
  assert.equal(repair.events.at(-1).actor, agent.name)
  assert.equal(tasks(await center()).length, 0)
  await repairAction('vendor', 'finish', {attachmentIds: [await photo('vendor')]})
  await repairAction('teacher', 'confirm')
  assert.equal(repair.state, 'closed')
  console.log('PASS assigned leave, resubmission, return report, repair re-quote, delegation, revocation, handover, inbox and desk')
}

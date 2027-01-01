import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { canReview, repairRole, roleNames } from '../src/office.ts'
import { serviceCatalog, searchServices, quickServices } from '../src/desk-services.ts'
import { preset } from '../../shared/school-modules.ts'
import { isInProgress } from '../../shared/desk-progress.ts'
import { mine, tasks } from '../src/workbench.ts'
import { consumeFilter, openClaims, openCalendar, selectedDay } from '../src/routing.ts'

function catalog(...roles) {
  const user = { roles }
  return serviceCatalog(user, canReview(user), repairRole(user))
}
const keys = rows => rows.map(item => item.key)
const results = (sections, query = '') => keys(searchServices(sections, query).flatMap(g => g.entries))

test('跨业务搜索支持服务关键词组合、直达筛选，结果不超过四项并遵守角色与学校模块',()=>{
  assert.deepEqual(keys(quickServices(catalog('teacher'),'扫描  oCr ')),['scan'])
  assert.deepEqual(keys(quickServices(catalog('teacher'),'经费 补正')),['returns'])
  assert.equal(quickServices(catalog('teacher'),'申请进行中')[0].target.filter,'progress')
  assert.equal(quickServices(catalog('finance'),'待我审批')[0].target.filter,'pending')
  assert.deepEqual(quickServices(catalog('teacher'),'待我审批'),[])
  assert.deepEqual(quickServices(catalog('vendor'),'发票'),[])
  assert.deepEqual(quickServices(catalog('teacher'),'  '),[])
  assert.equal(quickServices(catalog('teacher'),'校园服务').length,4)
  const core=serviceCatalog({roles:['teacher']},false,'reporter',preset(1,false))
  for(const text of ['校园食安','库存','采购申请','陪餐']) assert.deepEqual(quickServices(core,text),[])
})

test('教师快捷服务两行八项，扫描直达发票，兼岗仍能从全部应用找到审批', () => {
  const { favorites, sections } = catalog('teacher')
  assert.deepEqual(keys(favorites), ['submit', 'leaves', 'repairs', 'venues', 'announcements', 'meetings', 'food', 'applications'])
  assert.deepEqual(results(sections, '草稿箱'), ['drafts'])
  for (const name of ['校园食安', '食堂安全', '食安']) assert.deepEqual(results(sections, name), ['food'])
  assert.equal(sections.flatMap(g=>g.entries).find(e=>e.key==='scan').target.url, '/pages/precheck/index?scan=invoice')
  assert.deepEqual(results(sections, ' oCr '), ['scan'])
  assert.deepEqual(results(sections, '补正'), ['returns'])
  assert.deepEqual(results(sections, '填单'), ['submit'])
  assert.deepEqual(results(sections, '待我审批'), [])
  assert.deepEqual(results(catalog('teacher', 'finance').sections, '待我审批'), ['pending'])
  assert.deepEqual(results(catalog('department_head').sections, '请假审批'), ['leaves'])
  assert.deepEqual(results(catalog('supervising_leader').sections, '请假审批'), ['leaves'])
  assert.deepEqual(results(catalog('school_leader').sections, '请假审批'), ['leaves'])
  assert.deepEqual(results(catalog('finance').sections, '请假审批'), [])
  assert.deepEqual(results(catalog('teacher').sections, '假期额度'), ['leaves'])
})

test('全部应用按真实岗位授权，维修名册及行政账号不能借搜索访问经费', () => {
  for (const role of ['vendor', 'repairer', 'super_admin', 'administrator']) {
    const { sections } = catalog(role)
    assert.deepEqual(results(sections, '扫描'), [])
    assert.deepEqual(results(sections, '经费'), [])
    assert.deepEqual(results(sections, '我的申请'), role === 'administrator' ? ['applications'] : [])
    assert.deepEqual(results(sections, '食堂'), role === 'administrator' ? ['food','purchases'] : [])
    assert.deepEqual(results(sections, '归档查询'), [])
    assert.deepEqual(results(sections, '报修'), ['repairs'])
  }
  assert.deepEqual(results(catalog('vendor').sections, '服务号'), ['repairs'])
  assert.deepEqual(results(catalog('finance').sections, '发票'), ['purchases'])
  assert.deepEqual(results(catalog('administrator').sections, '场馆审批'), ['venues'])
})

test('各岗位快捷方式均来自完整目录，页面路由和图标存在', () => {
  const pages = JSON.parse(readFileSync(new URL('../src/pages.json', import.meta.url)))
  const paths = pages.pages.map(item => '/' + item.path).concat(pages.subPackages.flatMap(p=>p.pages.map(item=>'/'+p.root+'/'+item.path)))
  assert.ok(paths.includes('/pages/apps/index'))
  for (const role of Object.keys(roleNames)) {
    const { favorites, sections } = catalog(role)
    const entries = sections.flatMap(g => g.entries)
    assert.equal(new Set(keys(entries)).size, entries.length)
    assert.ok(favorites.length > 0 && favorites.length <= 8 && favorites.every(item => entries.includes(item)))
    for (const item of entries) {
      assert.ok(existsSync(new URL('../src' + item.icon, import.meta.url)))
      if (item.target.url) assert.ok(paths.includes(item.target.url.split('?')[0]))
    }
  }
})

test('申请进行中只看本人的当前节点，退回补正和归档不重复计入', () => {
  const row = (state, mine = true) => ({ state, mine, createdAt: '2026-12-28' })
  const desk = {
    mine: [row('in_review'), row('archived'), { ...row('rejected'), canResubmit: true }],
    leaves: [row('pending'), row('approved'), row('closed'), row('returned')],
    bookings: [row('approved'), row('cancelled'), row('pending', false)],
    repairs: [row('returned'), row('accepting'), row('closed'), row('working', false)],
    tasks: [], pending: [],
  }
  const active = mine(desk).filter(r => isInProgress(r.kind, r.item))
  assert.deepEqual(active.map(r => r.kind), ['mine', 'booking', 'leave', 'leave', 'repair', 'repair'])
  assert.deepEqual(tasks(desk).map(r => r.kind), ['rejected'])
})

test('首页统计通过底栏打开对应清单，仅本次跳转消费筛选条件', () => {
  const opened = []
  globalThis.uni = { switchTab: ({ url }) => opened.push(url) }
  try {
    for (const filter of ['progress', 'todo', 'rejected', 'mine']) {
      openClaims(filter)
      assert.equal(opened.pop(), '/pages/tasks/index')
      assert.equal(consumeFilter(), filter)
      assert.equal(consumeFilter(), undefined)
    }
    openCalendar('2026-12-29')
    assert.equal(opened.pop(), '/pages/calendar/index')
    assert.equal(selectedDay(), '2026-12-29')
    assert.equal(selectedDay(), '')
  } finally {
    delete globalThis.uni
  }
})

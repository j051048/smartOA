import test from 'node:test'
import assert from 'node:assert/strict'
import { computed, ref } from 'vue'
import { appGroups, favoriteLimit, selectShortcuts, shortcutsFor } from '../src/desk-apps.ts'
import { useDeskServices } from '../src/use-desk-services.ts'

const keys = entries => entries.map(app => app.key)
const apps = ['home','claim','pending','leaves','food','meetings','repairs','travels','calendar','scan','todo']
  .map(key => ({ key, label: key.toUpperCase() }))
const user = { id: 16, roles: ['teacher','department_head'], name: '测试教师' }

test('常用服务顺序只从当前授权目录还原，忽略工作台自身、重复、未知和无效项', () => {
  const ordered = selectShortcuts(apps, ['home','scan','scan','agents',{},'food','pending'])
  assert.deepEqual(keys(ordered), ['scan','food','pending'])
  assert.equal(ordered[0], apps.find(app => app.key === 'scan'))
  assert.equal(selectShortcuts(apps, keys(apps)).length, favoriteLimit)
  for (const invalid of [{}, 'scan', [false], ['unknown'], []]) {
    assert.deepEqual(shortcutsFor(user, apps, invalid), shortcutsFor(user, apps))
  }
})

function storage(t) {
  const map = new Map()
  const saved = { getItem: key => map.get(key), setItem: (key,value) => map.set(key,value), removeItem: key => map.delete(key) }
  Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:saved })
  t.after(() => { delete globalThis.localStorage })
  return { saved, map }
}
test('同源不同账号隔离，权限撤销与模块关闭后不再展示失效快捷方式，恢复默认清除偏好', t => {
  const { map } = storage(t)
  const person = ref(user)
  const allowed = ref(apps)
  const state = useDeskServices(() => person.value, computed(() => allowed.value))
  assert.equal(state.save(['pending','travels','food']), '')
  assert.deepEqual([...map.values()], ['["pending","travels","food"]'])
  state.editing.value = true
  person.value = { ...user, id: 29 }
  assert.equal(state.editing.value, false)
  assert.deepEqual(keys(state.shortcuts.value), keys(shortcutsFor(user, apps)))
  assert.equal(state.save(['scan']), '')
  person.value = user
  assert.deepEqual(keys(state.shortcuts.value), ['pending','travels','food'])
  allowed.value = apps.filter(app => !['travels','pending'].includes(app.key))
  assert.deepEqual(keys(state.shortcuts.value), ['food'])
  assert.ok(state.save(['travels','food']))
  assert.ok(state.save([]))
  assert.ok(state.save(['food','food']))
  assert.equal(state.save(null), '')
  assert.deepEqual(keys(state.shortcuts.value), keys(shortcutsFor(user, allowed.value)))
  assert.deepEqual([...map.values()], ['["scan"]'])
})

test('损坏偏好或浏览器禁用本地存储时回退到推荐项，保存失败不改变原顺序', t => {
  const { saved } = storage(t)
  saved.getItem = () => '{'
  const state = useDeskServices(() => user, computed(() => apps))
  assert.deepEqual(keys(state.shortcuts.value), keys(shortcutsFor(user, apps)))
  assert.equal(state.save(['scan','claim']), '')
  saved.removeItem = saved.setItem = () => { throw new Error('denied') }
  assert.ok(state.save(['claim']))
  assert.ok(state.save(null))
  assert.deepEqual(keys(state.shortcuts.value), ['scan','claim'])
})

test('跨名称、分类和别名用多个词取交集，完整服务名在模糊匹配之前且不改动目录顺序', () => {
  const catalog = Object.freeze([
    { key:'other',label:'发票扫描工具',group:'其他工具' },
    { key:'scan',label:'发票扫描',group:'经费管理' },
    { key:'claim',label:'我要报账',group:'经费管理' },
  ])
  const result = text => keys(appGroups(catalog,text).flatMap(group => group.entries))
  assert.deepEqual(result('发票扫描'), ['scan','other'])
  assert.deepEqual(result(' 扫描  oCr　经费 '), ['scan'])
  assert.deepEqual(result('报销  经费 一句话'), ['claim'])
  assert.deepEqual(result('报销 ocr'), [])
  assert.deepEqual(result(' '), keys(catalog))
})

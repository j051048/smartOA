import test from 'node:test'
import assert from 'node:assert/strict'
import { preset } from '../../shared/school-modules.ts'
import { deskCatalog, deskRoles, selectServices, validView, withFavorites } from '../src/desk-services.ts'
import { deskPreferences } from '../src/desk-preferences.ts'

const campus = preset(9, true)
const member = { id: 11, roles: ['teacher','finance'] }
const keys = entries => entries.map(item => item.key)
const all = catalog => keys(catalog.sections.flatMap(group => group.entries))
function local() {
  const storage = new Map()
  globalThis.uni = {
    getStorageSync: id => storage.get(id),
    setStorageSync: (id,data) => storage.set(id,data),
    removeStorageSync: id => storage.delete(id),
  }
  return storage
}

test('兼岗只调整本人首页入口，财务和教师独立推荐，完整目录及原权限不受影响', () => {
  const teacher = deskCatalog(member, campus, 'teacher')
  const finance = deskCatalog(member, campus, 'finance')
  assert.ok(all(teacher).includes('scan') && !all(teacher).includes('pending'))
  assert.ok(all(finance).includes('pending') && !all(finance).includes('submit'))
  assert.equal(finance.favorites[0].key, 'pending')
  const full = all(deskCatalog(member, campus))
  assert.ok(full.includes('pending') && full.includes('submit'))
  assert.deepEqual(member.roles, ['teacher', 'finance'])
  assert.equal(validView(member, 'administrator'), 'all')
  assert.equal(validView({ roles: ['teacher'] }, 'finance'), 'all')
  assert.deepEqual(deskRoles({roles:['teacher','teacher','toString','not_a_role']}), ['teacher'])
})

test('只保存账号、站点和岗位下的键名，排序去重、上限八项、切换后恢复且可重置', () => {
  const storage = local()
  const prefs = deskPreferences('A',member)
  const other = deskPreferences('A',{...member,id:12})
  const elsewhere = deskPreferences('B',member)
  const catalog = deskCatalog(member,campus,'finance')
  assert.equal(prefs.choose('finance'),'finance')
  assert.equal(deskPreferences('A',member).view(),'finance')
  assert.equal(other.view(),'all')
  assert.equal(elsewhere.view(),'all')
  prefs.save('finance',catalog,['agents','pending','agents','submit','no-such-service','archive'],false)
  assert.deepEqual(prefs.favorites('finance'),['agents','pending','archive'])
  assert.equal(other.favorites('finance'),undefined)
  assert.equal(elsewhere.favorites('finance'),undefined)
  assert.equal(prefs.favorites('teacher'),undefined)
  assert.deepEqual(keys(withFavorites(catalog,prefs.favorites('finance')).favorites),['agents','pending','archive'])
  assert.equal(selectServices(catalog.sections,all(catalog)).length,8)
  assert.throws(()=>prefs.save('finance',catalog,[],false))
  prefs.save('finance',catalog,[],true)
  assert.deepEqual([...storage.values()],['finance'])
  assert.deepEqual(withFavorites(catalog,prefs.favorites('finance')).favorites,catalog.favorites)
})

test('岗位撤销、学校关闭模块、非法本机偏好均不能恢复失权入口', () => {
  local()
  const teacher = { id:11, roles:['teacher'] }
  const prefs = deskPreferences('A',member)
  prefs.choose('finance')
  prefs.save('all',deskCatalog(member,campus),['pending','food','purchases','scan'],false)
  const restored = deskPreferences('A',teacher)
  assert.equal(restored.view(),'all')
  const core = deskCatalog(teacher,preset(10,false))
  assert.deepEqual(keys(withFavorites(core,restored.favorites('all')).favorites),['scan'])
  for (const saved of [null, 'scan', ['pending','food'], [{key:'scan',target:{url:'invalid'}}], ['__proto__']])
    assert.deepEqual(withFavorites(core,saved),core)
  const vendor = deskCatalog({roles:['vendor']},campus,'teacher')
  assert.deepEqual(keys(withFavorites(vendor,['scan','pending','repairs']).favorites),['repairs'])
  // Narrowing a mixed identity must not resurrect entries blocked by the original account.
  const restricted = deskCatalog({roles:['super_admin','teacher']},campus,'teacher')
  assert.ok(!all(restricted).includes('food'))
})

test('设备存储不可用时回退至账号推荐，保存失败可被页面捕获', () => {
  const fail=()=>{ throw new Error('storage unavailable') }
  globalThis.uni={getStorageSync:fail,setStorageSync:fail}
  const prefs=deskPreferences('A',member)
  assert.equal(prefs.view(),'all')
  assert.equal(prefs.favorites('all'),undefined)
  assert.throws(()=>prefs.choose('teacher'))
  assert.throws(()=>prefs.save('all',deskCatalog(member,campus),['scan'],false))
})

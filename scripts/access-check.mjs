// Black-box regression for the dedicated local pilot. No database or claim access.
import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'

import pilot from './pilot-client.cjs'
const api = pilot.api.slice(0,-1)
const code = 'ACL_TEST_9CB337D24D89'
const username = 'acl_test_9cb337d24d89'
const unitName = '联调教研组'
const staffName = '权限联调测试职工'
const sessions = new Set()
const secret = () => randomBytes(24).toString('base64url')
let count = 0

class CheckError extends Error {}
function check(ok, message) {
  if (!ok) throw new CheckError(message)
  count++
}

async function call(method, path, token, body, expected = [200]) {
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = 'Bearer ' + token
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const result = await fetch(api + path, {
    method, headers, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(10000),
  })
  check(expected.includes(result.status), method + ' ' + path + ' 返回状态 ' + result.status)
  if (result.status === 401 && token) sessions.delete(token)
  if (!result.ok) return null
  return result.json()
}

const get = (path, token, status = 200) => call('GET', path, token, undefined, [status])
const put = (path, token, data, status = 200) => call('PUT', path, token, data, [status])
const post = (path, token, data) => call('POST', path, token, data)

async function login(loginName, password, role, expectedId) {
  check(typeof password === 'string' && password.length > 0, '本地试点账号配置不完整')
  const { token, user } = await post('/auth/login', null, { username: loginName, password })
  check(typeof token === 'string' && token.length > 0, '缺少登录凭证')
  sessions.add(token)
  check(user.username === loginName && user.enabled && user.roles.length === 1 &&
    user.roles[0] === role && (!expectedId || user.id === expectedId), '登录身份与预期不符')
  return token
}

async function logout(token) {
  await call('POST', '/auth/logout', token, undefined, [200, 401])
  await get('/auth/me', token, 401)
}

function fixtureUser(unitId, enabled, role = 'teacher', password) {
  return { name: staffName, unitId, enabled, roles: [role], password }
}

async function exercise() {
  const status = await get('/status')
  check(status.status === 'ok' && status.service === 'campus-office' && status.mode === 'local',
    '仅允许本机校园试点服务')
  await get('/auth/me', null, 401)
  await get('/admin/directory', null, 401)

  const text = await readFile(new URL('../'+pilot.accountFile, import.meta.url), 'utf8')
  const pilots = new Map(text.trim().split(/\r?\n/).map(line => line.split('\t').slice(0, 2)))
  check(!pilots.has(username), '保留的联调账号与预置人员冲突')
  const teacher = await login('teacher', pilots.get('teacher'), 'teacher')
  const me = await get('/auth/me', teacher)
  check(me.username === 'teacher', '个人身份信息不正确')
  await get('/admin/directory', teacher, 403)
  const admin = await login('admin', pilots.get('admin'), 'administrator')
  const limited = await get('/admin/directory', admin)
  check(limited.units.length > 0 && limited.users.length === 0, '行政账号应仅能读取部门')
  const root = await login('root', pilots.get('root'), 'super_admin')
  const directory = await get('/admin/directory', root)
  const parent = directory.units.find(u => u.code === 'TEACHING')
  check(parent?.name === '教学部' && parent.id === 2, '未匹配示范学校的试点部门')

  // The paired, reserved identifiers are our ownership markers. Refuse partial
  // matches or changed/active accounts rather than adopting unrelated records.
  let unit = directory.units.find(u => u.code.toUpperCase() === code)
  let staff = directory.users.find(u => u.username.toLowerCase() === username)
  if (unit || staff) {
    check(unit?.code === code && unit.name === unitName && unit.parentId === parent.id &&
      staff?.username === username && staff.name === staffName && staff.unitId === unit.id &&
      staff.enabled === false && staff.roles.length === 1 && staff.roles[0] === 'teacher' &&
      !directory.users.some(u => u.unitId === unit.id && u.id !== staff.id) &&
      !directory.units.some(u => u.parentId === unit.id), '联调标记冲突，未修改现有记录')
  } else {
    check(!directory.units.some(u => u.name === unitName), '存在同名部门，未修改现有记录')
    unit = await post('/admin/units', root, { code, name: unitName, parentId: parent.id })
    check(unit.code === code && unit.name === unitName && unit.parentId === parent.id,
      '联调部门创建结果不正确')
    staff = await post('/admin/users', root, {
      username, ...fixtureUser(unit.id, false, 'teacher', secret()),
    })
  }
  check(Number.isSafeInteger(unit.id) && unit.id > 5 && Number.isSafeInteger(staff.id) &&
    staff.id > 10 && staff.username === username && staff.unitId === unit.id && !staff.enabled,
    '联调对象校验失败')

  const unitPath = '/admin/units/' + unit.id
  const userPath = '/admin/users/' + staff.id
  const keepUnit = { name: unitName, parentId: parent.id }
  const disabled = fixtureUser(unit.id, false)
  for (const actor of [teacher, admin]) {
    await put(unitPath, actor, keepUnit, 403)
    await put(userPath, actor, disabled, 403)
  }
  await logout(teacher)
  await logout(admin)
  await put(unitPath, root, { name: unitName, parentId: unit.id }, 400)
  const after = await get('/admin/directory', root)
  check(after.units.find(u => u.id === unit.id)?.parentId === parent.id, '循环上级应被拒绝')

  const firstPassword = secret()
  const nextPassword = secret()
  const resetPassword = secret()
  const signIn = (password, role = 'teacher') => login(username, password, role, staff.id)
  let disabledAndChecked = false
  try {
    await put(userPath, root, fixtureUser(unit.id, true, 'teacher', firstPassword))
    const first = await signIn(firstPassword)
    const second = await signIn(firstPassword)
    check(first !== second, '独立登录未获得不同会话')
    await post('/auth/password', first, { currentPassword: firstPassword, newPassword: nextPassword })
    await get('/auth/me', first, 401)
    await get('/auth/me', second, 401)

    const changed = await signIn(nextPassword)
    await put(userPath, root, fixtureUser(unit.id, true, 'administrator'))
    await get('/auth/me', changed, 401)
    const promoted = await signIn(nextPassword, 'administrator')
    const asAdmin = await get('/admin/directory', promoted)
    check(asAdmin.users.length === 0 && asAdmin.units.some(u => u.id === unit.id),
      '角色切换后的读取范围不正确')
    await put(userPath, root, fixtureUser(unit.id, true, 'administrator', resetPassword))
    await get('/auth/me', promoted, 401)
    const ready = await signIn(resetPassword, 'administrator')
    const parallel = await signIn(resetPassword, 'administrator')
    // Disable first without a role or password change to verify that step in isolation.
    await put(userPath, root, fixtureUser(unit.id, false, 'administrator'))
    await get('/auth/me', ready, 401)
    await get('/auth/me', parallel, 401)
    await call('POST', '/auth/login', null, { username, password: resetPassword }, [401])
    if (process.argv[2] === 'repairs') {
      const profile = fixtureUser(unit.id, true, 'vendor', secret())
      await put(userPath, root, { ...profile, roles: ['vendor','teacher'] }, 400)
      await put(userPath, root, profile)
      const vendor = await signIn(profile.password, 'vendor')
      const binding = '/repairs/providers/' + staff.id
      const contract = { company: '联调维保', contact: staffName, phone: '000-00003', expiresOn: '2099-01-01', enabled: true }
      await call('POST', binding, vendor, contract, [403])
      await call('POST', binding, root, { ...contract, expiresOn:'2020-01-01' }, [400])
      check((await post(binding, root, contract)).available, '签约启用失败')
      const reporter = await login('other', pilots.get('other'), 'teacher')
      const form = new FormData()
      const png = await readFile(new URL('../.local/verification/repairs/site.png', import.meta.url))
      form.append('file', new Blob([png], {type:'image/png'}), 'test.png')
      const receipt = await fetch(api+'/attachments',{method:'POST',body:form,redirect:'error',
        headers:{Authorization:'Bearer '+reporter}, signal:AbortSignal.timeout(10000)})
      check(receipt.ok,'测试照片上传失败')
      const file = (await receipt.json()).id
      const job = await post('/repairs',reporter,{requestId:secret(),title:'外协访问撤销 · 本机测试',place:'总务处',
        description:'用于核对停用和重新绑定后的权限。',attachmentIds:[file]})
      const jobPath = '/repairs/'+job.id
      try {
        const assigned = await post(jobPath+'/actions',root,{version:job.version,action:'assign',providerId:staff.id,note:''})
        check((await get(jobPath,vendor)).todo,'外协接单未进入待办')
        await post(binding,root,{...contract,enabled:false})
        await get(jobPath,vendor,403)
        await get('/attachments/'+file,vendor,403)
        check(!(await get('/workbench',vendor)).repairs.length,'绑定撤销后待办未撤销')
        await post(binding,root,contract)
        await get(jobPath,vendor,403)
        await call('POST',jobPath+'/actions',vendor,{action:'accept',version:assigned.version,note:''},[403])
        check((await get(jobPath,root)).todo,'失效派单未回到行政待办')
        await post(jobPath+'/actions',root,{version:assigned.version,action:'assign',providerId:staff.id,note:''})
        check((await get(jobPath,vendor)).todo,'重新派单未成功')
      } finally {
        const row = await get(jobPath,root)
        if(row.actions.includes('reject')) await post(jobPath+'/actions',root,
          {version:row.version,action:'reject',note:'本机权限回归测试结束，无实际维修需求。'})
        await post(binding,root,{...contract,enabled:false})
      }
    }
    disabledAndChecked = true
  } finally {
    // Leave a disabled teacher with no reusable password, even after a failed check.
    await put(userPath, root, fixtureUser(unit.id, false, 'teacher', secret()))
    const final = (await get('/admin/directory', root)).users.find(u => u.id === staff.id)
    check(final?.username === username && !final.enabled && final.roles.length === 1 &&
      final.roles[0] === 'teacher', '联调人员清理后状态异常')
  }
  check(disabledAndChecked, '停用检查尚未完成')
}

try {
  await exercise()
} catch (err) {
  process.exitCode = 1
  console.error(err instanceof CheckError ? err.message : '联调中断，请核对本机服务和试点配置')
} finally {
  for (const token of [...sessions]) {
    try { await logout(token) } catch {
      process.exitCode = 1
      console.error('无法验证会话清理，请检查本机服务')
    }
  }
}
if (!process.exitCode) {
  console.log('登录、权限隔离、部门循环、改密、角色切换、停用及会话清理通过，共 ' + count + ' 项断言。')
}

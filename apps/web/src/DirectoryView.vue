<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { Building2, Network, Plus, RefreshCw, Search } from '@lucide/vue'
import { errorText, request } from './api'
import { assignableRoles, codeHint, editable, passwordHint, permissions, roles, unitTree,
  validCode, validPassword, validRoles, type Directory, type Role, type Unit, type User } from './office'

import DirectoryPager from './DirectoryPager.vue'

const props = defineProps<{ page: 'users' | 'units'; user: User; initialRole: Role | '' }>()
const emit = defineEmits<{ configure: [importStaff: boolean] }>()
const root = permissions(props.user).root
const people = root && props.page === 'users'
const info = shallowRef<Directory>({ users: [], units: [] })
const busy = ref(false)
const loading = ref(false)
const error = ref('')
const invalid = ref('')
const keyword = ref('')
const unitId = ref(0)
const role = ref<Role | ''>(props.initialRole)
const filter = ref('')
const visible = ref(false)
const resetOnly = ref(false)
const units = computed(() => unitTree(info.value.units))
const departmentRows = computed(() => units.value.filter(unit => match(unit.name, unit.code)))
const userRows = computed(() => info.value.users.filter(u => match(u.name, u.username)
  && (!unitId.value || u.unitId === unitId.value) && (!role.value || u.roles.includes(role.value))
  && (!filter.value || u.enabled === (filter.value === 'active'))))
const page = ref(1)
const pageSize = 50
const visibleRows = computed(() => userRows.value.slice((page.value-1)*pageSize,page.value*pageSize))
watch([keyword,unitId,role,filter],()=>{page.value=1})
const roleOptions = assignableRoles(props.user)
const department = ref<Unit>({ id: 0, code: '', name: '', parentId: null })
const person = ref<User>({ id: 0, name: '', username: '', unitId: 0, unitName: '', roles: [], enabled: true })
const password = ref('')
const parents = computed(() => unitTree(info.value.units, department.value.id))
const title = computed(() => people ? resetOnly.value ? '重置密码' : person.value.id ? '编辑用户' : '新增用户'
  : department.value.id ? '编辑部门' : '新增部门')

onMounted(load)
function match(...fields: string[]) {
  return fields.some(field => field.toLowerCase().includes(keyword.value.trim().toLowerCase()))
}

async function load() {
  loading.value = true
  error.value = ''
  info.value = { users: [], units: [] }
  try {
    const result = await request<Directory>('admin/directory')
    info.value = { units: result.units, users: people ? result.users : [] }
    if(people) page.value=Math.min(page.value,Math.max(1,Math.ceil(userRows.value.length/pageSize)))
  } catch (err) { error.value = errorText(err) }
  finally { loading.value = false }
}
function showUser(item?: User, reset = false) {
  if (!people || (item && !editable(props.user, item))) return
  person.value = item ? { ...item, roles: [...item.roles] }
    : { id: 0, name: '', username: '', unitId: unitId.value, unitName: '', enabled: true, roles: [] }
  password.value = invalid.value = ''
  resetOnly.value = reset
  visible.value = true
}
function showUnit(item?: Unit) {
  if (!root || item?.parentId === null) return
  department.value = item ? { ...item } : { id: 0, code: '', name: '', parentId: units.value[0]?.id ?? null }
  invalid.value = ''
  visible.value = true
}

async function save(path: string, id: number, payload: object, message: string) {
  if (!root || busy.value) return
  busy.value = true
  invalid.value = ''
  try {
    await request('admin/' + path + (id ? '/' + id : ''), payload, id ? 'PUT' : 'POST')
    ElMessage.success(message)
    visible.value = false
    await load()
  } catch (err) {
    if (visible.value) invalid.value = errorText(err)
    else ElMessage.error(errorText(err))
  } finally { busy.value = false }
}

function submitUnit() {
  const { id, name, code, parentId } = department.value
  if (!id && !validCode(code.trim())) invalid.value = codeHint
  else if (!name.trim()) invalid.value = '请输入部门名称。'
  else if (!parentId || !parents.value.some(u => u.id === parentId)) invalid.value = '请选择有效的上级部门。'
  else save('units', id, { name: name.trim(), parentId, ...(!id ? {code: code.trim()} : {}) }, '部门信息已保存')
}
function userFields(user: User) {
  return { name: user.name.trim(), unitId: user.unitId, roles: user.roles, enabled: user.enabled }
}
function submitUser() {
  const item = person.value
  if (item.id && !editable(props.user, item)) return
  if (!item.id && !validCode(item.username.trim())) invalid.value = codeHint
  else if (!item.name.trim() || !item.unitId) invalid.value = '请填写姓名并选择所属部门。'
  else if (!validRoles(props.user, item.roles)) invalid.value = '请至少选一个角色。行政管理员、校内维修员、外协维保各自须单独分配。'
  else if ((!item.id || resetOnly.value) && !validPassword(password.value)) invalid.value = passwordHint
  else save('users', item.id, {
    ...userFields(item),
    ...(!item.id ? { username: item.username.trim() } : {}),
    ...(!item.id || resetOnly.value ? { password: password.value } : {}),
  }, resetOnly.value ? '密码已重置' : '用户信息已保存')
}
async function toggle(item: User) {
  if (!editable(props.user, item)) return
  const action = item.enabled ? '停用' : '启用'
  const ok = await ElMessageBox.confirm('确定' + action + '账号 ' + item.username + '（' + item.name + '）？',
    action + '用户', { confirmButtonText: '确认' + action, cancelButtonText: '取消', type: 'warning' }).catch(() => false)
  if (ok) await save('users', item.id, { ...userFields(item), enabled: !item.enabled }, '账号已' + action)
}
</script>
<template>
  <section class="panel data-panel">
    <div class="panel-title">
      <h2>{{ people ? '职工账号' : '组织架构' }}<small>{{ people ? userRows.length : departmentRows.length }} {{ people ? '人' : '个部门' }}</small></h2>
      <div class="row-actions">
        <button class="text-link" :disabled="busy || loading" @click="load"><RefreshCw :size="14" />刷新</button>
        <ElButton v-if="root" :id="people ? 'import-staff' : 'configure-approvals'" :disabled="busy" @click="emit('configure', people)">
          {{ people ? 'Excel 批量导入' : '审批配置中心' }}
        </ElButton>
        <ElButton v-if="root" :id="people ? 'add-user' : 'add-unit'" type="primary" :disabled="loading || busy || !!error"
          @click="people ? showUser() : showUnit()"><Plus :size="16" />{{ people ? '新增用户' : '新增部门' }}</ElButton>
      </div>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16" /><input type="search" v-model="keyword" :placeholder="people ? '搜索姓名或账号' : '搜索部门名称或编号'" aria-label="搜索目录" /></label>
      <template v-if="people">
        <select v-model="unitId" aria-label="按部门筛选">
          <option :value="0">全部部门</option><option v-for="u in units" :key="u.id" :value="u.id">{{ u.name }}</option>
        </select>
        <select v-model="role" aria-label="按角色筛选">
          <option value="">全部角色</option><option v-for="(name, key) in roles" :key="key" :value="key">{{ name }}</option>
        </select>
        <select v-model="filter" aria-label="按账号状态筛选">
          <option value="">全部状态</option><option value="active">已启用</option><option value="disabled">已停用</option>
        </select>
      </template>
      <button class="text-link" @click="keyword = role = filter = ''; unitId = 0">清空筛选</button>
    </div>
    <DirectoryPager v-if="people" v-model="page" :total="userRows.length" :size="pageSize" />
    <p v-if="error" class="error result-placeholder" role="alert">{{ error }}</p>
    <p v-else-if="loading" class="result-placeholder">正在读取组织目录…</p>
    <div v-else-if="people ? !userRows.length : !departmentRows.length" class="empty"><Network /><h3>没有符合条件的记录</h3></div>
    <div v-else class="grid-scroll">
      <table v-if="people" class="office-table">
        <thead><tr><th>人员 / 账号</th><th>所属部门</th><th>角色权限</th><th>状态</th><th>管理</th></tr></thead>
        <tbody>
          <tr v-for="item in visibleRows" :key="item.id" :data-user-id="item.id">
            <td><strong>{{ item.name }}</strong><small>{{ item.username }}</small></td>
            <td>{{ item.unitName }}</td>
            <td><div class="role-tags"><span v-for="r in item.roles" :key="r" class="tag neutral">{{ roles[r] }}</span></div></td>
            <td><span class="tag" :class="{ rejected: !item.enabled }">{{ item.enabled ? '已启用' : '已停用' }}</span></td>
            <td>
              <div v-if="editable(user, item)" class="row-actions">
                <button class="action-link" :disabled="busy" @click="showUser(item)">编辑</button>
                <button class="action-link" :disabled="busy" @click="showUser(item, true)">重置密码</button>
                <button class="action-link" :disabled="busy" :class="{ danger: item.enabled }" @click="toggle(item)">{{ item.enabled ? '停用' : '启用' }}</button>
              </div>
              <span v-else class="hint">{{ item.id === user.id ? '本人账号' : '受保护账号' }}</span>
            </td>
          </tr>
        </tbody>
      </table>
      <table v-else class="office-table">
        <thead><tr><th>部门名称</th><th>部门编号</th><th>上级部门</th><th v-if="root">管理</th></tr></thead>
        <tbody><tr v-for="item in departmentRows" :key="item.id" :data-unit-id="item.id">
          <td><div class="row-actions" :style="{paddingLeft: Math.min(6, item.depth) * 22 + 'px'}">
            <Building2 v-if="!item.depth" :size="18" /><span v-else>└</span>{{ item.name }}
          </div></td>
          <td>{{ item.code }}</td><td>{{ units.find(u => u.id === item.parentId)?.name ?? '根部门' }}</td>
          <td v-if="root"><button v-if="item.parentId !== null" class="action-link" :disabled="busy" @click="showUnit(item)">编辑</button><span v-else>—</span></td>
        </tr></tbody>
      </table>
    </div>
  </section>

  <ElDrawer v-if="root" v-model="visible" :title="title" size="min(475px, 100%)" :close-on-click-modal="false"
    :show-close="!busy" :close-on-press-escape="!busy" destroy-on-close @closed="password = ''">
    <form class="editor" @submit.prevent="people ? submitUser() : submitUnit()">
      <template v-if="!people">
        <label>部门编号<input id="unit-code" v-model.trim="department.code" :disabled="!!department.id" required maxlength="32" placeholder="例如 dept_01" /></label>
        <label>部门名称<input id="unit-name" v-model="department.name" required maxlength="80" /></label>
        <label>上级部门<select id="unit-parent" v-model="department.parentId" required>
          <option v-for="u in parents" :key="u.id" :value="u.id">{{ '　'.repeat(u.depth) + u.name }}</option>
        </select></label>
      </template>
      <template v-else>
        <p v-if="resetOnly">为 {{ person.name }}（{{ person.username }}）设置新密码。</p>
        <template v-else>
          <label>职工账号<input id="user-username" v-model.trim="person.username" maxlength="32" autocomplete="off" required :disabled="!!person.id" /></label>
          <label>姓名<input id="user-name" v-model="person.name" maxlength="60" autocomplete="off" required /></label>
          <label>所属部门<select id="user-unit" v-model="person.unitId" required>
            <option disabled :value="0">请选择部门</option>
            <option v-for="u in units" :key="u.id" :value="u.id">{{ '　'.repeat(u.depth) + u.name }}</option>
          </select></label>
          <fieldset>
            <legend>角色权限</legend>
            <div class="role-options">
              <label v-for="r in roleOptions" :key="r">
                <input :id="'role-' + r" v-model="person.roles" type="checkbox" :value="r"
                  :disabled="!person.roles.includes(r) && !validRoles(user, [...person.roles, r])" />
                {{ roles[r] }}
              </label>
            </div>
            <p class="hint">行政管理员、校内维修员、外协维保各自须单独分配。部门负责人限本部门，分管领导可在审批配置中心指定跨部门分管。</p>
          </fieldset>
          <label class="check"><input id="user-enabled" v-model="person.enabled" type="checkbox" />启用账号</label>
        </template>
        <template v-if="!person.id || resetOnly">
          <label>{{ resetOnly ? '新密码' : '初始密码' }}<input id="user-password" v-model="password" type="password" required autocomplete="new-password" /></label>
          <p>{{ passwordHint }}</p>
        </template>
      </template>
      <p v-if="invalid" class="error" role="alert">{{ invalid }}</p>
      <div class="row-actions">
        <ElButton :id="people ? 'save-user' : 'save-unit'" type="primary" native-type="submit" :loading="busy">{{ resetOnly ? '确认重置' : '保存' }}</ElButton>
        <ElButton :disabled="busy" @click="visible = false">取消</ElButton>
      </div>
    </form>
  </ElDrawer>
</template>

<style scoped>
.panel-title .row-actions { flex-wrap: wrap; }
.panel-title .el-button + .el-button { margin-left: 0; }
</style>

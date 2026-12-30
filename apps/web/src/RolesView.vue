<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, reactive, watch } from 'vue'
import { ElButton, ElDrawer } from 'element-plus'
import { ArrowRight, ChevronRight, RefreshCw, UserRoundCog } from '@lucide/vue'
import { request, errorText } from './api'
import { permissions, roles, unitTree, type Directory, type Role, type User } from './office'
import { prepareRouting } from './routing'
import DirectoryPager from './DirectoryPager.vue'
import type { Center } from './approval-center'

const props = defineProps<{ user: User }>()
const emit = defineEmits<{ manage: [filter: Role | '']; configure: [] }>()
const descriptions: Record<Role, [string, string]> = {
  teacher: ['本人单据', '申请场馆、请假、报修与验收，提交报账与补件，查询进度和本人归档'],
  department_head: ['本部门 · 一审', '审批请假、销假及维修费用，初审本部门报账'],
  finance: ['全校 · 二审', '编制和调整预算，查经费流水，复核票据与凭证，同意或退回，查阅及导出全校归档'],
  supervising_leader: ['分管部门 · 三审', '复核经费事项，同意或退回'],
  school_leader: ['全校 · 终审', '按制度终审报账单据，全部签署后自动归档，也可退回经办人'],
  repairer: ['本人获派工单', '接单、检查、申报费用与回填完工材料'],
  vendor: ['本人获派工单', '受派维保、现场报价与回填完工材料'],
  administrator: ['行政办公与报修', '查看部门目录、派单与管理维保，发布通知和会议，维护场馆与审批预约'],
  super_admin: ['全校组织与账号', '管理部门、账号、审批配置、场馆预约与维保，发布试点材料规则、行政通知和会议'],
}
const directory = shallowRef<Directory>({ users: [], units: [] })
const configured = ref<Center['routes']>([])
const selected = ref<Role>('teacher')
const membersOpen = ref(false)
const checking = ref(false)
const loading = ref(false)
const error = ref('')
const summary = computed(() => (Object.keys(roles) as Role[]).map(role => {
  const members = directory.value.users.filter(person => person.roles.includes(role))
  return { role, members, enabled: members.filter(person => person.enabled).length }
}))
const people = computed(() => summary.value.find(item => item.role === selected.value)?.members ?? [])
const memberPage=ref(1)
const size=50
const expanded=reactive(new Set<number>())
const unitPages=reactive<Record<number,number>>({})
watch([membersOpen,selected],()=>{memberPage.value=1})
function toggleUnit(id:number,event:Event) {
  if((event.target as HTMLDetailsElement).open) expanded.add(id)
  else expanded.delete(id)
}
const coverage = computed(() => {
  const check=prepareRouting(directory.value.users)
  const routesByUnit=new Map(configured.value.map(row=>[row.unitId,row.approvers]))
  return unitTree(directory.value.units).map(unit => {
    const routes=check(unit.id,routesByUnit.get(unit.id))
    return {unit,routes,blocked:routes.filter(route=>route.issue).length}
  })
})

async function refresh() {
  if (!permissions(props.user).root || loading.value) return
  loading.value = true
  error.value = ''
  try {
    const [info, center] = await Promise.all([
      request<Directory>('admin/directory'),
      checking.value ? request<Center>('admin/approval-center') : undefined,
    ])
    expanded.clear()
    for(const key of Object.keys(unitPages))delete unitPages[Number(key)]
    directory.value = info
    configured.value = center?.routes ?? []
  }
  catch (err) {
    directory.value = { users: [], units: [] }
    error.value = errorText(err)
  } finally { loading.value = false }
}
onMounted(refresh)
</script>

<template>
  <section v-if="permissions(user).root" class="panel data-panel">
    <div class="panel-title role-heading">
      <div class="tabs">
        <button :aria-pressed="!checking" @click="checking = false">角色清单</button>
        <button id="routing-check" :disabled="loading" :aria-pressed="checking" @click="checking = true; refresh()">审批配置检查</button>
      </div>
      <button class="text-link" :disabled="loading" @click="refresh"><RefreshCw :size="15" :class="{ spin: loading }" />刷新</button>
    </div>
    <p v-if="error" class="error result-placeholder" role="alert">{{ error }}</p>
    <p v-else-if="loading" class="result-placeholder">正在读取组织目录…</p>
    <template v-else>
      <div class="guidance">
        <p v-if="!checking">请在「用户与权限」中分配角色。经办教师及各级审批人可接收行政通知并回执，受邀后可扫码签到。校内维修员和外协维保各自独立授权。</p>
        <p v-else>按已保存的报账审批配置逐人检查，排除本人和停用账号。预览不含临时代理，实际人选以提交时为准。</p>
        <button v-if="checking" class="action-link row-actions" @click="emit('configure')">审批配置中心<ArrowRight :size="15" /></button>
        <button class="action-link row-actions" @click="emit('manage', '')"><UserRoundCog :size="16" />前往用户与权限<ArrowRight :size="15" /></button>
      </div>
      <div v-if="!checking" class="grid-scroll">
        <table class="office-table">
          <thead><tr><th>内置角色</th><th>办理范围</th><th>主要操作</th><th>启用 / 总人数</th><th>成员</th></tr></thead>
          <tbody>
            <tr v-for="entry in summary" :key="entry.role" :data-role="entry.role">
              <td><strong>{{ roles[entry.role] }}</strong></td>
              <td>{{ descriptions[entry.role][0] }}</td>
              <td>{{ descriptions[entry.role][1] }}</td>
              <td>{{ entry.enabled }} / {{ entry.members.length }}</td>
              <td><button class="action-link" @click="selected = entry.role; membersOpen = true">查看人员</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="routes">
        <p v-if="!coverage.length">暂无部门。</p>
        <details v-for="{ unit, routes, blocked } in coverage" :key="unit.id" :data-route-unit="unit.id" @toggle="toggleUnit(unit.id,$event)">
          <summary>
            <ChevronRight :size="17" /><strong>{{ unit.name }}</strong>
            <span class="tag" :class="!routes.length ? 'neutral' : blocked ? 'amber' : ''">
              {{ !routes.length ? '暂无在岗经办教师' : blocked ? blocked + ' 人默认流程异常' : '默认四级审批已配齐' }}
            </span>
            <small>默认流程适用 {{ routes.length - blocked }} / {{ routes.length }} 人</small>
          </summary>
          <p v-if="!routes.length" class="hint">分配并启用经办教师后，可按经办人检查默认四级审批安排。</p>
          <ul v-else-if="expanded.has(unit.id)">
            <li v-if="routes.length>size"><DirectoryPager :model-value="unitPages[unit.id] || 1" @update:model-value="unitPages[unit.id]=$event" :total="routes.length" :size="size" /></li>
            <li v-for="route in routes.slice(((unitPages[unit.id]||1)-1)*size,(unitPages[unit.id]||1)*size)" :key="route.owner.id">
              <span>{{ route.owner.name }}（{{ route.owner.username }}）</span>
              <span v-if="route.issue" class="warn">{{ route.issue }}</span>
              <span v-else>{{ route.reviewers.map(u => u.name).join(' → ') }}</span>
            </li>
          </ul>
        </details>
      </div>
    </template>
  </section>

  <ElDrawer v-model="membersOpen" :title="roles[selected] + ' · ' + people.length + ' 人'" size="min(450px, 100%)">
    <p>{{ descriptions[selected][0] }}　{{ descriptions[selected][1] }}</p>
    <div v-if="!people.length" class="empty"><h3>当前角色暂无成员</h3></div>
    <DirectoryPager v-model="memberPage" :total="people.length" :size="size" />
    <div v-for="person in people.slice((memberPage-1)*size,memberPage*size)" :key="person.id" class="list-row member">
      <div><h3>{{ person.name }}</h3><p>{{ person.username }} · {{ person.unitName }}</p></div>
      <span class="tag" :class="{ neutral: !person.enabled }">{{ person.enabled ? '已启用' : '已停用' }}</span>
    </div>
    <template #footer>
      <ElButton @click="membersOpen = false">关闭</ElButton>
      <ElButton type="primary" @click="emit('manage', selected)">前往用户与权限<ArrowRight :size="16" /></ElButton>
    </template>
  </ElDrawer>
</template>

<style scoped>
.tabs, .guidance, summary, .routes li { display: flex; align-items: center; gap: 16px; }
.tabs button { padding: 19px 0; border-bottom: 3px solid transparent; color: var(--muted); font-weight: 600; }
.tabs button[aria-pressed=true] { color: var(--teal); border-color: currentColor; }
.guidance { justify-content: space-between; padding: 12px 24px; font-size: 13px; }
.guidance button { white-space: nowrap; gap: 6px; }
.office-table td:first-child { min-width: 104px; }
.office-table td { padding-block: 10px; }
.member { margin: 0; overflow-wrap: anywhere; }
.routes { padding: 0 24px 15px; }
details { border-top: 1px solid var(--line); }
summary { cursor: pointer; padding: 16px 0; overflow-wrap: anywhere; }
summary strong { flex: 1; }
summary small { min-width: 98px; color: var(--muted); font-size: 13px; }
details[open] summary svg { transform: rotate(90deg); }
.routes ul { padding: 0; margin: 0; }
.routes li, .routes .hint { margin: 0 0 10px; padding: 12px; border-radius: 8px; background: #f5f8f9; overflow-wrap: anywhere; }
.routes li { flex-wrap: wrap; gap: 7px 18px; }
@media (max-width: 767px) {
  .role-heading { padding-block: 0; }
  .guidance { align-items: flex-start; gap: 2px; flex-direction: column; padding: 15px; }
  .routes { padding: 0 15px 10px; }
  summary { flex-wrap: wrap; gap: 7px; }
  summary small { width: 100%; padding-left: 24px; }
}
</style>

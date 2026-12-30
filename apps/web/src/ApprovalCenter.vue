<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { RefreshCw, Workflow } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { approvers, roles, unitTree, type Directory, type User } from './office'
import { checkUnit } from './routing'
import { candidates, identity, stages, time, type Center, type Commit } from './approval-center'
import FinanceHandover from './FinanceHandover.vue'
import StaffImport from './StaffImport.vue'
import ApprovalProxies from './ApprovalProxies.vue'
import ApprovalTransfer from './ApprovalTransfer.vue'
import ApprovalRules from './ApprovalRules.vue'
import ApprovalRequirements from './ApprovalRequirements.vue'

const props = defineProps<{ startImport: boolean; startUnit?: number; schoolStandard: boolean }>()
const tabs = { import: '教职工导入', routes: '审批人配置', rules: '报账流程规则', required: '必经岗位', proxies: '临时代理', transfer: '在途交接', finance: '财务风险交接', history: '操作记录' }
type Tab = keyof typeof tabs
const tab = ref<Tab>(props.startImport ? 'import' : 'routes')
const importer = ref<InstanceType<typeof StaffImport>>()
const rules = ref<InstanceType<typeof ApprovalRules>>()
const required = ref<InstanceType<typeof ApprovalRequirements>>()
const proxies = ref<InstanceType<typeof ApprovalProxies>>()
const handover = ref<InstanceType<typeof FinanceHandover>>()
const transfer = ref<InstanceType<typeof ApprovalTransfer>>()
const path = 'admin/approval-center'
const reads = createReadGuard()
const center = shallowRef<Center>()
const directory = shallowRef<Directory>({ users: [], units: [] })
const loading = ref(false)
const saving = ref(false)
const busy = computed(() => loading.value || saving.value || importer.value?.busy || handover.value?.busy)
const error = ref('')
const needsRefresh = ref(false)
const unitId = ref(props.startUnit ?? 0)
const units = computed(() => unitTree(directory.value.units))
const unit = computed(() => units.value.find(row => row.id === unitId.value))
const users = computed(() => directory.value.users)
const names = computed(() => new Map(users.value.map(user => [user.id, identity(user)])))
function person(id: number) { return names.value.get(id) ?? '账号 #' + id }

const route = computed(() => center.value?.routes.find(row => row.unitId === unitId.value))
const chosen = ref<(number | null)[]>([])
const reason = ref('')
const options = computed(() => stages.map(stage => candidates(users.value, unitId.value, stage)))
const groups = computed(() => options.value.map(people => {
  const byUnit = new Map<number, User[]>()
  for (const user of people) {
    const group = byUnit.get(user.unitId)
    if (group) group.push(user)
    else byUnit.set(user.unitId, [user])
  }
  return [...byUnit.values()]
}))
const selected = computed(() => options.value.map((people, i) => people.find(user => user.id === chosen.value[i])))
const changed = computed(() => chosen.value.some((id, i) => id !== route.value?.approvers[i]))
const invalid = computed(() => {
  const ids = chosen.value.filter(id => id !== null)
  if (new Set(ids).size !== ids.length) return '同一人不能同时负责两个审批节点。'
  if (chosen.value.some((id, i) => id && !options.value[i].some(user => user.id === id))) return '有指定人已失去审批资格，请重新选择。'
  return ''
})
const preview = computed(() => tab.value === 'routes' ? checkUnit(unitId.value, users.value, chosen.value) : [])
const issues = computed(() => preview.value.filter(row => row.issue))
const dirty = computed(() => changed.value || reason.value.trim() || rules.value?.dirty || required.value?.dirty || proxies.value?.dirty || transfer.value?.dirty || handover.value?.dirty)
function reset() {
  chosen.value = [...(route.value?.approvers ?? [])]
  reason.value = ''
}
async function canLeave() {
  if (saving.value || importer.value?.busy || handover.value?.busy) return false
  if (!dirty.value) return true
  return !!await ElMessageBox.confirm('当前配置尚未保存，离开会丢失本次修改。', '放弃修改？',
    { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }).catch(() => false)
}
defineExpose({ canLeave })
async function switchTab(next: Tab) {
  if (next === tab.value || busy.value || !await canLeave()) return
  tab.value = next
  reset()
  if (!needsRefresh.value) error.value = ''
}
async function switchUnit(event: Event) {
  const input = event.target as HTMLSelectElement
  const id = Number(input.value)
  input.value = String(unitId.value)
  if (id === unitId.value || !await canLeave()) return
  unitId.value = id
  reset()
  if (!needsRefresh.value) error.value = ''
}
async function openRules(id: number) {
  if (!units.value.some(u => u.id === id) || busy.value || !await canLeave()) return
  unitId.value = id
  tab.value = 'rules'
  reset()
  if (!needsRefresh.value) error.value = ''
}

async function refresh() {
  const ticket = reads.begin()
  loading.value = true
  error.value = ''
  try {
    const [info, data] = await Promise.all([
      request<Directory>('admin/directory', undefined, undefined, ticket.signal),
      request<Center>(path, undefined, undefined, ticket.signal),
    ])
    if (!reads.accepts(ticket)) return
    const keepDraft = changed.value || !!reason.value
    directory.value = info
    center.value = data
    if (!unit.value) unitId.value = users.value.find(u => u.enabled && u.roles.includes('teacher'))?.unitId ?? units.value[0]?.id ?? 0
    if (!keepDraft) reset()
    needsRefresh.value = false
  } catch (err) {
    if (reads.accepts(ticket)) {
      error.value = errorText(err) + ' 请刷新后重试。'
      needsRefresh.value = true
    }
  } finally { if (reads.accepts(ticket)) loading.value = false }
}
onMounted(refresh)
onBeforeUnmount(() => reads.cancel())

const commit: Commit = async (endpoint, body, title, message) => {
  if (busy.value || needsRefresh.value) return false
  saving.value = true
  try {
    const options = { confirmButtonText: title, cancelButtonText: '取消' }
    if (endpoint.endsWith('/revoke')) {
      const result = await ElMessageBox.prompt(message, title, {
        ...options, inputPlaceholder: '填写撤销原因', inputValidator: value =>
          !!value?.trim() && value.length <= 200 || '请填写 1 至 200 字撤销原因',
      }).catch(() => null)
      if (!result) return false
      body = { reason: result.value.trim() }
    } else if (!await ElMessageBox.confirm(message, title, options).catch(() => false)) return false
    error.value = ''
    center.value = await request<Center>(path + '/' + endpoint, body)
    reset()
    ElMessage.success(title + '成功')
    return true
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) await refresh()
    if (!needsRefresh.value) {
      const uncertain = err instanceof ApiError && err.disconnected
      needsRefresh.value = uncertain
      error.value = uncertain ? '结果未确认，请刷新并核对操作记录。' : errorText(err)
    }
    ElMessage.error(error.value)
    return false
  } finally { saving.value = false }
}

async function saveRoute() {
  if (!route.value || invalid.value || !changed.value || !reason.value.trim()) return
  const summary = chosen.value.map(id => id ? person(id) : '自动匹配').join(' → ')
  const warning = issues.value.length ? '当前有 ' + issues.value.length + ' 名经办教师无法按默认四级流程提交报账。' : ''
  await commit('routes', { ...route.value, approvers: chosen.value, reason: reason.value.trim() },
    '保存审批配置', unit.value?.name + '的默认主审顺序为 ' + summary + '。' + warning + '匹配流程规则的单据按规则选取岗位，在途单据保持原安排。')
}
</script>

<template>
  <section class="panel data-panel approval-center">
    <div class="panel-title">
      <div class="tabs">
        <button v-for="(name, key) in tabs" :id="'approvals-' + key" :key="key" :aria-pressed="tab === key"
          :disabled="busy" @click="switchTab(key)">{{ name }}</button>
      </div>
      <button class="text-link" :disabled="busy" @click="refresh(); handover?.refresh()"><RefreshCw :size="15" :class="{ spin: loading }" />刷新</button>
    </div>
    <p v-if="error" class="error form-body" role="alert">{{ error }}</p>
    <p v-if="loading && !center" class="result-placeholder">正在读取组织和审批配置…</p>
    <template v-if="center">
      <div v-if="['routes','rules','proxies','transfer'].includes(tab)" class="filters unit-bar">
        <label for="approval-unit">适用部门</label>
        <select id="approval-unit" :value="unitId" :disabled="busy" @change="switchUnit">
          <option v-for="row in units" :key="row.id" :value="row.id">{{ '　'.repeat(row.depth) + row.name }}（{{ row.code }}）</option>
        </select>
        <span v-if="tab === 'routes'" class="tag">{{ route?.version ? '版本 ' + route.version : '默认配置' }}</span>
        <span v-else class="timestamp">北京时间 {{ time(center.now) }} 更新</span>
      </div>
      <fieldset v-if="tab === 'import'" :disabled="loading || needsRefresh">
        <StaffImport ref="importer" :units="units" @imported="refresh" @configure="switchTab('routes')" />
      </fieldset>
      <FinanceHandover v-else-if="tab === 'finance'" ref="handover" @changed="refresh" />
      <fieldset v-else-if="tab === 'required'" :disabled="busy || needsRefresh">
        <ApprovalRequirements ref="required" :units="units" :center="center" :commit="commit" :school-standard="schoolStandard" @rules="openRules" />
      </fieldset>
      <div v-else-if="tab === 'history'">
        <p class="form-body">最近 100 条全校操作记录，时间均为北京时间。</p>
        <div v-if="center.history.length" class="grid-scroll">
          <table class="office-table">
            <thead><tr><th>操作时间</th><th>操作人</th><th>操作</th><th>变更内容</th><th>原因</th></tr></thead>
            <tbody>
              <tr v-for="row in center.history" :key="row.id">
                <td>{{ time(row.at) }}</td><td>{{ row.actor }}</td><td>{{ row.action }}</td>
                <td class="wrap">{{ row.detail }}</td><td class="wrap">{{ row.reason }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="result-placeholder">暂无操作记录。</p>
      </div>
      <p v-else-if="!unit || !route" class="result-placeholder">未找到该部门的审批配置，请刷新组织目录。</p>
      <fieldset v-else :key="unitId" :disabled="busy || needsRefresh">
        <div v-if="tab === 'routes'" class="form-body editor route-editor">
          <div>
            <h2><Workflow :size="19" />默认四级报账审批</h2>
            <p>在此设置各岗位主审人，在「报账流程规则」按类别和金额选取审批岗位、增加会签人。变更用于新申请和退回重提。部门负责人同时办理请假、销假和收费维修报价。</p>
          </div>
          <div class="stages">
            <label v-for="stage in stages" :key="stage">
              <strong><span>{{ stage }}</span>{{ roles[approvers[stage - 1]] }}</strong>
              <select :id="'approval-stage-' + stage" v-model="chosen[stage - 1]"
                :title="chosen[stage - 1] ? person(chosen[stage - 1]!) : undefined">
                <option :value="null">自动匹配 · {{ stage % 2 ? '本部门' : '全校' }}</option>
                <option v-if="chosen[stage-1] && !options[stage-1].some(user => user.id === chosen[stage-1])"
                  :value="chosen[stage-1]" disabled>{{ person(chosen[stage-1]!) }} · 已失效</option>
                <optgroup v-for="group in groups[stage - 1]" :key="group[0].unitId" :label="group[0].unitName">
                  <option v-for="user in group" :key="user.id" :value="user.id">{{ identity(user) }}</option>
                </optgroup>
              </select>
              <small v-if="selected[stage - 1]">{{ stage === 3 && selected[stage - 1]?.unitId !== unitId ? '跨部门分管' : '所属部门' }}　{{ selected[stage - 1]?.unitName }}</small>
              <small v-else>{{ stage === 3 ? '可指定跨部门分管领导' : options[stage - 1].length + ' 名在岗候选人' }}</small>
              <small v-if="route.approvers[stage - 1] !== chosen[stage - 1]">原配置　{{ route.approvers[stage - 1] ? person(route.approvers[stage - 1]!) : '自动匹配' }}</small>
            </label>
          </div>
          <p v-if="invalid" class="error" role="alert">{{ invalid }}</p>
          <details v-if="preview.length" class="preview">
            <summary :class="{ error: issues.length }">默认四级报账预览 · {{ preview.length - issues.length }} / {{ preview.length }} 人可提交{{ issues.length ? '，展开查看冲突' : '' }}</summary>
            <p>预览按经办教师排除自审和重复审批人，不含临时代理。实际安排以提交时为准。</p>
            <p v-for="row in preview" :key="row.owner.id">{{ identity(row.owner) }}　
              <span :class="{ error: row.issue }">{{ row.issue || row.reviewers.map(u => u.name).join(' → ') }}</span>
            </p>
          </details>
          <p v-else>该部门暂无在岗经办教师。</p>
          <label>调整原因<input id="route-reason" v-model="reason" maxlength="200" placeholder="请说明本次调整原因，最多 200 字" /></label>
          <div class="row-actions">
            <ElButton id="route-save" type="primary" :disabled="!changed || !!invalid || !reason.trim() || busy" @click="saveRoute">保存审批配置</ElButton>
            <button class="text-link" @click="reset">恢复已保存配置</button>
          </div>
        </div>
        <ApprovalRules v-else-if="tab === 'rules'" ref="rules" :unit="unit" :route="route" :users="users" :person="person" :center="center" :commit="commit" />
        <ApprovalProxies v-else-if="tab === 'proxies'" ref="proxies" :unit="unit" :users="users" :person="person" :center="center" :commit="commit" />
        <ApprovalTransfer v-else ref="transfer" :unit="unit" :users="users" :person="person" :center="center" :commit="commit" />
      </fieldset>
    </template>
  </section>
</template>

<style scoped>
.tabs, .stages strong { display: flex; align-items: center; }
.tabs { gap: 0 22px; flex-wrap: wrap; }
.tabs button { padding: 19px 0; border-bottom: 3px solid transparent; color: var(--muted); font-weight: 600; }
.tabs button[aria-pressed=true] { color: var(--teal); border-color: currentColor; }
.unit-bar { background: #f6faf9; border-bottom: 1px solid var(--line); padding-block: 13px; }
.unit-bar select { max-width: 100%; min-width: min(100%, 220px); }
.timestamp { margin-left: auto; color: var(--muted); }
h2 { margin-bottom: 8px; }
h2 svg, summary { color: var(--teal); }
.stages { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(210px,100%), 1fr)); gap: 14px; }
.stages label { display: grid; grid-template-columns: minmax(0,1fr); gap: 12px; align-content: start; min-width: 0; padding: 15px; border: 1px solid var(--line); border-radius: 10px; }
.approval-center :deep(select) { text-overflow: ellipsis; }
.stages strong { gap: 8px; }
.stages strong span { background: #e6f6f1; color: var(--teal); width: 24px; line-height: 24px; text-align: center; border-radius: 50%; }
.stages small { color: var(--muted); overflow-wrap: anywhere; }
.preview { border-block: 1px solid var(--line); padding: 15px 0; max-height: 285px; overflow-y: auto; }
.preview[open] summary { position: sticky; top: 0; background: var(--el-bg-color, #fff); padding-block: 4px; }
summary { cursor: pointer; font-weight: 600; }
.preview p { margin-top: 8px; overflow-wrap: anywhere; }
.wrap { white-space: normal; min-width: 175px; overflow-wrap: anywhere; }
@media (max-width: 767px) {
  .tabs { gap: 0 14px; }
  .tabs button { padding: 10px 0; font-size: 13px; }
  .timestamp { margin: 0; }
}
</style>

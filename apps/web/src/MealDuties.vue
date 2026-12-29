<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { History, Search, Soup, UserRoundPlus } from '@lucide/vue'
import { dutyNames, type MealDuty, type MealRoleInput, type MealRoles } from '../../shared/meals'
import { activeAgent, availablePeople, dutyActions, dutyIssue } from './meal-ui'
import { ApiError, errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { localTime } from './office'
import MealPersonSelect from './MealPersonSelect.vue'

defineProps<{ enabled: boolean }>()
const emit = defineEmits<{ changed:[] }>()
const guard = createReadGuard()
const data = shallowRef<MealRoles>()
const loading = ref(false)
const failure = ref('')
const keyword = ref('')
const hall = ref(0)
const history = ref(false)
const open = ref(false)
const saving = ref(false)
const error = ref('')
const stale = ref(false)
const form = ref<MealRoleInput>()
const original = shallowRef<MealDuty>()
const busy = computed(() => loading.value || open.value || saving.value)
const groups = computed(() => (data.value?.halls ?? []).filter(h => !hall.value || h.id === hall.value).map(h => {
  const duties = data.value!.duties.filter(d => d.hallId === h.id)
  return { ...h, duties: duties.filter(d =>
    [h.name,d.person,d.agent,dutyNames[d.duty]].some(text => text?.toLowerCase().includes(keyword.value.trim().toLowerCase()))),
    missing: Object.entries(dutyNames).filter(([key]) => !duties.some(d => d.duty === key && (d.active || d.delegated))).map(([,label]) => label) }
}))
const people = computed(() => data.value && form.value ? availablePeople(data.value,form.value.hallId) : [])
const issue = computed(() => data.value && form.value ? dutyIssue(data.value,form.value) : '')
const hints = {
  grant:'每人在同一食堂限一个食安岗位。不同食堂可分别授权。',
  replace:'新负责人将接替原岗。请确认办理中的事项交接安排。',
  delegate:'代理日期含首尾，按北京时间生效，到期后恢复原岗位。',
  restore:'撤销后原任职人恢复办理资格，代理人不再代办。',
  revoke:'撤销后该人员失去本食堂的岗位权限。若需交接工作，请先使用「正式换人」。',
}
async function refresh(silent=false) {
  if (busy.value || history.value) return
  const ticket = guard.begin()
  loading.value = !silent
  try {
    const result = await request<MealRoles>('food/roles',undefined,undefined,ticket.signal)
    if (!guard.accepts(ticket) || open.value) return
    data.value = result
    failure.value = ''
  } catch (e) {
    if (guard.accepts(ticket)) { failure.value = errorText(e); data.value = undefined }
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
function edit(action: MealRoleInput['action'], duty?:MealDuty) {
  if (!data.value || busy.value) return
  guard.cancel()
  const { version,today,halls } = data.value
  original.value = duty
  form.value = { version, action, hallId:duty?.hallId || hall.value || halls[0]?.id || 0, userId:duty?.userId || 0, reason:'',
    ...(action === 'grant' ? { duty:'fix' as const } : {}),
    ...(action === 'replace' || action === 'delegate' ? { targetId:0 } : {}),
    ...(action === 'delegate' ? { start:today, end:today } : {}) }
  stale.value = false
  error.value = ''
  open.value = true
}
async function save() {
  if (!form.value || issue.value || saving.value || stale.value) return
  saving.value = true
  error.value = ''
  try {
    const body:MealRoleInput = { ...form.value,reason:form.value.reason.trim() }
    const result = await request<MealRoles>('food/roles',body)
    if (!open.value) return
    data.value = result
    if (hall.value && hall.value !== body.hallId) hall.value = body.hallId
    keyword.value = ''
    open.value = false
    ElMessage.success('食安岗位已更新')
    emit('changed')
  } catch (e) {
    stale.value = e instanceof ApiError && [403,409].includes(e.status)
    error.value = errorText(e)
  } finally { saving.value = false }
}
async function canLeave() {
  if (saving.value) return false
  if (!open.value || stale.value || !form.value?.reason.trim() && !form.value?.targetId && (form.value?.action !== 'grant' || !form.value.userId)) return true
  return !!await ElMessageBox.confirm('当前岗位配置尚未保存，是否离开？','放弃修改？',
    { confirmButtonText:'放弃修改',cancelButtonText:'继续编辑' }).catch(() => false)
}
async function close(done?:()=>void) {
  if (!await canLeave()) return
  if (done) done()
  else open.value = false
}
function closed() {
  if (open.value) return
  form.value = undefined
  if (stale.value) void refresh()
}
onMounted(() => void refresh())
onBeforeUnmount(() => { open.value = false; guard.cancel() })
defineExpose({ busy, canLeave, sync: () => refresh(true) })
</script>

<template>
  <p v-if="failure" role="alert" class="empty error">{{ failure }}</p>
  <template v-else-if="data">
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input v-model="keyword" type="search" placeholder="搜索岗位、任职人或代理人" /></label>
      <select v-model="hall" aria-label="选择食堂"><option :value="0">全部食堂</option>
        <option v-for="h in data.halls" :key="h.id" :value="h.id">{{ h.name }}</option>
      </select>
      <button id="duty-history" class="text-link" @click="history = true"><History :size="16"/>变更记录</button>
      <ElButton v-if="enabled" id="meal-grant" type="primary" :disabled="busy" @click="edit('grant')"><UserRoundPlus :size="16"/>新增授权</ElButton>
    </div>
    <section v-for="group in groups" :key="group.id" class="group">
      <header>
        <h2><Soup :size="18"/>{{ group.name }}</h2>
        <span v-if="group.missing.length" class="late">待补岗位 · {{ group.missing.join('、') }}</span>
      </header>
      <div v-if="!group.duties.length" class="empty">{{ keyword ? '没有匹配的岗位' : '尚未授权，请新增岗位' }}</div>
      <div v-for="d in group.duties" :key="d.userId" class="staff" :data-duty="d.hallId + '-' + d.userId">
        <div><strong>{{ dutyNames[d.duty] }}</strong><small>{{ d.person }}</small></div>
        <div>
          <span class="tag" :class="{ neutral: !d.delegated && !d.active }">{{ d.delegated ? d.agent + ' · 代理中' : d.active ? '在岗' : '未生效' }}</span>
          <small v-if="d.agentId">{{ !d.delegated ? d.agent + ' · ' : '' }}{{ d.start }} 至 {{ d.end }}</small>
        </div>
        <div class="actions">
          <button v-if="activeAgent(d,data.today)" class="text-link" :id="'duty-restore-'+d.hallId+'-'+d.userId" @click="edit('restore',d)">撤销代理</button>
          <button v-else-if="enabled" class="text-link" :id="'duty-delegate-'+d.hallId+'-'+d.userId" :disabled="!d.active" @click="edit('delegate',d)">临时代理</button>
          <template v-if="!activeAgent(d,data.today)">
            <button class="text-link" :id="'duty-replace-'+d.hallId+'-'+d.userId" @click="edit('replace',d)">正式换人</button>
            <button class="text-link red" :id="'duty-revoke-'+d.hallId+'-'+d.userId" @click="edit('revoke',d)">撤销授权</button>
          </template>
        </div>
      </div>
    </section>
    <ElDrawer v-model="history" title="食安岗位变更记录" size="min(520px,100%)" destroy-on-close>
      <section class="history">
        <ol>
          <li v-for="(entry,i) in data.history" :key="i">
            <div><b>{{ entry.hall }}</b><span>{{ entry.actor }}</span><time>{{ localTime(entry.createdAt) }}</time></div>
            <p>{{ entry.summary }}</p><p class="muted">{{ entry.reason }}</p>
          </li>
        </ol>
        <p v-if="!data.history.length" class="empty">暂无变更记录</p>
      </section>
    </ElDrawer>
    <ElDrawer v-model="open" :title="form ? dutyActions[form.action] : ''" size="min(490px,100%)"
      destroy-on-close :close-on-click-modal="false" :show-close="!saving" :before-close="close" @closed="closed">
      <div v-if="form" class="meal-body">
        <section class="facts">
          <h3 v-if="original">{{ data.halls.find(h => h.id === form?.hallId)?.name }} · {{ dutyNames[original.duty] }} · {{ original.person }}</h3>
          <p v-if="original?.agentId && activeAgent(original,data.today)">代理人　{{ original.agent }}　{{ original.start }} 至 {{ original.end }}</p>
          <p>{{ hints[form.action] }}</p>
        </section>
        <fieldset class="editor" :disabled="saving || stale">
          <template v-if="form.action === 'grant'">
            <label>负责食堂
              <select id="duty-hall" v-model="form.hallId" @change="form.userId = 0">
                <option v-for="h in data.halls" :key="h.id" :value="h.id">{{ h.name }}</option>
              </select>
            </label>
            <MealPersonSelect id="duty-person" :people="people" v-model="form.userId" label="任职人" />
            <label>食安岗位
              <select id="duty-role" v-model="form.duty">
                <option v-for="(name,key) in dutyNames" :key="key" :value="key">{{ name }}</option>
              </select>
            </label>
          </template>
          <MealPersonSelect v-if="form.targetId !== undefined" id="duty-target" :people="people"
            v-model="form.targetId" :label="form.action === 'delegate' ? '代理人' : '接任人'" />
          <div v-if="form.action === 'delegate'" class="pair">
            <label>开始日期<input id="duty-start" type="date" v-model="form.start" :min="data.today" /></label>
            <label>结束日期<input id="duty-end" type="date" v-model="form.end" :min="form.start || data.today" /></label>
          </div>
          <label>变更原因<textarea id="duty-reason" rows="4" v-model="form.reason" maxlength="200" placeholder="说明本次调整的原因，最多 200 字" /></label>
          <p class="muted">仅调整食安岗位，原有办公角色、部门和报账审批配置保持不变。</p>
        </fieldset>
      </div>
      <template #footer>
        <p v-if="error || issue" :class="error ? 'error' : 'muted'" class="error-box" role="status">{{ error || issue }}</p>
        <div v-if="form" class="operations">
          <ElButton :disabled="saving" @click="close()">{{ stale ? '关闭并刷新' : '取消' }}</ElButton>
          <ElButton id="duty-save" :type="['revoke','restore'].includes(form.action) ? 'danger' : 'primary'"
            :disabled="stale || !!issue" :loading="saving" @click="save">确认{{ dutyActions[form.action] }}</ElButton>
        </div>
      </template>
    </ElDrawer>
  </template>
  <div v-else class="empty">正在读取食安岗位…</div>
</template>

<style scoped src="./case-list.css"></style>
<style scoped src="./case-history.css"></style>
<style scoped src="./meal-editor.css"></style>
<style scoped>
.group header, .actions { display:flex; align-items:center; gap:15px; flex-wrap:wrap; }
.group header { padding:13px 24px; background:#f4f9f7; color:#14634e; font-size:12px; }
.group header h2 { font-size:16px; }
.staff { display:grid; grid-template-columns:minmax(135px,1fr) minmax(190px,1.1fr) auto; gap:16px; align-items:center; border-top:1px solid var(--line); padding:15px 24px; overflow-wrap:anywhere; }
.actions { justify-content:flex-end; font-size:13px; }
.filters .text-link { margin-left:auto; }
.history { overflow-wrap:anywhere; }
@media (max-width:790px) {
  .staff { grid-template-columns:1fr 1fr; padding:15px; gap:11px; }
  .actions { grid-column:1/-1; justify-content:flex-start; gap:12px; }
  .group header { padding:11px 15px; }
  .filters .text-link { margin-left:0; }
}
</style>

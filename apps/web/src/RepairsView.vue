<script setup lang="ts">
import { computed, ref, onMounted, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, ChevronRight, ClipboardCheck, Clock3, MapPin, Plus, RefreshCw, Search, Users, Wrench } from '@lucide/vue'
import { useCaseList } from './use-case-list'
import { permissions, localTime, type Claim, type Scope, type User } from './office'
import { formatAmount } from './reimbursement'
import { matchesRepair, repairLabel, stateNames, type RepairRow } from './repairs'
import RepairRoster from './RepairRoster.vue'
import RepairDrawer from './RepairDrawer.vue'
import OfficialBinding from './OfficialBinding.vue'
import { alertCounts, deliveryIssue, deliveryLabels, inAlert, type Alert } from '../../shared/repair-service'

const props = defineProps<{ user: User; mine: boolean; focusId?: number }>()
const emit = defineEmits<{ opened: []; changed: []; claim: [scope: Scope, item: Claim]; draft: [id: number] }>()
const access = permissions(props.user)
const roster = ref(false)
const rosterView = ref<InstanceType<typeof RepairRoster>>()
const editor = ref<InstanceType<typeof RepairDrawer>>()
const alert = ref<Alert | ''>('')
const { loading, failure, filter, keyword, state, page, scope, visible, pages, rows, read } =
  useCaseList<RepairRow>('repairs', () => props.mine, (row, query) => inAlert(row, alert.value) && matchesRepair(row, query))
const warnings = computed(() => alertCounts(scope.value))
function chooseAlert(key: Alert) {
  page.value = 1
  state.value = ''
  filter.value = 'all'
  alert.value = alert.value === key ? '' : key
}
const tabs = computed(() => [
  { key: 'all', label: '全部工单', count: scope.value.length, icon: Wrench },
  { key: 'todo', label: '待我处理', count: scope.value.filter(r => r.todo).length, icon: ClipboardCheck },
  { key: 'overdue', label: '已超时', count: scope.value.filter(r => r.overdue).length, icon: Clock3 },
] as const)
function refresh() { void read(); emit('changed') }
function focus(id?: number) {
  if (id && editor.value) { editor.value.show(id); emit('opened') }
}
watch(() => props.focusId, focus)
onMounted(() => focus(props.focusId))
async function canLeave() {
  return (await editor.value?.canLeave() ?? true) && (await rosterView.value?.canLeave() ?? true)
}
defineExpose({ canLeave })
</script>

<template>
  <RepairRoster v-if="roster" ref="rosterView" @back="roster = false; refresh()" />
  <section v-else class="panel data-panel">
    <OfficialBinding v-if="user.roles.includes('vendor')" />
    <div class="panel-title">
      <div class="repair-tabs case-tabs">
        <button v-for="t in tabs" :key="t.key" :data-repair-filter="t.key" :aria-pressed="!alert && filter === t.key" @click="alert = ''; filter = t.key">
          <component :is="t.icon" :size="16" />{{ t.label }}<span>{{ t.count }}</span>
        </button>
      </div>
      <ElButton v-if="access.teacher" id="repair-create" type="primary" @click="editor?.show()"><Plus :size="17" />新建报修</ElButton>
      <ElButton v-if="access.admin" id="repair-roster" @click="roster = true"><Users :size="16" />维保名册</ElButton>
    </div>
    <div v-if="access.admin" class="alerts">
      <strong>派单跟进</strong>
      <button v-for="w in warnings" :key="w.key" :data-repair-alert="w.key" :aria-pressed="alert === w.key" @click="chooseAlert(w.key)">
        {{ w.name }} <b>{{ w.count }}</b>
      </button>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input id="repair-search" v-model="keyword" type="search" maxlength="100" placeholder="搜索工单、地点、报修人或维修方" /></label>
      <select id="repair-status" v-model="state" aria-label="筛选报修状态">
        <option value="">全部状态</option><option v-for="(label, key) in stateNames" :key="key" :value="key">{{ label }}</option>
      </select>
      <button class="text-link" id="repair-refresh" :disabled="loading" @click="refresh"><RefreshCw :size="15" :class="{spin: loading}"/>刷新</button>
    </div>
    <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
    <p v-else-if="loading" class="result-placeholder">正在读取工单…</p>
    <div v-else-if="!rows.length" class="empty">
      <span class="tool"><Wrench :size="26"/></span>
      <h3>{{ scope.length ? '没有匹配的工单' : access.technician ? '暂无获派工单' : '暂无报修工单' }}</h3>
      <p v-if="filter === 'overdue'">超过本环节办理时限的工单会出现在这里。</p>
      <p v-else-if="access.teacher && !scope.length">点击「新建报修」，说明故障并上传现场照片。</p>
      <p v-else-if="scope.length">试试其他关键词或状态。</p>
      <p v-else-if="access.admin">可先前往维保名册，核对可派单人员。</p>
    </div>
    <div v-else>
      <button v-for="row in rows" :key="row.id" class="repair-row case-row" :data-repair-id="row.id" @click="editor?.show(row.id)">
        <span class="tool"><Wrench :size="19"/></span>
        <span class="summary">
          <strong>{{ row.title }}</strong>
          <small>{{ row.no }}　<MapPin :size="13" /> {{ row.place }}</small>
        </span>
        <span class="names">{{ row.applicant }} · {{ row.unitName }}<small>维修方　{{ row.worker || '待安排' }}</small>
          <small v-if="access.admin && row.followup?.declined" class="late">已拒接，请重新派单</small>
          <small v-if="access.admin && row.followup?.needsReassign" class="late">授权失效，请重新派单</small>
          <small v-if="access.admin && row.followup && deliveryLabels[row.followup.delivery]" :class="{ late: deliveryIssue(row.followup) }">
            {{ deliveryLabels[row.followup.delivery] }}
          </small>
        </span>
        <span class="price">
          {{ row.amountCents ? '¥ ' + formatAmount(row.amountCents) : ['working','accepting','closed'].includes(row.state) ? '免费维修' : '—' }}
          <small v-if="row.quoteVersion">报价 V{{ row.quoteVersion }}</small>
        </span>
        <span class="state">
          <span class="tag" :class="{ amber:row.todo, neutral:!row.todo && row.state !== 'closed', rejected:row.overdue }">{{ repairLabel(row) }}</span>
          <small :class="{ late: row.overdue }">{{ row.overdue ? '已超时 · ' : '' }}{{ row.followup?.dueAt ? localTime(row.followup.dueAt) + ' 到期' : localTime(row.updatedAt) }}</small>
          <small v-if="row.followup?.count">本环节已提醒 {{ row.followup.count }} 次</small>
        </span>
        <ChevronRight class="next" :size="17"/>
      </button>
      <div class="table-footer">
        <span>共 {{ visible.length }} 项</span>
        <div class="row-actions">
          <button class="icon-link" :disabled="page === 1" aria-label="上一页" @click="page--"><ArrowLeft /></button>
          {{ page }} / {{ pages }}
          <button class="icon-link" :disabled="page === pages" aria-label="下一页" @click="page++"><ArrowRight /></button>
        </div>
      </div>
    </div>
  </section>
  <RepairDrawer ref="editor" :user="user" @changed="refresh" @claim="(scope, c) => emit('claim', scope, c)" @draft="emit('draft', $event)" />
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.alerts { display:flex; align-items:center; flex-wrap:wrap; gap:10px; padding:12px 20px; background:#f8faf9; font-size:13px; }
.alerts button { display:flex; align-items:center; gap:8px; border:1px solid var(--line); padding:7px 11px; background:white; border-radius:8px; color:var(--muted); }
.alerts button[aria-pressed=true] { border-color:var(--teal); background:#e5f7ef; color:var(--teal); }
.alerts b { color:#a55022; }
</style>

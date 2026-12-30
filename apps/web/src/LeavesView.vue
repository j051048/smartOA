<script setup lang="ts">
import { computed, ref, onMounted, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, CalendarClock, ChevronRight, ClipboardCheck, Plus, RefreshCw, Search } from '@lucide/vue'
import { useCaseList } from './use-case-list'
import { permissions, localTime, type User } from './office'
import { states, keywords, title, label, interval, workLabel, type LeaveRow } from './leaves'
import LeaveDrawer from './LeaveDrawer.vue'

const props = defineProps<{ user: User; mine: boolean; focusId?: number }>()
const emit = defineEmits<{ opened: []; changed: []; day: [date: string]; attendance: [] }>()
const teacher = permissions(props.user).teacher
const editor = ref<InstanceType<typeof LeaveDrawer>>()
const { loading, failure, filter, keyword, state, page, scope, visible, pages, rows, read } =
  useCaseList<LeaveRow>('leaves', () => props.mine, (row,text) => keywords(row).toLowerCase().includes(text.trim().toLowerCase()))
const tabs = computed(() => [
  { key: 'all', label: '全部假单', count: scope.value.length, icon: CalendarClock },
  { key: 'todo', label: '待我处理', count: scope.value.filter(x => x.todo).length, icon: ClipboardCheck },
] as const)
function refresh() { void read(); emit('changed') }
function focus(id?: number) {
  if (id && editor.value) { void editor.value.show(id); emit('opened') }
}
watch(() => props.focusId, focus)
onMounted(() => focus(props.focusId))
defineExpose({
  canLeave: () => editor.value?.canLeave() ?? true,
  sync: () => { if (!loading.value) void read(true) },
})
</script>

<template>
  <section class="panel data-panel">
    <div class="panel-title">
      <div class="case-tabs">
        <button v-for="t in tabs" :key="t.key" :data-leave-filter="t.key" :aria-pressed="filter === t.key" @click="filter = t.key">
          <component :is="t.icon" :size="16" />{{ t.label }}<span>{{ t.count }}</span>
        </button>
      </div>
      <div class="row-actions">
        <button class="text-link" @click="emit('attendance')">考勤统计与额度 <ChevronRight :size="15"/></button>
        <ElButton v-if="teacher" id="leave-create" type="primary" @click="editor?.show()"><Plus :size="17" />发起请假</ElButton>
      </div>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input id="leave-search" v-model="keyword" type="search" maxlength="100" placeholder="搜索单号、姓名、假别或日期" /></label>
      <select id="leave-status" v-model="state" aria-label="筛选请假状态">
        <option value="">全部状态</option><option v-for="(text, key) in states" :key="key" :value="key">{{ text }}</option>
      </select>
      <button class="text-link" id="leave-refresh" :disabled="loading" @click="refresh"><RefreshCw :size="15" :class="{spin: loading}"/>刷新</button>
    </div>
    <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
    <p v-else-if="loading" class="result-placeholder">正在读取请假记录…</p>
    <div v-else-if="!rows.length" class="empty">
      <span class="tool"><CalendarClock :size="26"/></span>
      <h3>{{ scope.length ? '没有匹配的假单' : '暂无请假记录' }}</h3>
      <p v-if="scope.length">可切换到全部假单或调整筛选条件。</p>
      <p v-else-if="teacher">点击「发起请假」，选择假别和时间，填写请假事由。</p>
      <p v-else>需要你审批的请假和销假会显示在这里。</p>
    </div>
    <div v-else>
      <button v-for="row in rows" :key="row.id" class="case-row" :data-leave-id="row.id" @click="editor?.show(row.id)">
        <span class="tool"><CalendarClock :size="19"/></span>
        <span class="summary">
          <strong>{{ title(row) }}</strong>
          <small>{{ row.no }} · 第 {{ row.revision }} 版</small>
        </span>
        <span class="names">{{ interval(row.start,row.end) }}
          <small>{{ workLabel(row) }} · {{ row.mine ? '审批人 ' + row.approver : row.unitName }}{{ row.proofCount ? ' · ' + row.proofCount + ' 份证明' : '' }}</small>
        </span>
        <span class="state">
          <span class="tag" :class="{ in_review:row.todo, neutral:row.state === 'withdrawn', rejected:row.state === 'returned' }">{{ label(row) }}</span>
          <small>{{ localTime(row.updatedAt) }}</small>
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
  <LeaveDrawer ref="editor" @changed="refresh" @day="emit('day',$event)" />
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.tool { color:#386fd7; background:#e9f0ff; }
@media(min-width:811px) { .case-row { grid-template-columns:auto minmax(0,1fr) minmax(0,1.6fr) auto auto; } }
@media(max-width:810px) { .names { grid-column:1 / -1; } }
</style>

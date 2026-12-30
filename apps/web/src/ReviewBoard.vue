<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, ChartNoAxesCombined, ClipboardCheck, RotateCcw } from '@lucide/vue'
import { money, type Brief } from '../../shared/approval-brief'
import { mayReview, permissions, type Claim, type User } from './office'
import { boardLabels, boardRows, boardUnits, boardView, nextReview, type BoardFilter } from './review-board'

const props = defineProps<{
  user: User; items: Claim[]; briefs: Record<number, Brief>; busy: boolean; loading: boolean
  failed: number[]; visibleIds?: number[]
}>()
const emit = defineEmits<{ filter: [ids: number[] | null]; open: [id: number]; retry: [] }>()
const department = ref('')
const filter = ref<BoardFilter>('all')
const reviewer = computed(() => props.user.enabled && permissions(props.user).reviewer)
const finance = computed(() => mayReview(props.user))
const leader = computed(() => props.user.roles.some(role => role === 'school_leader' || role === 'supervising_leader'))
const title = computed(() => finance.value ? leader.value ? '财务与领导审批看板' : '财务集中审核'
  : leader.value ? '领导审批看板' : '部门审批看板')
const rows = computed(() => boardRows(props.user, props.items, props.briefs))
const units = computed(() => boardUnits(rows.value))
const largestUnits = computed(() => units.value.slice(0, 3).map(unit => ({
  ...unit, width: Math.round(unit.cents / Math.max(units.value[0].cents, 1) * 100) + '%',
})))
const view = computed(() => boardView(rows.value, department.value, filter.value))
const focus = computed(() => nextReview(view.value.selected, props.visibleIds))
const failedCount = computed(() => {
  const ids = new Set(props.failed)
  return rows.value.filter(r => ids.has(r.claim.id) && r.tags.includes('unknown')).length
})
const filters = computed(() => {
  const keys: BoardFilter[] = ['all', 'risk', 'review']
  if (finance.value) keys.push('contract', 'receipt')
  if (leader.value || !finance.value) keys.push('budget', 'final')
  keys.push('joint', 'wait')
  if (filter.value === 'unknown' || view.value.counts('unknown')) keys.push('unknown')
  return keys.map(key => ({ key, label: boardLabels[key], count: key === 'all' ? rows.value.length : view.value.counts(key) }))
})

function reset() {
  department.value = ''
  filter.value = 'all'
}
function select(key: BoardFilter) {
  if (key === 'all') reset()
  else filter.value = key === filter.value ? 'all' : key
}
defineExpose({ reset })
watch(() => props.user.id, reset)
// A refresh can briefly empty the queue. Preserve a department filter until the user explicitly clears it.
watch(() => view.value.ids, (ids, previous) => {
  if (ids === previous || ids && previous && ids.length === previous.length && ids.every((id, i) => id === previous[i])) return
  emit('filter', ids)
})
</script>

<template>
  <section v-if="reviewer" class="review-board panel" id="review-board" :aria-label="title">
    <div class="board-head">
      <h2>
        <ClipboardCheck v-if="finance" :size="21" aria-hidden="true" />
        <ChartNoAxesCombined v-else :size="21" aria-hidden="true" />
        {{ title }}
      </h2>
      <div class="board-total">
        <span>{{ department || filter !== 'all' ? '看板所选' : '我的待审' }} {{ view.selected.length }} 笔</span>
        <strong>{{ money(view.cents) }}</strong>
      </div>
      <div class="board-tools">
        <select id="board-department" v-model="department" aria-label="按待审部门筛选" :disabled="busy">
          <option value="">全部部门（{{ units.length }}）</option>
          <option v-if="department && !units.some(unit => unit.name === department)" :value="department">
            {{ department }} · 0 笔
          </option>
          <option v-for="unit in units" :key="unit.name" :value="unit.name">
            {{ unit.name }} · {{ unit.count }} 笔 · {{ money(unit.cents) }}
          </option>
        </select>
        <button v-if="department || filter !== 'all'" id="board-reset" class="board-link" :disabled="busy" @click="reset">
          <RotateCcw :size="14" />恢复全部
        </button>
      </div>
    </div>
    <div v-if="leader && units.length > 1" class="unit-ranking" role="group" aria-label="按我的待审金额排序的前三个部门">
      <button v-for="unit in largestUnits" :key="unit.name" :disabled="busy" :title="unit.name + ' · ' + unit.count + ' 笔'"
        :aria-pressed="department === unit.name" @click="department = department === unit.name ? '' : unit.name">
        <span>{{ unit.name }}</span><strong>{{ money(unit.cents) }}</strong>
        <i aria-hidden="true"><i :style="{ width: unit.width }" /></i>
      </button>
    </div>
    <div class="board-filters" role="group" aria-label="按审批事项筛选，可再次点击取消">
      <button v-for="choice in filters" :key="choice.key" :id="'board-' + choice.key" :class="choice.key"
        :aria-pressed="filter === choice.key && !(department && choice.key === 'all')" :disabled="busy" @click="select(choice.key)">
        {{ choice.label }} <b>{{ choice.count }}</b>
      </button>
    </div>
    <div class="board-queue">
      <button v-if="focus" id="board-focus" class="board-link focus" :disabled="busy"
        :title="focus.claim.title + ' · ' + focus.claim.claimNo" @click="emit('open', focus.claim.id)">
        <span>优先查看</span><span class="focus-title">{{ focus.claim.title }}</span>
        <span class="reason" :class="{ danger: focus.tags.includes('risk') }">{{ focus.reason }}</span>
        <ArrowRight :size="15" />
      </button>
      <span v-else>{{ loading ? '正在更新待审事项…' : '当前范围暂无待审单据' }}</span>
      <span class="board-status" aria-live="polite">
        <template v-if="loading">正在更新摘要…</template>
        <template v-else-if="failedCount">
          {{ failedCount }} 笔摘要未加载
          <button id="board-retry" class="board-link" :disabled="busy" @click="emit('retry')">重试</button>
        </template>
        <template v-else-if="rows.length">同一单据可有多项提示</template>
      </span>
    </div>
  </section>
</template>

<style scoped>
.review-board { margin-bottom: 16px; padding: 17px 22px 12px; background: linear-gradient(102deg,#f0faf6,#fff 48%); min-width: 0; }
.board-head, .board-tools, .board-total, .board-link, .board-filters, .board-filters button, .board-queue, .board-status {
  display: flex; align-items: center; gap: 8px;
}
.board-head, .board-queue, .board-filters { flex-wrap: wrap; }
.board-head { gap: 12px 20px; }
.board-head h2 svg, .board-link { color: var(--teal); }
.board-head h2 { color:#123f38; }
.board-tools { margin-left: auto; max-width: 100%; }
.board-tools select {
  font: inherit; font-size: 13px; border-radius: 8px; color: inherit; border: 1px solid #d6e5df;
  background: white; padding: 6px 9px; max-width: 260px; min-width: 0; text-overflow: ellipsis;
}
.board-total, .board-queue { font-size: 13px; color: var(--muted); }
.board-total { flex-wrap: wrap; gap: 6px; }
.board-total strong { color: var(--teal); font-variant-numeric: tabular-nums; font-size: 18px; overflow-wrap: anywhere; }
.unit-ranking { display: flex; flex-wrap: wrap; gap: 8px 22px; margin-top: 10px; }
.unit-ranking button { flex: 1 1 200px; min-width: 0; display: grid; grid-template-columns: 1fr auto; gap: 5px 10px; text-align: left; color: #48615d; font-size: 13px; padding-block: 4px; }
.unit-ranking button:hover, .unit-ranking [aria-pressed=true] { color: var(--teal); font-weight: 600; }
.unit-ranking span { text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
.unit-ranking i { display: block; height: 5px; border-radius: 4px; grid-column: 1 / -1; background: #e7eeed; }
.unit-ranking i i { background: #6db5a5; }
.unit-ranking button:hover i i, .unit-ranking [aria-pressed=true] i i { background: var(--teal); }
.board-filters { margin: 14px 0 10px; }
.board-filters button {
  font-size: 13px; border-radius: 8px; padding: 7px 10px; background: #fff;
  border: 1px solid var(--line); color: #344d4b;
}
.board-filters button:hover:not(:disabled) { border-color: var(--teal); }
.board-filters b { font-size: 15px; color: var(--teal); font-variant-numeric: tabular-nums; }
.board-filters .risk b, .reason.danger { color: #b23a29; }
.board-filters .review b, .board-filters .unknown b { color: #975609; }
.board-filters [aria-pressed=true], .board-filters [aria-pressed=true] b { color: white; background: var(--teal); border-color: var(--teal); }
.board-queue { border-top: 1px solid var(--line); padding-top: 10px; justify-content:space-between; line-height: 1.6; }
.board-status { font-size: 12px; }
.board-link { font-size: 13px; font-weight: 600; white-space: nowrap; }
.board-link:hover:not(:disabled) { text-decoration: underline; }
.focus { min-width: 0; max-width: 100%; text-align: left; }
.focus-title { max-width: 32ch; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color:#233f3e; }
.reason { color: var(--muted); font-weight: 400; }
@media(max-width:800px) {
  .review-board { padding: 14px; }
  .board-tools { margin-left: 0; }
  .board-head { gap: 8px 14px; }
  .board-filters { gap: 6px; }
  .board-filters button { padding: 8px; }
  .focus { flex-wrap: wrap; gap: 4px 8px; }
  .focus-title { max-width: 100%; }
  .reason { white-space: normal; }
}
</style>

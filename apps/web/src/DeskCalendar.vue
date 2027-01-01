<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { CalendarDays, Check, ChevronLeft, ChevronRight, ListChecks, MapPin, Plus, RefreshCw } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { useBudgetRead } from './budget-read'
import {
  beijingToday, calendarRange, firstDay, inputIssue, lastDay, overlapping, scheduleFields, shiftDay, shiftMonth,
  validDate, weekday, weekdays, type Schedule, type ScheduleInput,
} from './schedule'

const props = defineProps<{ mini?: boolean; initialDate?: string; focusId?: number; createOnMount?: boolean }>()
const emit = defineEmits<{ more: [date: string]; changed: []; leave: [id: number] }>()
const today = ref(beijingToday())
const selected = ref(validDate(props.initialDate) ? props.initialDate : today.value)
const anchor = ref(selected.value)
const view = ref<'week' | 'month'>('month')
const mode = computed(() => props.mini ? 'mini' : view.value)
const range = computed(() => calendarRange(anchor.value, mode.value))
const monthLabel = computed(() => (props.mini && selected.value.slice(0, 4) === today.value.slice(0, 4)
  ? '' : selected.value.slice(0, 4) + ' 年 ') + Number(selected.value.slice(5, 7)) + ' 月')
const dayTitle = computed(() => Number(selected.value.slice(5, 7)) + ' 月 ' + Number(selected.value.slice(8)) + ' 日')
const dayName = computed(() => selected.value === today.value ? '今天' : '星期' + weekdays[weekday(selected.value)])
const { data, busy, failure, read } = useBudgetRead<Schedule[]>()
const byDay = computed(() => {
  const map = new Map<string, Schedule[]>()
  for (const item of data.value ?? []) {
    if (!map.has(item.date)) map.set(item.date, [])
    map.get(item.date)!.push(item)
  }
  return map
})
const rows = computed(() => byDay.value.get(selected.value) ?? [])
const shown = computed(() => props.mini ? rows.value.slice(0, 3) : rows.value)

function selectDay(date: string) {
  if (!validDate(date)) return
  selected.value = date
  if (!props.mini || !range.value.dates.includes(date)) anchor.value = date
}

function move(step: number) {
  const target = mode.value === 'month' ? shiftMonth(selected.value, step) : shiftDay(selected.value, step * 7)
  selected.value = target < firstDay ? firstDay : target > lastDay ? lastDay : target
  anchor.value = props.mini ? shiftDay(anchor.value, step * 7) : selected.value
  if (props.mini && anchor.value < firstDay) anchor.value = firstDay
}

const endpoint = computed(() => 'schedules?from=' + range.value.from + '&to=' + range.value.to)
function refresh() {
  today.value = beijingToday()
  return read(endpoint.value)
}

const editor = ref(false)
const current = ref<Schedule>()
const saving = ref(false)
const problem = ref('')
const locked = computed(() => current.value?.state === 'done')
const blank = (): ScheduleInput => ({ title: '', date: selected.value, start: '09:00', end: '10:00', place: '', note: '', inTodo: false })
const draft = ref<ScheduleInput>(blank())
const original = ref('')
const dirty = computed(() => editor.value && original.value !== JSON.stringify(scheduleFields(draft.value)))
let requestId = ''
let alive = true
onScopeDispose(() => { alive = false })

// An edit can move the activity beyond the currently visible calendar.
const extra = useBudgetRead<Schedule[]>()
const otherDate = computed(() => editor.value && validDate(draft.value.date) && !range.value.dates.includes(draft.value.date)
  ? draft.value.date : '')
watch(otherDate, date => { if (date) void extra.read('schedules?from=' + date + '&to=' + date) })
const clashes = computed(() => overlapping((otherDate.value ? extra.data.value : data.value) ?? [], draft.value, current.value?.id))

function edit(item?: Schedule) {
  if (saving.value) return
  if (item?.leaveId) return emit('leave', item.leaveId)
  current.value = item
  draft.value = item ? scheduleFields(item) : blank()
  // Blank and saved entries must use the same field order and whitespace normalization.
  original.value = JSON.stringify(scheduleFields(draft.value))
  requestId = item ? '' : crypto.randomUUID()
  problem.value = ''
  editor.value = true
}
async function canLeave() {
  if (saving.value) return false
  if (!dirty.value) return true
  return !!await ElMessageBox.confirm('关闭后，尚未保存的日程修改会丢失。', '放弃修改？', {
    confirmButtonText: '放弃修改', cancelButtonText: '继续编辑', type: 'warning', autofocus: false,
  }).catch(() => false)
}
async function close() {
  if (await canLeave()) editor.value = false
}

async function commit(state?: Schedule['state'] | 'cancelled') {
  const item = current.value
  if (!editor.value || saving.value || (state && !item)) return
  if (state) {
    if (dirty.value) { problem.value = '请先保存修改，或关闭后重新打开此日程。'; return }
    if (state === 'cancelled' && !await ElMessageBox.confirm('取消后将从日程和待办中移除，无法恢复。', '取消这项日程？', {
      confirmButtonText: '确认取消', cancelButtonText: '保留日程', type: 'warning',
    }).catch(() => false)) return
  } else {
    problem.value = inputIssue(draft.value)
    if (problem.value || locked.value) return
  }
  if (!alive || saving.value) return
  saving.value = true
  problem.value = ''
  const target = state ? item!.date : draft.value.date
  const url = item ? 'schedules/' + item.id + (state ? '/state' : '') : 'schedules'
  const payload = state ? { state, version: item!.version }
    : { ...scheduleFields(draft.value), ...(item ? { version: item.version } : { requestId }) }
  try {
    await request(url, payload)
    if (!alive) return
    editor.value = false
    const previous = endpoint.value
    selectDay(target)
    if (previous === endpoint.value) void refresh()
    emit('changed')
    ElMessage.success(state === 'cancelled' ? '日程已取消' : state === 'done' ? '已标记完成' : state === 'open' ? '日程已重新打开' : '日程已保存')
  } catch (err) {
    if (!alive) return
    if (err instanceof ApiError && err.status === 409) {
      editor.value = false
      ElMessage.warning('该日程已发生变化，请根据最新日程重新操作。')
      void refresh()
      emit('changed')
    } else problem.value = errorText(err)
  } finally {
    saving.value = false
  }
}

async function enter() {
  const { initialDate, focusId, createOnMount } = props
  if (validDate(initialDate)) selectDay(initialDate)
  if (createOnMount) edit()
  await refresh()
  if (!alive || !focusId || props.focusId !== focusId || !data.value) return
  const row = data.value.find(item => item.id === focusId)
  if (row) edit(row)
  else ElMessage.info('日程已取消或日期已更改，请刷新待办。')
}
onMounted(enter)
watch(endpoint, refresh)
defineExpose({ canLeave, refresh })
</script>

<template>
  <section id="desk-calendar" class="agenda" :class="[mode, { compact: mini }]" aria-label="我的日程">
    <div class="cal-board">
      <div class="cal-head">
        <h2 v-if="mini">我的日程</h2>
        <div class="cal-controls">
          <button id="calendar-prev" type="button" :disabled="range.from === firstDay && (mode !== 'month' || anchor.slice(0, 7) === '2000-01')"
            :aria-label="mode === 'month' ? '上个月' : '上一周'" @click="move(-1)"><ChevronLeft :size="17" /></button>
          <strong>{{ monthLabel }}</strong>
          <button id="calendar-next" type="button" :disabled="range.to === lastDay && (mode !== 'month' || anchor.slice(0, 7) === '2099-12')"
            :aria-label="mode === 'month' ? '下个月' : '下一周'" @click="move(1)"><ChevronRight :size="17" /></button>
          <button v-if="!mini || !range.dates.includes(today)" id="calendar-today" class="cal-today" type="button" @click="selectDay(today)">今天</button>
        </div>
        <template v-if="!mini">
          <div class="cal-view">
            <button type="button" :aria-pressed="view === 'month'" @click="view = 'month'">月</button>
            <button type="button" :aria-pressed="view === 'week'" @click="view = 'week'">周</button>
          </div>
          <button type="button" class="cal-refresh" title="刷新日程" aria-label="刷新日程" :disabled="busy" @click="refresh">
            <RefreshCw :size="16" :class="{ spin: busy }" />
          </button>
        </template>
        <button id="calendar-add" type="button" class="cal-add" title="添加日程" aria-label="添加日程" @click="edit()">
          <Plus :size="mini ? 17 : 16" /><span v-if="!mini">添加日程</span>
        </button>
      </div>
      <div class="cal-grid">
        <template v-if="mode === 'month'">
          <div v-for="label in weekdays" :key="label" class="cal-weekday">{{ label }}</div>
        </template>
        <button v-for="date in range.dates" :key="date" type="button" class="cal-day" :data-date="date"
          :disabled="!validDate(date)" :aria-pressed="selected === date" :aria-current="date === today ? 'date' : undefined"
          :aria-label="date + ' 星期' + weekdays[weekday(date)] + '，' + (byDay.get(date)?.length ?? 0) + ' 项日程'"
          :class="{ adjacent: mode === 'month' && date.slice(0, 7) !== selected.slice(0, 7) }" @click="selectDay(date)">
          <small v-if="mode !== 'month'">{{ date === today ? '今' : weekdays[weekday(date)] }}</small>
          <strong>{{ Number(date.slice(8)) }}</strong>
          <i v-if="byDay.has(date)" class="cal-dot"></i>
          <template v-if="mode === 'month' && byDay.has(date)">
            <span v-for="entry in byDay.get(date)!.slice(0, 2)" :key="entry.id" class="cal-item" :class="entry.leaveId ? 'leave' : entry.state"
              :title="entry.start + ' ' + entry.title">{{ entry.title }}</span>
            <span v-if="byDay.get(date)!.length > 2" class="cal-extra">+{{ byDay.get(date)!.length - 2 }}</span>
          </template>
        </button>
      </div>
    </div>
    <div class="cal-details" :aria-busy="busy">
      <div v-if="!mini" class="cal-heading">
        <h2>{{ dayTitle }} <span>{{ dayName }}</span></h2>
        <small v-if="!busy && !failure">{{ rows.length }} 项日程</small>
      </div>
      <div v-if="failure" class="cal-empty" role="alert">
        <p>{{ failure }}</p><button type="button" @click="refresh">重新加载</button>
      </div>
      <div v-else-if="busy" class="cal-empty" role="status">正在读取日程…</div>
      <div v-else-if="!shown.length" class="cal-empty">
        <CalendarDays :size="26" />
        <span>{{ selected === today ? '今天' : dayTitle }}暂无日程</span>
        <button type="button" @click="edit()"><Plus :size="15" />添加日程</button>
      </div>
      <button v-for="item in shown" v-else :key="item.id" type="button" class="cal-event"
        :class="item.leaveId ? 'leave' : item.state" :data-leave-id="item.leaveId"
        :data-schedule-id="item.id" @click="edit(item)">
        <span class="cal-hours">{{ item.start }}<small>{{ item.end }}</small></span>
        <span class="cal-entry">
          <strong>{{ item.title }}</strong>
          <small v-if="item.place"><MapPin :size="13" />{{ item.place }}</small>
          <small v-if="item.note && !mini">{{ item.note }}</small>
        </span>
        <span v-if="item.leaveId" class="cal-state">查看假单 <ChevronRight :size="14" /></span>
        <span v-else-if="item.state === 'done'" class="cal-state"><Check :size="14" />已完成</span>
        <span v-else-if="item.inTodo" class="cal-state todo"><ListChecks :size="15" />待办</span>
      </button>
      <button v-if="mini" id="calendar-more" type="button" @click="emit('more', selected)">
        查看全部日程{{ rows.length > shown.length ? '（' + rows.length + '）' : '' }} <ChevronRight :size="14" />
      </button>
    </div>
    <ElDrawer v-model="editor" destroy-on-close :close-on-click-modal="false" :before-close="() => close()"
      :show-close="!saving" :title="!current ? '添加日程' : locked ? '日程详情' : '编辑日程'" size="min(450px, 100%)">
      <form id="schedule-form" @submit.prevent="commit()" @input="problem = ''">
        <fieldset :disabled="saving || locked" class="cal-form">
          <label>主题<input id="schedule-title" v-model="draft.title" required maxlength="80" placeholder="例如 教研组例会" /></label>
          <label>日期<input id="schedule-date" v-model="draft.date" type="date" required :min="firstDay" :max="lastDay" /></label>
          <div class="cal-times">
            <label>开始时间<input id="schedule-start" v-model="draft.start" type="time" required /></label>
            <label>结束时间<input id="schedule-end" v-model="draft.end" type="time" required /></label>
          </div>
          <p v-if="!locked && clashes.length" class="cal-warn" role="status">
            与「{{ clashes[0].title }}」{{ clashes.length > 1 ? '等 ' + clashes.length + ' 项日程' : '' }}时间重叠，仍可保存。
          </p>
          <p v-else-if="!locked && (otherDate ? extra.failure.value : failure)" class="cal-warn">暂时无法核对时段是否重叠。</p>
          <label>地点<input id="schedule-place" v-model="draft.place" maxlength="100" placeholder="选填，例如 行政楼 302" /></label>
          <label>备注<textarea id="schedule-note" v-model="draft.note" maxlength="500" rows="4" placeholder="选填" /></label>
          <label v-if="!locked" class="cal-check"><input id="schedule-todo" v-model="draft.inTodo" type="checkbox" />加入待办</label>
        </fieldset>
        <p class="cal-hint">按北京时间记录，仅自己可见。填写地点不会预约场馆。</p>
        <p v-if="locked" class="cal-hint">已完成的日程需重新打开后才能编辑。</p>
        <p v-if="problem" id="schedule-save-error" class="cal-warn" role="alert">{{ problem }}</p>
      </form>
      <template #footer>
        <div class="cal-actions">
          <button v-if="current" id="schedule-cancel" type="button" :disabled="saving" @click="commit('cancelled')">取消日程</button>
          <ElButton v-if="!current" :disabled="saving" @click="close">返回</ElButton>
          <ElButton v-else id="schedule-state" :disabled="saving" :type="locked ? 'primary' : 'default'" @click="commit(locked ? 'open' : 'done')">
            {{ locked ? '重新打开' : '标记完成' }}
          </ElButton>
          <ElButton v-if="!locked" id="schedule-save" form="schedule-form" native-type="submit" type="primary" :loading="saving">保存</ElButton>
        </div>
      </template>
    </ElDrawer>
  </section>
</template>

<style scoped>
.agenda {
  --green: #006d60; --ink: #1b3236; --muted: #657877; --line: #e4ece9; --tint: #e5f4ee;
  display: grid; min-width: 0; gap: 20px; align-content: start; color: var(--ink); font-variant-numeric: tabular-nums;
}
.agenda.month { grid-template-columns: minmax(0, 1.8fr) minmax(280px, 1fr); }
.agenda.compact, .agenda:not(.compact) > div {
  padding: 21px 23px; background: white; border: 1px solid var(--line); border-radius: 17px; box-shadow: 0 2px 4px #1e453005;
}
.agenda.compact { display: flex; flex-direction: column; gap: 13px; }
.cal-head, .cal-controls, .cal-view, .cal-heading, .cal-actions, .cal-times, .cal-entry small, .cal-state {
  display: flex; align-items: center; gap: 8px;
}
.agenda h2 { font-size: 17px; font-weight: 650; margin-right: auto; }
.cal-head { margin-bottom: 15px; flex-wrap: wrap; }
.cal-controls strong { min-width: 56px; text-align: center; white-space: nowrap; font-size: 15px; }
.compact .cal-head { column-gap: 4px; }
.compact .cal-controls { gap: 1px; }
.compact .cal-controls strong { min-width: 46px; font-size: 14px; }
.cal-head button, .cal-empty button, #calendar-more {
  display: inline-flex; justify-content: center; gap: 5px; align-items: center; color: var(--muted);
  min-width: 28px; min-height: 28px; border-radius: 7px; font-size: 13px;
}
.cal-today, .cal-view { padding: 2px 5px; background: #f4f7f6; }
.cal-view { padding: 3px; margin-left: auto; gap: 0; border-radius: 8px; }
.cal-view button { width: 36px; min-height: 26px; }
.cal-view button[aria-pressed="true"] { background: #fff; box-shadow: 0 1px 3px #153a3422; color: var(--green); font-weight: bold; }
.cal-head button:hover:enabled, .cal-day:hover:enabled, .cal-head .cal-add { color: var(--green); background: var(--tint); }
.agenda:not(.compact) .cal-add { background: var(--green); color: white; min-height: 33px; padding: 0 11px; }
.agenda:not(.compact) .cal-add:hover { background: #075b52; color: white; }
.cal-board, .cal-details { min-width: 0; container-type: inline-size; }
.cal-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
.cal-day {
  position: relative; padding: 8px 0 12px; border-radius: 10px; display: flex; align-items: center;
  flex-direction: column; gap: 5px; min-height: 59px; transition: background .14s, color .14s;
}
.cal-day small, .cal-weekday { color: var(--muted); font-size: 12px; }
.cal-day strong { font-size: 14px; font-weight: 600; }
.cal-dot { width: 4px; height: 4px; border-radius: 50%; background: var(--green); position: absolute; bottom: 6px; }
.cal-day[aria-current="date"] { background: var(--tint); color: var(--green); }
.cal-day[aria-pressed="true"], .cal-day[aria-pressed="true"]:hover:enabled { background: var(--green); color: white; }
.cal-day[aria-pressed="true"] small { color: white; }
.cal-day[aria-pressed="true"] .cal-dot { background: white; }
.cal-weekday { text-align: center; padding: 6px 0 9px; }
.month .cal-day { align-items: stretch; text-align: left; gap: 3px; padding: 7px; border: 1px solid var(--line); min-height: 101px; }
.month .cal-day.adjacent { color: #899694; background: #f8fafa; }
.month .cal-dot { display: none; }
.cal-item { text-overflow: ellipsis; overflow: hidden; white-space: nowrap; font-size: 12px; padding: 3px 5px; color: #075c51; background: #e5f4ee; border-radius: 4px; }
.cal-item.done { background: #f0f3f2; color: var(--muted); text-decoration: line-through; }
.cal-extra { font-size: 11px; padding-left: 3px; }
.cal-details { display: flex; flex-direction: column; }
.compact .cal-details { flex: 1; }
.cal-heading { padding-bottom: 15px; border-bottom: 1px solid var(--line); margin-bottom: 5px; }
.cal-heading span, .cal-heading small, .cal-entry small, .cal-state, .cal-hours small { font-size: 12px; color: var(--muted); font-weight: 400; }
.cal-empty { min-height: 170px; flex: 1; display: grid; justify-items: center; align-content: center; gap: 9px; font-size: 13px; color: var(--muted); }
.cal-empty button { color: var(--green); }
.cal-empty svg { color: #549386; }
.month .cal-empty { flex: 0; min-height: 320px; }
#calendar-more { margin: auto auto 0; padding-top: 10px; }
#calendar-more:hover, .cal-event:hover { color: var(--green); }
.cal-event { display: flex; align-items: flex-start; width: 100%; padding: 11px 0; gap: 12px; text-align: left; }
.cal-event + .cal-event { border-top: 1px solid #eff3f2; }
.compact .cal-event + .cal-event { border: none; }
.compact .cal-event { padding: 10px 0; }
.cal-hours { display: grid; gap: 5px; font-size: 13px; min-width: 42px; line-height: 19px; }
.cal-entry { display: grid; gap: 5px; padding-left: 13px; border-left: 3px solid #119c81; min-width: 0; flex: 1; line-height: 19px; overflow-wrap: anywhere; }
.cal-entry strong { font-weight: 600; }
.cal-entry small { gap: 4px; white-space: pre-wrap; }
.cal-state { gap: 4px; white-space: nowrap; line-height: 19px; }
.cal-state.todo { color: var(--green); }
.cal-item.leave { color:#295fb2; background:#e9f1ff; }
.cal-event.leave .cal-entry { border-color:#6088e8; }
.cal-event.leave .cal-state { color:#295fb2; }
.cal-event:has(.todo) .cal-entry { border-color: #6088e8; }
.cal-event.done .cal-entry { border-color: #bdcbc7; color: var(--muted); }
.cal-event.done strong { text-decoration: line-through; }
.compact .cal-entry strong, .compact .cal-entry small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
.compact .cal-entry svg { margin: 0 3px -2px 0; }
.compact .cal-entry { grid-template-columns: minmax(0, 1fr); }
.cal-form { display: grid; border: 0; gap: 16px; min-width: 0; }
.cal-form label { display: grid; gap: 7px; font-weight: 600; min-width: 0; }
.cal-form input:not([type=checkbox]), .cal-form textarea {
  color: #1b3236; font: inherit; font-weight: normal; background: #fff; border-radius: 9px;
  width: 100%; min-width: 0; min-height: 41px; padding: 9px 12px; border: 1px solid #cfddda;
}
.cal-form :is(input,textarea):focus { outline: 2px solid #19968340; border-color: #087769; }
.cal-form textarea { resize: vertical; }
.cal-times { gap: 12px; }
.cal-times label { flex: 1; }
.cal-form label.cal-check { display: flex; align-items: center; font-weight: normal; cursor: pointer; }
.cal-check input { margin: 0; width: 16px; height: 16px; accent-color: #006d60; }
.cal-hint, .cal-warn { font-size: 13px; margin-top: 12px; overflow-wrap: anywhere; }
.cal-warn { color: #9d4d05; background: #fff5e6; border-radius: 7px; padding: 8px 11px; }
.cal-form .cal-warn { margin: 0; }
.cal-actions { justify-content: flex-end; gap: 0; }
#schedule-cancel { color: #b54131; margin-right: auto; min-height: 34px; }
@container (max-width: 550px) {
  .month .cal-day { text-align: center; min-height: 49px; padding: 10px 0 14px; justify-content: center; }
  .month .cal-dot { display: block; align-self: center; }
  .cal-item, .cal-extra { display: none; }
}
@container (max-width: 420px) {
  .agenda:not(.compact) .cal-head { column-gap: 4px; }
  .agenda:not(.compact) .cal-controls { gap: 2px; }
  .agenda:not(.compact) .cal-add { width: 100%; order: 2; }
  .compact .cal-state { font-size: 12px; }
  .cal-event { gap: 7px; }
  .cal-entry { padding-left: 9px; }
}
@media (max-width: 1080px) {
  .agenda.month { grid-template-columns: minmax(0, 1fr); }
  .month .cal-empty { min-height: 135px; }
}
@media (max-width: 640px) {
  .agenda.compact, .agenda:not(.compact) > div { padding: 16px; }
  .agenda { gap: 13px; }
}
</style>

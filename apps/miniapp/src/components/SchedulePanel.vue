<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { errorText, listSchedules } from '@/api'
import { addDays, chinaDay, dayLabel, maxDay, minDay, week, type Schedule } from '@/workbench'
import { openCalendar, openLeave, openSchedule } from '@/routing'

const props = defineProps<{ day: string; compact?: boolean }>()
const selected = ref(props.day)
const start = ref(props.day)
const today = ref(chinaDay())
const days = computed(() => week(start.value))
const records = ref<Schedule[]>([])
const list = computed(() => records.value.filter(item => item.date === selected.value))
const dates = computed(() => days.value.map(date => ({ date, name: date === today.value ? '今' : dayLabel(date), day: date.slice(-2), dot: records.value.some(row => row.date === date) })))
const shown = computed(() => props.compact ? list.value.slice(0, 3) : list.value)
const busy = ref(true)
const error = ref('')
let sequence = 0

async function refresh() {
  const id = ++sequence
  busy.value = true
  error.value = ''
  records.value = []
  today.value = chinaDay()
  try {
    const data = await listSchedules(days.value[0], days.value[6])
    if (id === sequence) records.value = data
  } catch (e) {
    if (id === sequence) error.value = errorText(e)
  } finally {
    if (id === sequence) busy.value = false
  }
}
function jump(date: string) {
  selected.value = date
  start.value = date
  return refresh()
}
watch(() => props.day, day => { void jump(day) }, { immediate: true })
defineExpose({ refresh, jump })
</script>
<template>
  <view class="card schedule-panel">
    <view class="between bar">
      <view class="heading">{{ compact ? '我的日程' : '个人日程' }}</view>
      <view class="row">
        <button v-if="selected !== today" class="back" @tap="jump(today)" hover-class="pressed">今天</button>
        <button class="turn" aria-label="前七天" :disabled="days[0] === minDay" @tap="jump(addDays(days[0], -7))">‹</button>
        <picker mode="date" :value="selected" :start="minDay" :end="maxDay" @change="jump($event.detail.value)">
          <view class="month">{{ selected.slice(0, 4) }} 年 {{ Number(selected.slice(5, 7)) }} 月</view>
        </picker>
        <button class="turn" aria-label="后七天" :disabled="days[6] === maxDay" @tap="jump(addDays(days[0], 7))">›</button>
      </view>
    </view>
    <view class="between week">
      <button class="day" :class="{ current: d.date === selected }" v-for="d in dates" :key="d.date"
        :aria-label="d.date" :data-date="d.date" hover-class="pressed" @tap="selected = d.date">
        <view class="weekday">{{ d.name }}</view>
        <view class="number">{{ d.day }}</view>
        <view class="mark" :class="{ filled: d.dot }" />
      </button>
    </view>
    <view class="between details">
      <text>{{ selected.slice(5).replace('-', ' 月 ') }} 日 · 星期{{ dayLabel(selected) }}</text>
      <button :id="compact ? 'desk-new' : 'schedule-add'" class="link" @tap="openSchedule(selected)" hover-class="pressed">＋ 添加日程</button>
    </view>
    <view v-if="error" class="error">{{ error }}<button class="link" @tap="refresh">重试</button></view>
    <view v-else-if="busy || !list.length" class="hint empty">{{ busy ? '正在读取日程…' : '这天还没有日程' }}</view>
    <button v-for="row in shown" :key="row.id" class="row schedule-entry" hover-class="pressed" :data-schedule-id="row.id" :data-leave-id="row.leaveId || undefined"
      @tap="row.leaveId ? openLeave(row.leaveId) : openSchedule(row.date, row.id)">
      <view class="time">{{ row.start }}<view class="sub">{{ row.end }}</view></view>
      <view class="info" :class="{ task: row.inTodo, done: row.state === 'done', leave: !!row.leaveId }">
        <view class="subject">{{ row.title }}</view>
        <view class="sub">{{ row.leaveId ? '请假记录 · 查看详情' : row.state === 'done' ? '已完成' : row.inTodo ? '待办' : '个人日程' }}{{ row.place ? ' · ' + row.place : '' }}</view>
      </view>
      <view class="chevron" />
    </button>
    <button v-if="compact" id="desk-calendar" class="more" hover-class="pressed" @tap="openCalendar(selected)">查看全部日程 ›</button>
  </view>
</template>
<style scoped>
.heading { flex-shrink: 0; font-size: 30rpx; }
.month, .back { padding: 8rpx 6rpx; font-weight: 600; font-size: 24rpx; }
.back { color: var(--brand); }
.turn { font-size: 40rpx; width: 62rpx; text-align: center; color: #496866; }
.week { margin-top: 14rpx; }
.day { width: 13.1%; text-align: center; border-radius: 20rpx; padding: 14rpx 0 9rpx; }
.weekday { font-size: 23rpx; opacity: .8; }
.number { margin: 2rpx 0; font-weight: 650; }
.mark { width: 8rpx; height: 8rpx; margin: auto; border-radius: 50%; }
.current { background: var(--brand); color: white; }
.filled { background: var(--brand); }
.current .filled { background: #b4fbe6; }
.details { padding: 20rpx 0; margin-top: 24rpx; border-top: 1px solid var(--line); color: var(--muted); font-size: 25rpx; }
.details .link { font-size: 26rpx; padding: 8rpx 0; }
.empty { padding: 44rpx 0 52rpx; }
.schedule-entry { text-align: left; width: 100%; padding: 14rpx 0; }
.time { width: 98rpx; font-size: 25rpx; font-weight: 600; }
.sub { font-weight: 400; font-size: 23rpx; color: var(--muted); }
.info { text-align: left; flex: 1; min-width: 0; border-left: 6rpx solid #26ae91; padding: 0 20rpx; }
.info.task { border-color: #729cf2; }
.info.done { border-color: #c5cecb; color: var(--muted); }
.info.leave { border-color: #9471d3; }
.subject, .sub { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.subject { font-size: 27rpx; font-weight: 600; }
.chevron { border-width: 2rpx 2rpx 0 0; color: #91a29f; margin-right: 6rpx; }
.more { text-align: center; color: var(--brand); margin-top: 22rpx; width: 100%; font-size: 25rpx; border-radius: 0; border-top: 1px solid var(--line); padding-top: 18rpx; }
</style>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { errorText, ownAttendance } from '@/api'
import { attendanceSummary, workingTime } from '@/leaves'
import { chinaDay } from '@/workbench'
import type { AttendanceEntry } from '../../../shared/leave-attendance'

const props = defineProps<{ revision: number }>()
const expanded = ref(false)
const month = ref(chinaDay().slice(0,7))
const wholeYear = ref(false)
const period = computed(() => wholeYear.value ? month.value.slice(0,4) : month.value)
const rows = ref<AttendanceEntry[]>([])
const total = computed(() => attendanceSummary(rows.value))
const error = ref('')
const busy = ref(false)
function selectMonth(value: string) {
  if (!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(value)) return
  month.value = value
  wholeYear.value = false
}
// #ifdef H5
import { h } from 'vue'
const MonthInput = () => h('input', {
  type: 'month', id: 'leave-month', 'aria-label': '考勤月份', value: month.value, min: '2000-01', max: '2099-12',
  style: 'display:block; border:none; font:inherit; color:inherit; width:100%; background:transparent; padding:0;',
  onInput: (e: Event) => selectMonth((e.target as HTMLInputElement).value),
})
// #endif
let generation = 0
async function refresh() {
  const current = ++generation
  busy.value = true
  error.value = ''
  rows.value = []
  try {
    const [y,m] = month.value.split('-').map(Number)
    const result = await ownAttendance(y,wholeYear.value ? 0 : m)
    if (generation === current) rows.value = result.entries
  } catch (e) {
    if (generation === current) error.value = errorText(e)
  } finally {
    if (generation === current) busy.value = false
  }
}
watch(() => [period.value, props.revision], () => { if (props.revision) void refresh() }, { immediate: true })
onUnmounted(() => { generation++ })
</script>

<template>
  <view id="leave-attendance" class="card attendance">
    <button id="leave-stats-toggle" class="between toggle" @tap="expanded = !expanded" hover-class="pressed">
      <text class="heading">我的考勤</text>
      <text class="link">{{ expanded ? '收起 ︿' : '假期额度 ﹀' }}</text>
    </button>
    <view v-if="expanded" class="row controls">
      <view class="month">
        <!-- #ifdef H5 -->
        <MonthInput />
        <!-- #endif -->
        <!-- #ifdef MP-WEIXIN -->
        <picker id="leave-month" mode="date" fields="month" :value="month" start="2000-01" end="2099-12" @change="selectMonth($event.detail.value)">
          <view class="between">{{ month }}<view class="chevron" /></view>
        </picker>
        <!-- #endif -->
      </view>
      <button id="leave-year" class="year" :class="{ selected: wholeYear }" @tap="wholeYear = !wholeYear">全年</button>
    </view>
    <view v-if="busy" class="hint caption">正在核对考勤…</view>
    <view v-else-if="error" class="error">{{ error }} <button class="link" @tap="refresh">重试</button></view>
    <view v-else id="leave-stats-results" :data-month="period">
      <view class="hint caption">{{ period }} · 获批 {{ total.count }} 笔 · 计假 {{ workingTime(total.used) }}</view>
      <view v-if="total.overdue || total.closing" class="hint caption">
        到期待销假 {{ total.overdue }} 笔 · 销假待确认 {{ total.closing }} 笔
      </view>
      <template v-if="expanded">
        <view class="row stats">
          <view class="cell">待批占用<view>{{ workingTime(total.held) }}</view></view>
          <view class="cell">其中已销假<view>{{ workingTime(total.closed) }}</view></view>
        </view>
        <view class="between labels">
          <text>假别与所选时段用量</text><text>{{ month.slice(0,4) }} 年额度</text>
        </view>
        <view v-for="row in rows" :key="row.kind" :id="'leave-stats-' + row.kind" class="ledger">
          <view class="between">
            <text class="kind">{{ row.kind }}</text>
            <text class="available">{{ row.remainingMinutes === null ? '未设上限' : '可用 ' + workingTime(row.remainingMinutes) }}</text>
          </view>
          <view class="hint">已批 {{ workingTime(row.usedMinutes) }} · 待批 {{ workingTime(row.heldMinutes) }}</view>
          <view v-if="row.limitMinutes !== null" class="hint">
            全年共 {{ workingTime(row.limitMinutes) }} · 已用 {{ workingTime(row.annualUsedMinutes) }} · 占用 {{ workingTime(row.annualHeldMinutes) }}
          </view>
        </view>
        <view class="hint caption">仅统计请假。已批含已销假，提前返岗在确认销假后调整额度。</view>
      </template>
    </view>
  </view>
</template>

<style scoped>
.attendance { margin-top: 22rpx; padding: 22rpx 26rpx; }
.toggle { width: 100%; text-align: left; }
.caption { margin-top: 8rpx; }
.controls, .stats { margin-top: 22rpx; gap: 14rpx; }
.month, .year { background: #f3f6f8; padding: 14rpx 22rpx; border-radius: 14rpx; }
.month, .cell { flex: 1; min-width: 0; }
.year { text-align: center; min-width: 130rpx; }
.selected { color: var(--brand); background: var(--mist); }
.cell { background: #f1f8f6; font-size: 25rpx; padding: 16rpx; border-radius: 16rpx; }
.cell view, .kind, .available { font-weight: 650; color: var(--brand); }
.cell view { font-size: 30rpx; }
.labels { font-size: 25rpx; color: var(--muted); margin-top: 20rpx; padding: 10rpx 0; }
.ledger { padding: 14rpx 0; border-top: 1px solid var(--line); }
.ledger .between { gap: 12rpx; flex-wrap: wrap; }
.kind { color: var(--ink); }
</style>

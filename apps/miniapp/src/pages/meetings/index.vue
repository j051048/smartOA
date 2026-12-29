<script setup lang="ts">
import { computed, ref } from 'vue'
import { onHide, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { errorText, listMeetings, requireUser } from '@/api'
import { viewMeeting } from '@/routing'
import { filters, filterMeetings, attendanceLabel, nextPhaseDelay, period, type MeetingRow, type MeetingFilter } from '@/meetings'

const meetings = ref<MeetingRow[]>([])
const search = ref('')
const filter = ref<MeetingFilter>('all')
const results = computed(() => filterMeetings(meetings.value, filter.value, search.value))
const busy = ref(false)
const error = ref('')
let timer: ReturnType<typeof setTimeout>
let version = 0

function stop() {
  version++
  clearTimeout(timer)
}
async function refresh() {
  if (!requireUser()) return
  stop()
  const request = version
  error.value = ''
  busy.value = true
  try {
    const rows = await listMeetings()
    if (request !== version) return
    meetings.value = rows
    const next = rows.reduce((soon, row) => Math.min(soon, nextPhaseDelay(row) ?? Infinity), Infinity)
    if (Number.isFinite(next)) timer = setTimeout(refresh, next)
  } catch (e) {
    if (request !== version) return
    meetings.value = []
    error.value = errorText(e)
  } finally { if (request === version) busy.value = false }
}
onShow(refresh)
onHide(stop)
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view class="row search"><input id="meeting-search" v-model="search" maxlength="100" placeholder="搜索会议、编号、地点或发布人" confirm-type="search" /></view>
    <view class="row tabs">
      <button v-for="item in filters" :key="item.key" :id="'meeting-filter-' + item.key"
        :class="{ active: filter === item.key }" hover-class="pressed" @tap="filter = item.key">{{ item.label }}</button>
    </view>
    <view class="between tools">
      <text class="hint">{{ busy ? '正在更新…' : '共 ' + results.length + ' 场 · 北京时间' }}</text>
      <button class="link" hover-class="pressed" :disabled="busy" @tap="refresh">刷新</button>
    </view>
    <view v-if="error" class="card error">{{ error }}</view>
    <view v-else-if="!results.length && !busy" class="card empty">
      <view class="heading">{{ meetings.length ? '没有匹配的会议' : '暂无会议安排' }}</view>
      <view class="hint">{{ meetings.length ? '请调整筛选条件或搜索词。' : '收到参会邀请后，可在这里查看时间和地点。' }}</view>
    </view>
    <button v-for="row in results" :key="row.id" class="card meeting-item" :data-meeting-id="row.id"
      hover-class="pressed" @tap="viewMeeting(row.id)">
      <view class="between head">
        <view class="row address"><image src="/static/desk-meet.png" />{{ row.no }}</view>
        <text class="state" :class="row.status">{{ attendanceLabel(row) }}</text>
      </view>
      <view class="heading wrap">{{ row.title }}</view>
      <view class="hint">{{ period(row.start, row.end) }}</view>
      <view class="place wrap">{{ row.place }}</view>
      <view class="between foot">
        <text class="address">{{ row.unitName }} · {{ row.publisher }}</text>
        <text class="link">{{ row.phase === 'open' && row.status === 'pending' ? '去签到' : '查看详情' }} ›</text>
      </view>
    </button>
  </view>
</template>

<style scoped>
.search { background: white; border-radius: 20rpx; padding: 0 24rpx; }
.search input { flex: 1; min-width: 0; height: 88rpx; }
.tabs { margin-top: 22rpx; }
.tabs button { flex: 1; color: var(--muted); font-size: 27rpx; padding: 14rpx 0; text-align: center; border-radius: 16rpx; }
.tabs .active { background: var(--brand); color: white; font-weight: 600; }
.tools { padding: 0 8rpx; }
.tools button { padding: 20rpx 0 20rpx 24rpx; }
.meeting-item { width: 100%; text-align: left; }
.head { margin-bottom: 16rpx; }
.head image { width: 36rpx; height: 36rpx; margin-right: 12rpx; }
.state.pending { color: #6448af; background: #f0ecff; }
.state.present { background: var(--mist); color: var(--brand); }
.state.late, .state.absent { color: #974519; background: #fff0df; }
.heading { margin-bottom: 12rpx; }
.place { margin-top: 6rpx; font-size: 27rpx; }
.foot { border-top: 1px solid var(--line); margin-top: 20rpx; padding-top: 18rpx; gap: 16rpx; }
.foot .link { flex-shrink: 0; }
</style>

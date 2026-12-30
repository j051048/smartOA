<script setup lang="ts">
import { computed, ref } from 'vue'
import { onShow, onPullDownRefresh } from '@dcloudio/uni-app'
import { currentUser, errorText, listLeaves, requireUser } from '@/api'
import { duration, leaveLabel, leaveMatches, leaveReviewer, leaveStages, rangeLabel, workingTime, type LeaveRow } from '@/leaves'
import { openLeave } from '@/routing'
import LeaveAttendance from '@/components/LeaveAttendance.vue'

const teacher = currentUser()?.roles.includes('teacher')
const reviewer = leaveReviewer(currentUser()?.roles ?? [])
const revision = ref(0)
const rows = ref<LeaveRow[]>([])
const busy = ref(false)
const error = ref('')
const query = ref('')
type Mode = 'all' | 'todo' | 'mine' | 'closed'
const mode = ref<Mode>('all')
function matches(row: LeaveRow, filter: Mode) {
  return filter === 'all' || (filter === 'closed' ? row.state === 'closed' : row[filter])
}
const tabs = computed(() => {
  const items: { key: Mode; name: string }[] = [{ key: 'all', name: '全部' }, { key: 'todo', name: '待处理' }]
  if (teacher && reviewer) items.push({ key: 'mine', name: '我的' })
  items.push({ key: 'closed', name: '已销假' })
  return items.map(tab => ({ ...tab, count: rows.value.filter(row => matches(row, tab.key)).length }))
})
const visible = computed(() => rows.value.filter(row => matches(row, mode.value) && leaveMatches(row, query.value)))
let generation = 0
async function refresh() {
  if (!requireUser()) return
  const id = ++generation
  rows.value = []
  error.value = ''
  if (!teacher && !reviewer) { error.value = '当前账号没有请假权限。'; return }
  revision.value++
  busy.value = true
  try {
    const list = await listLeaves()
    if (generation === id) rows.value = list
  } catch (e) {
    if (generation === id) error.value = errorText(e)
  } finally {
    if (generation === id) busy.value = false
  }
}
onShow(refresh)
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view class="header">
      <view class="between">
        <view class="row heading"><image src="/static/desk-clock.png" />{{ teacher ? '请假与销假' : '请假审批' }}</view>
        <navigator v-if="teacher" id="leave-create" class="launch" url="/pages/leave/index?new=1" hover-class="pressed">＋ 发起请假</navigator>
        <button v-else class="link" :disabled="busy" @tap="refresh">刷新</button>
      </view>
      <view class="modes">
        <button v-for="tab in tabs" :key="tab.key" :id="'leaves-' + tab.key" :class="{ active: mode === tab.key }" hover-class="pressed" @tap="mode = tab.key">
          {{ tab.name }} <text>{{ tab.count }}</text>
        </button>
      </view>
    </view>
    <LeaveAttendance v-if="teacher" :revision="revision" />
    <view class="row search">
      <image src="/static/desk-search.png" />
      <input id="leave-search" v-model="query" maxlength="120" placeholder="搜索单号、假别、姓名或日期" confirm-type="search" />
      <button v-if="query" class="link" @tap="query = ''">清空</button>
    </view>
    <view v-if="busy" class="empty hint">正在更新请假记录…</view>
    <view v-else-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="refresh">重新加载</button>
    </view>
    <view v-else-if="!visible.length" class="card empty">
      <view class="heading">{{ query ? '没有匹配的申请' : mode === 'todo' ? '暂无待处理事项' : '暂无请假记录' }}</view>
      <view v-if="!rows.length" class="hint">{{ teacher ? '发起请假后，可在此查看审批进度和办理销假。' : '需要你办理的申请会显示在这里。' }}</view>
      <button v-else class="link actions" @tap="mode = 'all'; query = ''">查看全部</button>
    </view>
    <button v-for="item in visible" :key="item.id" class="card ticket" :data-leave-id="item.id" hover-class="pressed" @tap="openLeave(item.id)">
      <view class="between">
        <text class="heading wrap">{{ item.applicant }} · {{ item.kind }}</text>
        <text class="state" :class="{ archived: item.state === 'closed', rejected: item.state === 'returned' || item.todo }">{{ leaveLabel(item) }}</text>
      </view>
      <view class="row">
        <view class="summary">
          <view>{{ rangeLabel(item, true) }}</view>
          <view class="address">{{ item.unitName }} · {{ item.workMinutes == null ? duration(item.minutes) : '计假 ' + workingTime(item.workMinutes) }}</view>
          <view v-if="item.state === 'pending'" class="hint wrap">{{ leaveStages[item.stage] || '审批人' }} · {{ item.approver }}</view>
        </view>
        <view class="chevron" />
      </view>
      <view class="between foot hint"><text>{{ item.no }}</text><text>第 {{ item.revision }} 版</text></view>
    </button>
  </view>
</template>
<style scoped>
@import '../../components/request-list.css';
.header { background: linear-gradient(120deg, #e6f2ff, #e9eefc); }
.header image { filter: hue-rotate(-28deg); }
</style>

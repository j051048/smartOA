<script setup lang="ts">
import { computed, ref } from 'vue'
import { onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { errorText, getFoodBoard, requireUser } from '@/api'
import { getModules } from '@/school-modules'
import { preset } from '../../../../shared/school-modules'
import { localTime } from '@/office'
import { openFood } from '@/routing'
import { foodFilter, inspectionHalls, type FoodFilter } from '@/food'
import { foodRoles } from '../../../../shared/food-forms'
import { foodKinds, foodStates, type FoodBoard } from '../../../../shared/food'

const board = ref<FoodBoard>()
const modules = ref(preset(0, false))
const busy = ref(false)
const error = ref('')
const selected = ref(0)
const query = ref('')
const mode = ref<FoodFilter>('all')
const halls = computed(() => (board.value?.halls ?? []).filter(h => !selected.value || h.id === selected.value))
const canInspect = computed(() => inspectionHalls(halls.value).length > 0)
const roles = computed(() => {
  const names = new Set<string>()
  for (const hall of halls.value) for (const key of hall.roles) if (foodRoles[key]) names.add(foodRoles[key])
  return [...names].join(' · ') || '校内职工'
})
const rows = computed(() => (board.value?.rows ?? []).filter(r => !selected.value || r.hallId === selected.value))
const totals = computed(() => halls.value.reduce((sum, hall) => ({
  inspections: sum.inspections + hall.stats.inspections,
  issues: sum.issues + hall.stats.issues,
  closed: sum.closed + hall.stats.closed,
  pending: sum.pending + hall.stats.pending,
  overdue: sum.overdue + hall.stats.overdue,
}), { inspections: 0, issues: 0, closed: 0, pending: 0, overdue: 0 }))
const tabs: {key: FoodFilter; name: string}[] = [
  { key: 'all', name: '全部' }, { key: 'todo', name: '待我处理' }, { key: 'mine', name: '我提交的' },
  { key: 'overdue', name: '已超时' }, { key: 'done', name: '已完成' },
]
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return rows.value.filter(r => foodFilter(r, mode.value) && (!term ||
    [r.no, r.hall, r.category, r.title, r.worker, foodStates[r.state], foodKinds[r.kind]].some(s => s?.toLowerCase().includes(term))))
})
function reset() {
  query.value = ''
  mode.value = 'all'
  selected.value = 0
}
let generation = 0
async function refresh() {
  if (!requireUser()) return
  const id = ++generation
  busy.value = true
  error.value = ''
  try {
    const [result, config] = await Promise.all([getFoodBoard(), getModules()])
    if (id !== generation) return
    modules.value = config
    board.value = result
    if (!result.halls.some(h => h.id === selected.value)) selected.value = 0
  } catch (e) {
    if (id === generation) {
      board.value = undefined
      error.value = errorText(e)
    }
  } finally {
    if (id === generation) busy.value = false
  }
}
onShow(refresh)
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view v-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="refresh">重新读取</button>
    </view>
    <view v-else-if="!board" class="empty hint">正在更新食堂公示…</view>
    <template v-else>
      <view class="hero row">
        <image src="/static/desk-he.png" mode="aspectFit" />
        <view class="summary">
          <view class="heading">众小合 · {{ roles }}</view>
          <view v-if="busy || !modules.food" class="address">可查看食堂公示，继续处理已有事项。</view>
          <view v-else class="address">{{ canInspect ? '自查食堂、核实反馈，跟进整改进度。' : '查看食堂公示，反馈问题，跟进处理进度。' }}</view>
        </view>
      </view>
      <view v-if="modules.food && !busy" class="row shortcuts">
        <navigator id="food-feedback" class="launch" :url="'/pages/food-create/index?kind=feedback&hall=' + selected" hover-class="pressed">提交反馈</navigator>
        <navigator v-if="canInspect" id="food-inspection" class="launch check" :url="'/pages/food-create/index?kind=inspection&hall=' + selected" hover-class="pressed">食堂自查</navigator>
        <navigator v-if="modules.meals" id="food-meals" class="launch check" :url="'/pages/meals/index?hall=' + selected" hover-class="pressed">陪餐管理</navigator>
      </view>
      <view v-else-if="!busy" class="hint shortcuts">{{ modules.version ? '学校已暂停新增食安事项。' : '未能读取学校设置，暂时无法新增事项，请下拉刷新。' }}</view>
      <view class="card" id="food-stats">
        <view class="between">
          <view class="heading">今日公示</view>
          <text class="address">{{ board.today }}</text>
        </view>
        <view class="row halls">
          <button :class="{ chosen: !selected }" @tap="selected = 0">全部食堂</button>
          <button v-for="hall in board.halls" :key="hall.id" :id="'food-site-' + hall.id"
            :class="{ chosen: selected === hall.id }" @tap="selected = hall.id">{{ hall.name }}</button>
        </view>
        <view class="bulletin">
          <view v-for="hall in halls" :key="hall.id" class="wrap"><text>{{ hall.name }}</text>　{{ hall.bulletin || '今日暂无公示' }}</view>
        </view>
        <view class="between counts">
          <text class="address">累计统计</text>
          <text v-if="totals.overdue" class="attention">其中 {{ totals.overdue }} 项已超时</text>
        </view>
        <view class="metrics">
          <view><text>{{ totals.inspections }}</text>自查</view>
          <view><text>{{ totals.issues }}</text>问题</view>
          <view><text>{{ totals.pending }}</text>处理中</view>
          <view><text>{{ totals.closed }}</text>已办结</view>
        </view>
      </view>
      <view class="between sub">
        <view class="heading">食安事项 · {{ visible.length }}</view>
        <button class="link" :disabled="busy" @tap="refresh">{{ busy ? '更新中…' : '刷新' }}</button>
      </view>
      <view class="modes">
        <button v-for="tab in tabs" :key="tab.key" :id="'food-tab-' + tab.key" :class="{ active: mode === tab.key }" @tap="mode = tab.key">{{ tab.name }}</button>
      </view>
      <view class="row search">
        <image src="/static/desk-search.png" />
        <input id="food-search" v-model="query" maxlength="80" placeholder="搜索编号、食堂、类别或进度" confirm-type="search" />
        <button v-if="query" class="link" @tap="query = ''">清空</button>
      </view>
      <view v-if="!visible.length" class="card empty">
        <view class="heading">{{ board.rows.length ? '没有匹配的记录' : '暂无食安记录' }}</view>
        <button v-if="board.rows.length" class="link actions" @tap="reset">清除筛选</button>
        <view v-else-if="modules.food && !busy" class="hint">提交反馈后，可以在这里查看进度和回复。</view>
      </view>
      <button v-for="item in visible" :key="item.id" :data-food-id="item.id" class="card ticket" hover-class="pressed" @tap="openFood(item.id)">
        <view class="row">
          <image class="avatar" src="/static/desk-he.png" mode="aspectFit" />
          <view class="summary">
            <view class="heading wrap">{{ item.title }}</view>
            <view class="address">{{ item.hall }} · {{ item.no }}</view>
          </view>
          <text class="state" :class="{ rejected: item.overdue, archived: item.todo && !item.overdue }">{{ item.overdue ? '超时 · ' : '' }}{{ foodStates[item.state] }}</text>
          <view class="chevron" />
        </view>
        <view class="between foot">
          <text class="address">{{ item.dueAt ? '截止 ' + localTime(item.dueAt).slice(5) : '更新 ' + localTime(item.updatedAt).slice(5) }}</text>
          <text class="address" v-if="item.reminders">已提醒 {{ item.reminders }} 次</text>
          <text class="link" v-if="item.todo">待我处理</text>
        </view>
      </button>
    </template>
  </view>
</template>

<style scoped>
@import '../../components/request-list.css';
.hero { background: linear-gradient(115deg,#d9f4e5,#eef9de); padding: 24rpx 20rpx; border-radius: 26rpx; color: #15533f; }
.hero image { width: 125rpx; height: 125rpx; margin-right: 18rpx; }
.hero .address { color: #416d58; }
.shortcuts { margin: 20rpx 0 26rpx; gap: 16rpx; }
.shortcuts .launch { flex: 1; text-align: center; padding: 22rpx 0; }
.shortcuts .check { background: white; color: var(--brand); border: 1px solid #d0e2dc; }
.halls { gap: 12rpx; margin-top: 20rpx; flex-wrap: wrap; }
.halls button { padding: 12rpx 22rpx; border-radius: 32rpx; background: #f3f7f6; color: #526b60; font-size: 25rpx; }
.halls .chosen { background: var(--brand); color: white; }
.bulletin { color: #315d47; padding: 18rpx 22rpx; background: #eff9ed; border-radius: 18rpx; margin-top: 16rpx; font-size: 26rpx; }
.bulletin text { font-weight: 650; color: #22613d; }
.bulletin view + view { margin-top: 12rpx; }
.counts { margin-top: 22rpx; }
.attention { color: #9b4019; font-size: 24rpx; }
.metrics { display: flex; text-align: center; color: #61746a; font-size: 24rpx; margin-top: 10rpx; }
.metrics view { flex: 1; }
.metrics view + view { border-left: 1px solid var(--line); }
.metrics text { display: block; font-weight: 650; color: #14533e; font-size: 36rpx; }
.sub { margin-top: 30rpx; }
.modes { background: #e4eeeb; margin-top: 16rpx; padding: 7rpx; border-radius: 18rpx; gap: 2rpx; }
.modes button { font-size: 24rpx; }
.search { margin: 16rpx 0; }
.ticket .row { margin-top: 0; }
.ticket .heading { font-size: 28rpx; }
.ticket .chevron { margin-left: 12rpx; }
.avatar { width: 68rpx; height: 68rpx; margin-right: 18rpx; }
</style>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { errorText, getWorkbench, listClaims, requireUser } from '@/api'
import { categoryLabels, formatCents } from '@/domain'
import { availableScopes, canReview, localTime, statusText, type Claim, type Scope } from '@/office'
import { consumeFilter, openDetail, openSchedule } from '@/routing'
import { getModules } from '@/school-modules'
import { foodAccess } from '@/desk-services'
import { chinaDay, matches, mine, tasks, type Entry } from '@/workbench'
import { isInProgress } from '../../../../shared/desk-progress'
import DeskEntry from '@/components/DeskEntry.vue'
import { updateBadge, refreshBadge } from '@/deskBadge'

type ListScope = Scope | 'todo'
const tabs = ref<{ scope: ListScope; label: string }[]>([])
const scope = ref<ListScope>('todo')
const applicationFilter = ref<'all' | 'progress' | 'rejected'>('all')
const rows = ref<Claim[]>([])
const entries = ref<Entry[]>([])
const search = ref('')
const focus = ref(false)
const error = ref('')
const busy = ref(false)
const teacher = ref(false)
const food = ref(false)
const allowFeedback = ref(false)
const canBook = ref(false)
let sequence = 0

const unified = computed(() => scope.value === 'todo' || scope.value === 'mine')
const results = computed(() => entries.value.filter(row => {
  if (applicationFilter.value === 'progress' && !isInProgress(row.kind, row.item)) return false
  if (applicationFilter.value === 'rejected' && !(row.kind === 'mine' && row.item.canResubmit)) return false
  return matches(row, search.value)
}))
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return rows.value.filter(c => !q || [c.title, c.claimNo, c.submitterName, c.archiveNo].some(text => text?.toLowerCase().includes(q)))
})
const hasReturns = computed(() => entries.value.some(row => row.kind === 'mine' && row.item.canResubmit))

function change(scopeValue: ListScope) {
  if (scopeValue === scope.value) return
  scope.value = scopeValue
  search.value = ''
  applicationFilter.value = 'all'
  void refresh()
}

async function refresh() {
  if (!tabs.value.length) return
  const id = ++sequence
  busy.value = true
  error.value = ''
  rows.value = []
  entries.value = []
  try {
    if (scope.value === 'todo' || scope.value === 'mine') {
      const [desk,config] = await Promise.all([getWorkbench(),getModules()])
      if(id===sequence) allowFeedback.value=config.food
      if (id !== sequence) return
      entries.value = scope.value === 'mine' ? mine(desk) : tasks(desk)
      updateBadge(desk)
    } else {
      void refreshBadge()
      const data = await listClaims(scope.value)
      if (id === sequence) rows.value = data
    }
  } catch (e) {
    if (id === sequence) error.value = errorText(e)
  } finally {
    if (id === sequence) busy.value = false
  }
}
onShow(() => {
  const user = requireUser()
  if (!user) return
  teacher.value = user.roles.includes('teacher')
  food.value = foodAccess(user)
  canBook.value = teacher.value || canReview(user)
  tabs.value = [{ scope: 'todo', label: '待办' }, ...availableScopes(user).map(t =>
    t.scope === 'mine' ? { ...t, label: '我的申请' } : t)]
  if (!teacher.value && (canBook.value || food.value)) tabs.value.splice(1, 0, { scope: 'mine', label: '我的申请' })
  const requested = consumeFilter()
  focus.value = requested === 'search'
  if (requested) {
    search.value = ''
    applicationFilter.value = requested === 'rejected' || requested === 'progress' ? requested : 'all'
    scope.value = requested === 'rejected' || requested === 'progress' ? 'mine' : requested === 'search' ? 'todo' : requested
  }
  if (!tabs.value.some(tab => tab.scope === scope.value)) {
    scope.value = 'todo'
    applicationFilter.value = 'all'
  }
  void refresh()
})
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>
<template>
  <view class="sheet">
    <template v-if="tabs.length">
      <view class="tabs">
        <button v-for="tab in tabs" :id="'scope-' + tab.scope" :key="tab.scope" :class="{ selected: scope === tab.scope }" hover-class="pressed" @tap="change(tab.scope)">
          {{ tab.label }}
        </button>
      </view>
      <view class="row search">
        <input v-model="search" :focus="focus" :placeholder="scope === 'todo' ? '搜索待办事项、单号或日程' : '搜索事由、编号或经办人'" confirm-type="search" maxlength="100" @blur="focus = false" />
        <button v-if="search" class="link" @tap="search = ''">清空</button>
      </view>
      <view v-if="scope === 'mine'" class="row filters">
        <button id="applications-all" :class="{ chosen: applicationFilter === 'all' }" @tap="applicationFilter = 'all'">全部</button>
        <button id="applications-progress" :class="{ chosen: applicationFilter === 'progress' }" @tap="applicationFilter = 'progress'">进行中</button>
        <button v-if="hasReturns || applicationFilter === 'rejected'" id="applications-rejected"
          :class="{ chosen: applicationFilter === 'rejected' }" @tap="applicationFilter = 'rejected'">待补件</button>
      </view>
      <view class="between caption">
        <text class="hint">{{ busy ? '正在更新…' : error ? '读取失败' : '共 ' + (unified ? results.length : filtered.length) + ' 项' }}</text>
        <button class="link" :disabled="busy" hover-class="pressed" @tap="refresh">刷新</button>
      </view>
      <view v-if="error" class="card error">{{ error }}</view>
      <template v-else-if="unified">
        <view class="card todo-list">
          <view class="empty hint" v-if="busy || !results.length">{{ busy ? '更新中…' : search ? '没有匹配的记录' : scope === 'todo' ? '暂无待办事项' : applicationFilter === 'rejected' ? '暂无待补件单据' : applicationFilter === 'progress' ? '暂无进行中的申请' : '暂无申请' }}</view>
          <DeskEntry v-for="entry in results" :key="entry.kind + entry.item.id" :row="entry" />
        </view>
        <button v-if="scope === 'todo'" class="link add" @tap="openSchedule(chinaDay())">＋ 添加个人日程</button>
        <view v-else class="row launch">
          <navigator v-if="teacher" class="link add" url="/pages/precheck/index">＋ 发起报账</navigator>
          <navigator v-if="teacher" class="link add" url="/pages/repair/index?new=1">＋ 发起报修</navigator>
          <navigator v-if="teacher" class="link add" url="/pages/leave/index?new=1">＋ 发起请假</navigator>
          <navigator v-if="canBook" class="link add" url="/pages/venues/index">＋ 场馆预约</navigator>
          <navigator v-if="food && allowFeedback" class="link add" url="/pages/food-create/index?kind=feedback">＋ 食安反馈</navigator>
        </view>
      </template>
      <template v-else>
      <view v-if="!busy && !filtered.length" class="card empty">
        <image src="/static/tasks-selected.png" class="empty-icon" />
        <view class="heading">{{ search ? '没有匹配的报账单' : '暂无相关单据' }}</view>
      </view>
      <button class="card item" hover-class="pressed" v-for="row in filtered" :key="row.id" @tap="openDetail(row.id)">
        <view class="between">
          <text class="subject">{{ row.title }}</text>
          <text class="state" :class="row.state">{{ statusText(row) }}</text>
        </view>
        <view class="address">{{ row.claimNo }} · 第 {{ row.revision }} 版</view>
        <view class="between meta">
          <view>
            <view class="hint">{{ row.submitterName }} · {{ categoryLabels[row.category] }}</view>
            <view class="hint">{{ localTime(row.archivedAt || row.createdAt) }}</view>
          </view>
          <text class="amount">¥{{ formatCents(row.amountCents) }}</text>
        </view>
      </button>
      </template>
    </template>
  </view>
</template>

<style scoped>
.todo-list { padding-top: 8rpx; padding-bottom: 8rpx; }
.add { text-align: center; margin-top: 26rpx; padding: 14rpx; width: 100%; }
.launch { flex-wrap: wrap; justify-content: center; }
.launch .add { width: 50%; }
.tabs { display: flex; flex-wrap: wrap; align-items: center; padding: 8rpx; background: #e3ecec; border-radius: 22rpx; }
.tabs button { flex: 1; padding: 15rpx 0; min-width: 110rpx; text-align: center; border-radius: 16rpx; font-size: 25rpx; color: var(--muted); }
.tabs .selected { background: #fff; color: var(--brand); font-weight: 650; }
.search { background: white; border-radius: 20rpx; padding: 0 24rpx; margin-top: 24rpx; }
.search input { flex: 1; min-width: 0; height: 88rpx; }
.filters { gap: 15rpx; margin-top: 24rpx; }
.filters button { padding: 12rpx 27rpx; border-radius: 32rpx; background: white; color: var(--muted); font-size: 26rpx; }
.filters .chosen { background: var(--brand); color: white; font-weight: 600; }
.caption { padding: 24rpx 8rpx; }
.empty-icon { width: 84rpx; height: 84rpx; margin-bottom: 24rpx; }
.item { width: 100%; text-align: left; }
.subject { font-size: 32rpx; font-weight: 650; margin-right: 16rpx; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.address { margin-top: 12rpx; }
.meta { margin-top: 24rpx; padding-top: 20rpx; border-top: 1px solid var(--line); gap: 14rpx; }
.amount { font-size: 32rpx; font-weight: 650; overflow-wrap: anywhere; }
</style>

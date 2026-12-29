<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { errorText, listAnnouncements, listNotices, openNotice, readAllNotices, requireUser } from '@/api'
import { localTime, type Notice } from '@/office'
import { openDetail, viewAnnouncement } from '@/routing'
import { announcementAlerts, filterAnnouncements, filters, receiptStatus, type InboxFilter, type InboxRow } from '@/announcements'

const administrative = ref(false)
const announcements = ref<InboxRow[]>([])
const filter = ref<InboxFilter>('all')
const search = ref('')
const loading = ref(false)
const loadError = ref('')
const alerts = computed(() => announcementAlerts(announcements.value))
const results = computed(() => filterAnnouncements(announcements.value, filter.value, search.value))

async function refreshAnnouncements() {
  if (!requireUser() || loading.value) return
  loading.value = true
  loadError.value = ''
  try {
    announcements.value = await listAnnouncements()
  } catch (e) {
    announcements.value = []
    loadError.value = errorText(e)
  } finally {
    loading.value = false
  }
}

const items = ref<Notice[]>([])
const unread = ref(0)
const busy = ref(false)
const error = ref('')

async function refresh() {
  if (!requireUser() || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const data = await listNotices()
    items.value = data.items
    unread.value = data.unread
  } catch (e) {
    items.value = []
    unread.value = 0
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

async function open(item: Notice) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const claim = await openNotice(item.id)
    if (!item.read) {
      item.read = true
      unread.value = Math.max(0, unread.value - 1)
    }
    openDetail(claim.id)
  } catch (e) {
    busy.value = false
    // 权限或组织有变时，从列表中移除已不可见的通知。
    await refresh()
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

async function markAll() {
  if (busy.value || !unread.value) return
  busy.value = true
  error.value = ''
  try {
    await readAllNotices()
  } catch (e) {
    error.value = errorText(e)
    return
  } finally {
    busy.value = false
  }
  await refresh()
}

function refreshAll() {
  if (!requireUser()) return
  return Promise.all([refresh(), refreshAnnouncements()])
}
onLoad(options => { administrative.value = options?.tab === 'admin' })
onShow(refreshAll)
onPullDownRefresh(async () => {
  try { await refreshAll() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <navigator id="inbox-messages" class="between messages" url="/pages/messages/index" hover-class="pressed">
      <text class="link">业务消息</text><view class="row hint">待办提醒与业务进度<view class="chevron" /></view>
    </navigator>
    <view class="tabs row">
      <button id="inbox-claims" :class="{ active: !administrative }" @tap="administrative = false">
        报账通知<text v-if="unread" class="count">{{ unread > 99 ? '99+' : unread }}</text>
      </button>
      <button id="inbox-admin" :class="{ active: administrative }" @tap="administrative = true">
        行政通知<text v-if="alerts" class="count">{{ alerts > 99 ? '99+' : alerts }}</text>
      </button>
    </view>
    <template v-if="administrative">
      <view class="row search">
        <input id="announcement-search" v-model="search" placeholder="搜索标题、编号、发布人或部门" confirm-type="search" maxlength="100" />
        <button v-if="search" class="link" @tap="search = ''">清空</button>
      </view>
      <view class="row filters">
        <button v-for="item in filters" :key="item.key" :id="'announcement-filter-' + item.key"
          :class="{ active: item.key === filter }" @tap="filter = item.key">{{ item.label }}</button>
      </view>
      <view class="between tools">
        <text class="hint">{{ loading ? '正在更新…' : loadError ? '读取失败' : '共 ' + results.length + ' 条' }}</text>
        <button class="link" :disabled="loading" hover-class="pressed" @tap="refreshAnnouncements">刷新</button>
      </view>
      <view v-if="loadError" class="card error">{{ loadError }}</view>
      <view v-else-if="!results.length && !loading" class="card empty">
        <view class="heading">{{ announcements.length ? '没有匹配的通知' : '暂无行政通知' }}</view>
        <view class="hint">{{ announcements.length ? '请调整筛选条件或搜索词。' : '收到行政通知后，请打开正文并确认收到。' }}</view>
      </view>
      <button v-for="row in results" :key="row.id" class="card announcement-item" :class="{ unread: row.unread }"
        :data-announcement-id="row.id" :disabled="loading" hover-class="pressed" @tap="viewAnnouncement(row.id)">
        <view class="between">
          <view class="row">
            <view v-if="row.unread" class="dot" />
            <text class="hint">{{ row.readAt ? '已读' : '未读' }}</text>
            <text v-if="row.remindCount" class="reminder">{{ row.unread ? '新催办 · 共' : '催办' }} {{ row.remindCount }} 次</text>
          </view>
          <text class="state" :class="{ rejected: row.overdue, archived: !!row.ackAt }">{{ receiptStatus(row) }}</text>
        </view>
        <view class="subject wrap">{{ row.title }}</view>
        <view class="address">{{ row.unitName }} · {{ row.publisher }} · {{ localTime(row.createdAt) }}</view>
        <view class="between footer">
          <text v-if="row.ackAt" class="hint">已回执 · {{ localTime(row.ackAt) }}</text>
          <text v-else class="hint" :class="{ late: row.overdue }">回执截止 {{ row.due }}</text>
          <text class="link">查看通知 ›</text>
        </view>
      </button>
    </template>
    <template v-else>
      <view class="between tools">
        <view class="heading">{{ busy ? '正在更新…' : unread + ' 条未读' }}</view>
        <view class="row">
          <button class="link" :disabled="busy" hover-class="pressed" @tap="refresh">刷新</button>
          <button class="link" :disabled="busy || !unread" hover-class="pressed" @tap="markAll">全部已读</button>
        </view>
      </view>
      <view v-if="error" class="card error">{{ error }}</view>
      <view v-if="!items.length && !busy && !error" class="card empty">
        <view class="heading">暂无报账通知</view>
        <view class="hint">报账进度和待办提醒会显示在这里。</view>
      </view>
      <button v-for="item in items" :key="item.id" class="card notice-item" :class="{ unread: !item.read }"
        :disabled="busy" hover-class="pressed" @tap="open(item)">
        <view class="between">
          <text class="subject wrap">{{ item.title }}</text>
          <text v-if="item.read" class="hint">已读</text>
          <text v-else class="state archived">未读</text>
        </view>
        <view class="body wrap">{{ item.body }}</view>
        <view class="address">{{ item.claimNo }}</view>
        <view class="between footer">
          <text class="hint">{{ localTime(item.createdAt) }}</text>
          <text class="link">查看单据 ›</text>
        </view>
      </button>
    </template>
  </view>
</template>

<style scoped>
.messages { padding: 20rpx 24rpx; background: white; border-radius: 22rpx; margin-bottom: 20rpx; }
.messages .chevron { margin-left: 14rpx; }
.tabs { background: #e3ecec; padding: 8rpx; border-radius: 22rpx; margin-bottom: 24rpx; }
.tabs button, .filters button { flex: 1; font-size: 27rpx; color: var(--muted); text-align: center; padding: 16rpx 0; border-radius: 16rpx; }
.tabs .active { color: var(--brand); background: white; font-weight: 650; }
.count { font-size: 21rpx; margin-left: 10rpx; background: #c54730; color: white; padding: 2rpx 10rpx; border-radius: 20rpx; }
.search { padding: 0 24rpx; background: white; border-radius: 20rpx; }
.search input { flex: 1; min-width: 0; height: 88rpx; }
.filters { margin-top: 20rpx; }
.filters button { font-size: 26rpx; padding: 12rpx 0; }
.filters .active { background: var(--brand); color: white; }
.tools { margin-bottom: 12rpx; padding: 0 8rpx; }
.tools button { padding: 14rpx 0 14rpx 28rpx; }
.tools button[disabled] { color: var(--muted); font-weight: 400; }
.notice-item, .announcement-item { width: 100%; text-align: left; }
.announcement-item .subject { margin: 16rpx 0 8rpx; }
.dot { background: #c54730; }
.reminder, .late { color: #ad412a; }
.reminder { margin-left: 16rpx; font-size: 24rpx; }
.subject { flex: 1; font-size: 31rpx; margin-right: 20rpx; }
.unread .subject { font-weight: 650; }
.body { margin: 14rpx 0; }
.footer { padding-top: 18rpx; margin-top: 22rpx; border-top: 1px solid var(--line); }
</style>

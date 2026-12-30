<script setup lang="ts">
import { ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { ackAnnouncement, errorText, openAnnouncement, requireUser } from '@/api'
import { receiptStatus, type InboxDetail } from '@/announcements'
import { refreshBadge } from '@/deskBadge'
import { localTime } from '@/office'
import { confirmAction } from '@/routing'
import Attachments from '@/components/Attachments.vue'

let id = 0
const detail = ref<InboxDetail>()
const busy = ref(false)
const error = ref('')

async function refresh() {
  if (!requireUser() || busy.value) return
  if (!Number.isSafeInteger(id) || id < 1) {
    error.value = '通知编号无效，请返回列表重新打开。'
    return
  }
  busy.value = true
  error.value = ''
  try {
    detail.value = await openAnnouncement(id)
  } catch (e) {
    detail.value = undefined
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

async function acknowledge() {
  const row = detail.value
  if (!row?.readAt || row.ackAt || busy.value || !requireUser()) return
  busy.value = true
  error.value = ''
  try {
    if (!await confirmAction('确认收到通知', '将向' + row.publisher + '提交你的回执，提交后无法撤回。', '确认')) return
    detail.value = await ackAnnouncement(row.id)
    void refreshBadge()
  } catch (e) {
    const status = (e as { status?: number }).status
    if (status === 403 || status === 404) detail.value = undefined
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

onLoad(query => { id = Number(query?.id) })
onShow(refresh)
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view v-if="!detail" class="card empty">
      <view class="hint">{{ busy ? '正在读取通知…' : error }}</view>
      <button v-if="!busy" class="link retry" hover-class="pressed" @tap="refresh">重新加载</button>
    </view>
    <template v-else>
      <view class="card">
        <view class="between">
          <view class="row">
            <image class="notice-icon" src="/static/desk-notice.png" />
            <text class="address">{{ detail.no }}</text>
          </view>
          <text class="state" :class="{ archived: !!detail.ackAt, rejected: detail.overdue }">{{ receiptStatus(detail) }}</text>
        </view>
        <view class="title wrap">{{ detail.title }}</view>
        <view class="address">{{ detail.unitName }} · {{ detail.publisher }}</view>
        <view class="address">{{ localTime(detail.createdAt) }} 发布</view>
        <view class="body"><text id="announcement-body" class="wrap" user-select>{{ detail.body }}</text></view>
      </view>
      <view v-if="detail.files?.length" class="card">
        <Attachments :files="detail.files" heading="通知附件" />
      </view>
      <view class="card">
        <view class="between">
          <text class="heading">我的回执</text>
          <text class="hint" :class="{ late: detail.overdue }">{{ detail.due }} 截止</text>
        </view>
        <view class="line between hint"><text>首次阅读</text>{{ localTime(detail.readAt) }}</view>
        <view v-if="detail.lastRemindAt" class="between hint" :class="{ late: !detail.ackAt }">
          <text>最近催办（共 {{ detail.remindCount }} 次）</text>{{ localTime(detail.lastRemindAt) }}
        </view>
        <view v-if="detail.ackAt" id="announcement-receipt" class="notice between">
          <text>已回执</text>{{ localTime(detail.ackAt) }}
        </view>
        <template v-else>
          <view class="notice" :class="{ warning: detail.overdue }">
            {{ detail.overdue ? '已过回执截止日期，仍可补交回执。' : '已记录阅读时间，点击下方按钮提交回执。' }}
          </view>
          <view v-if="error" class="error">{{ error }}</view>
          <button id="announcement-ack" class="ack" :disabled="busy || !detail.readAt" hover-class="pressed" @tap="acknowledge">
            {{ busy ? '处理中…' : '确认收到' }}
          </button>
        </template>
      </view>
    </template>
  </view>
</template>

<style scoped>
.notice-icon { margin-right: 12rpx; width: 36rpx; height: 36rpx; flex-shrink: 0; }
.title { margin: 28rpx 0 14rpx; font-size: 38rpx; line-height: 1.45; font-weight: 650; }
.body { border-top: 1px solid var(--line); margin-top: 26rpx; padding-top: 26rpx; font-size: 31rpx; line-height: 1.85; word-break: break-word; }
.line { margin-top: 18rpx; }
.late { color: #ad412a; }
#announcement-receipt { color: var(--brand); font-weight: 650; }
.ack { margin-top: 28rpx; text-align: center; background: var(--brand); color: white; font-weight: 650; padding: 22rpx; border-radius: 18rpx; }
.ack[disabled] { background: #d4e5de; color: var(--brand); }
.retry { display: inline-block; margin-top: 28rpx; }
</style>

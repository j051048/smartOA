<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow, onUnload } from '@dcloudio/uni-app'
import { currentUser, errorText, listMessages, readMessage, toLogin } from '@/api'
import { localTime } from '@/office'
import { openMessageTarget } from '@/routing'
import { deliveries, filterMessages, kinds, messageFilters, messageId, modules, paymentGuide, type MessageFilter, type WxMessage } from '@/wechat'

const items = ref<WxMessage[]>([])
const unread = ref(0)
const filter = ref<MessageFilter>('all')
const results = computed(() => filterMessages(items.value, filter.value))
const busy = ref(false)
const error = ref('')
const history = ref<WxMessage>()
const payment = computed(() => paymentGuide(history.value))
let landing: number | undefined
let closed = false
onLoad(query => { landing = messageId(query?.id) })
onUnload(() => { closed = true })

async function refresh() {
  if (busy.value) return
  if (!currentUser()) return toLogin(false, landing)
  if (landing) {
    const id = landing
    landing = undefined
    return open(id)
  }
  busy.value = true
  error.value = ''
  try {
    const data = await listMessages()
    items.value = data.items
    if (history.value) history.value = items.value.find(item => item.id === history.value?.id) ?? history.value
    unread.value = data.unread
  } catch (e) {
    items.value = []
    unread.value = 0
    error.value = errorText(e)
  } finally { busy.value = false }
}

async function open(id: number) {
  if (busy.value) return
  busy.value = true
  history.value = undefined
  let issue = ''
  try {
    // 包括冷启动和列表中的历史消息，始终先请求本人可见的最新结果。
    const item = await readMessage(id)
    if (closed) return
    if (item.id !== id) throw new Error('消息编号不匹配，请刷新后重试。')
    if (openMessageTarget(item)) return
    history.value = item
    if (paymentGuide(item)) uni.pageScrollTo({ scrollTop: 0, duration: 150 })
  } catch (e) {
    issue = errorText(e)
  } finally {
    busy.value = false
  }
  if (!closed && currentUser()) {
    await refresh()
    if (issue) error.value = issue
  }
}
onShow(refresh)
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view class="between tools">
      <navigator id="messages-home" class="link" url="/pages/index/index" open-type="switchTab">‹ 工作台</navigator>
      <navigator class="link" url="/pages/wechat/index">微信绑定与订阅 ›</navigator>
    </view>
    <view class="row filters">
      <button v-for="choice in messageFilters" :key="choice.key" :id="'messages-' + choice.key" hover-class="pressed"
        :class="{ active: filter === choice.key }" @tap="filter = choice.key; history = undefined">{{ choice.label }}</button>
    </view>
    <view class="between tools">
      <text class="hint">{{ busy ? '正在读取消息…' : unread + ' 条未读 · 最近 100 条' }}</text>
      <button class="link" :disabled="busy" hover-class="pressed" @tap="refresh">刷新</button>
    </view>
    <view v-if="error" class="card error">{{ error }}</view>
    <view v-if="history" class="card past">
      <view class="between">
        <text class="heading">{{ payment ? '网页端办理' : '历史消息' }}</text><button class="link" @tap="history = undefined">收起</button>
      </view>
      <view class="subject wrap">{{ history.title }}</view>
      <view class="wrap">{{ history.summary }}</view>
      <view v-if="payment" class="hint">在电脑登录学校 OA，打开业务消息，点击本条提醒可直达付款批次。出纳也可进入「付款与入账」的「我的出纳待办」。系统不会自动转账。</view>
      <view v-else class="hint">{{ localTime(history.createdAt) }} · 原单已不可查看</view>
    </view>
    <view v-if="!results.length && !busy && !error && !history" class="card empty">
      <view class="heading">{{ items.length ? '没有符合条件的消息' : '暂无业务消息' }}</view>
      <view class="hint">报账、请假、报修、场馆预约、通知和会议的提醒会显示在这里。</view>
    </view>
    <button v-for="item in results" :key="item.id" :id="'message-' + item.id" class="card message" :disabled="busy"
      hover-class="pressed" @tap="open(item.id)">
      <view class="between">
        <view class="row hint">
          <view v-if="!item.readAt" class="dot" />
          {{ modules[item.module] }} · {{ kinds[item.kind] }}
        </view>
        <text class="hint">{{ localTime(item.createdAt) }}</text>
      </view>
      <view class="subject wrap" :class="{ heading: !item.readAt }">{{ item.title }}</view>
      <view class="wrap">{{ item.summary }}</view>
      <view class="between footer">
        <text class="hint">{{ item.readAt ? '已读' : '未读' }} · {{ deliveries[item.delivery] }}</text>
        <text class="link">{{ paymentGuide(item) ? '查看办理方式' : item.openable ? '查看详情' : '查看历史' }} ›</text>
      </view>
    </button>
  </view>
</template>

<style scoped>
.tools { margin-bottom: 18rpx; padding: 0 8rpx; }
.tools .link { padding: 12rpx 0; }
.filters { background: #e3ecec; padding: 8rpx; border-radius: 22rpx; margin-bottom: 12rpx; }
.filters button { flex: 1; font-size: 27rpx; color: var(--muted); text-align: center; padding: 16rpx 0; border-radius: 16rpx; }
.filters .active { color: var(--brand); background: white; font-weight: 650; }
.message { width: 100%; text-align: left; }
.past { background: var(--mist); }
.dot { background: #c54730; }
.subject { font-size: 31rpx; margin: 14rpx 0 8rpx; }
.footer { padding-top: 18rpx; margin-top: 22rpx; border-top: 1px solid var(--line); }
</style>

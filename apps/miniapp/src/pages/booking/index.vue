<script setup lang="ts">
import ProcessingResult from '@/components/ProcessingResult.vue'
import { bookingReceipt } from '@/processing-result'
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { bookingAction, errorText, getBooking, requireUser } from '@/api'
import { refreshBadge } from '@/deskBadge'
import { rangeLabel } from '@/leaves'
import { localTime } from '@/office'
import { confirmAction } from '@/routing'
import { bookingActions, bookingEvents, bookingIssue, bookingStates, type Booking, type BookingAction, type BookingDecision } from '@/venues'
import BookingForm from '@/components/BookingForm.vue'

let id = 0
const venueId = ref(0)
const receiptVersion = ref<number>()
const item = ref<Booking>()
const action = ref<BookingAction>()
const note = ref('')
const replacement = ref('')
const busy = ref(false)
const stale = ref(false)
const error = ref('')
const history = computed(() => item.value?.events.slice().reverse() || [])
const linkedCancel = computed(() => action.value === 'cancel' && !!item.value?.meetingId)
const hint = computed(() => {
  if (action.value === 'approve') return '系统将再次核验开放时间、人数和占用情况。批准后锁定场馆。'
  if (action.value === 'return') return '请说明需要修改的内容，申请人可在原单重提。'
  if (linkedCancel.value) return '取消后场馆立即释放，关联会议改用下方的新地点，会议本身仍然保留。'
  return '取消后释放原时段。如需再次预约，须重新申请。'
})
function select(value?: BookingAction) {
  error.value = note.value = replacement.value = ''
  action.value = value
  stale.value = false
  if (value === 'resubmit') uni.pageScrollTo({ scrollTop: 0, duration: 120 })
}
function save(result: Booking) {
  item.value = result
  receiptVersion.value = result.version
  id = result.id
  venueId.value = 0
  select()
  uni.setNavigationBarTitle({ title: '预约详情' })
  uni.pageScrollTo({ scrollTop: 0, duration: 120 })
  uni.showToast({ title: '操作成功', icon: 'success' })
  void refreshBadge()
}
async function refresh() {
  if (!requireUser() || busy.value || venueId.value) return
  if (action.value && !await confirmAction('刷新预约', '未提交的内容会被清除。','刷新',true)) return
  busy.value = true
  select()
  item.value = undefined
  try {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('请从场馆预约列表重新进入。')
    item.value = await getBooking(id)
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}
async function commit() {
  const row = item.value, step = action.value
  if (busy.value || stale.value || !row || !step || step === 'resubmit') return
  const input: BookingDecision = { action: step, version: row.version, note: note.value.trim(),
    ...(linkedCancel.value ? { replacementPlace: replacement.value.trim() } : {}) }
  error.value = bookingIssue(row,input)
  if (error.value) return
  busy.value = true
  try {
    const text = row.venueName + ' · ' + rangeLabel(row,true) + '\n' +
      (linkedCancel.value ? '会议将改至 ' + replacement.value.trim() : hint.value)
    if (!await confirmAction(bookingActions[step],text,'确认',step !== 'approve')) return
    save(await bookingAction(id,input))
  } catch (e) {
    const status = (e as {status?: number}).status
    if (status === 403) item.value = undefined
    stale.value = status === 409
    error.value = errorText(e)
  } finally { busy.value = false }
}
onLoad(query => {
  if (!requireUser()) return
  if (query?.venue && Number.isSafeInteger(Number(query.venue)) && Number(query.venue) > 0) {
    venueId.value = Number(query.venue)
    uni.setNavigationBarTitle({ title: '场馆预约' })
  } else id = Number(query?.id)
})
onShow(() => { if (!action.value) void refresh() })
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>
<template>
  <view class="sheet">
    <BookingForm v-if="venueId || action === 'resubmit'" :venue-id="venueId || item?.venueId || 0" :prior="item"
      @saved="save" @cancel="select()" @reload="refresh" />
    <view v-else-if="!item" class="card">
      <view :class="error ? 'error' : 'hint'">{{ error || '正在读取预约记录…' }}</view>
      <button v-if="error" class="link actions" @tap="refresh">重新加载</button>
    </view>
    <template v-else>
      <ProcessingResult v-if="receiptVersion===item.version" :result="bookingReceipt(item)" :number="item.no" />
      <view class="card summary">
        <view class="between">
          <view class="heading wrap">{{ item.venueName }}</view>
          <text id="booking-state" class="state" :class="{ rejected: item.state === 'returned' }">{{ bookingStates[item.state] }}</text>
        </view>
        <view id="booking-no" class="address">{{ item.no }}</view>
        <view class="period">{{ rangeLabel(item,true) }}</view>
        <view class="hint wrap">{{ item.location }} · {{ item.people }} 人 · 北京时间</view>
        <view class="between bottom">
          <text class="hint">{{ item.direct ? '会议直接占用' : '场馆预约' }}</text>
          <button id="booking-refresh" class="link" :disabled="busy" @tap="refresh">刷新进度</button>
        </view>
      </view>
      <view class="card">
        <view class="heading">预约详情</view>
        <view class="body wrap">{{ item.purpose }}</view>
        <view class="hint wrap">{{ item.unitName }} · {{ item.applicant }}</view>
        <view v-if="item.meetingId" id="booking-meeting" class="notice wrap">
          {{ item.state === 'cancelled' ? '原关联会议' : '关联会议' }}　{{ item.meetingTitle }}
          <view class="address">{{ item.meetingNo }}</view>
          <view v-if="item.state === 'approved'">如需取消，请联系行政人员同步调整会议地点。</view>
        </view>
        <view v-if="item.state === 'returned'" class="notice warning wrap">退回原因　{{ history[0]?.note }}</view>
        <view v-if="item.state === 'pending'" class="notice">审批通过后才会占用场馆。</view>
        <view v-if="item.actions.length && !action" class="row buttons">
          <button v-for="key in item.actions" :key="key" :id="'booking-' + key" class="button"
            :class="{ secondary: key === 'cancel' || key === 'return' }" hover-class="pressed" @tap="select(key)">{{ bookingActions[key] }}</button>
        </view>
      </view>
      <view v-if="action" class="card">
        <view class="heading">{{ bookingActions[action] }}</view>
        <view class="hint body">{{ hint }}</view>
        <label v-if="linkedCancel" id="booking-replacement" class="field">新会议地点
          <input v-model="replacement" :disabled="busy || stale" maxlength="120" placeholder="请填写线上或校外会议地点" />
        </label>
        <label id="booking-note" class="field">{{ action === 'return' ? '退回原因' : '说明（选填）' }}
          <textarea v-model="note" :disabled="busy || stale" maxlength="300" placeholder="填写处理意见（最多 300 字）" />
        </label>
        <view v-if="error" id="booking-error" class="error">{{ error }}</view>
        <button v-if="stale" class="link actions" @tap="refresh">刷新查看最新进度</button>
        <view class="row buttons">
          <button class="button secondary" :disabled="busy" @tap="select()">取消操作</button>
          <button id="booking-commit" class="button" :disabled="busy || stale" hover-class="pressed" @tap="commit">{{ busy ? '请稍候…' : '确认提交' }}</button>
        </view>
      </view>
      <view class="card">
        <view class="heading">办理记录</view>
        <view v-for="event in history" :key="event.version" class="event" :data-version="event.version">
          <view class="link">{{ bookingEvents[event.action] }}</view>
          <view class="address">{{ event.actor }} · {{ localTime(event.createdAt) }}</view>
          <view v-if="event.note" class="wrap body">{{ event.note }}</view>
        </view>
      </view>
    </template>
  </view>
</template>
<style scoped>
@import '../../components/request-detail.css';
</style>

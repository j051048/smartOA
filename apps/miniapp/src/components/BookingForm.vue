<script setup lang="ts">
import FieldGuide from '@/components/FieldGuide.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { bookingAction, checkAvailability, createBooking, currentUser, errorText, getBooking, getAvailability, listVenues } from '@/api'
import { rangeLabel, validStamp } from '@/leaves'
import { requestId } from '@/office'
import { confirmAction } from '@/routing'
import { addDays, validDay } from '@/workbench'
import { slotIssue, type Availability, type Booking, type SlotCheck, type Venue } from '@/venues'
import LeaveStamp from './LeaveStamp.vue'
import SentenceFill from './SentenceFill.vue'
import type { SentenceFields } from '@/sentence-fill'

const props = defineProps<{ venueId: number; prior?: Booking }>()
const emit = defineEmits<{ saved: [booking: Booking]; cancel: []; reload: [] }>()
const admin = currentUser()?.roles.some(r => r === 'administrator' || r === 'super_admin')
const venues = ref<Venue[]>([])
const choices = computed(() => venues.value.filter(v => v.enabled))
const venueId = ref(props.venueId)
const venue = computed(() => venues.value.find(v => v.id === venueId.value))
const start = ref(props.prior?.start || '')
const end = ref(props.prior?.end || '')
const people = ref(String(props.prior?.people ?? 1))
const purpose = ref(props.prior?.purpose || '')
const day = computed(() => start.value.slice(0,10))
const slot = computed(() => ({ venueId: venueId.value, start: start.value, end: end.value, people: Number(people.value) }))
const calendar = ref<Availability>()
const checked = ref<SlotCheck>()
const error = ref(''), calendarError = ref('')
const busy = ref(false), stale = ref(false)
const locked = computed(() => busy.value || stale.value)
let serial = 0, key = '', request = ''
async function refreshDay() {
  const id = ++serial
  calendar.value = undefined
  calendarError.value = ''
  if (!venue.value || !validDay(day.value)) return
  try {
    const data = await getAvailability(venue.value.id,day.value)
    if (id === serial) calendar.value = data
  } catch (e) { if (id === serial) calendarError.value = errorText(e) }
}
watch([day,venue], refreshDay)
watch(slot, () => { checked.value = undefined; if (!stale.value) error.value = '' })
async function load() {
  busy.value = true
  error.value = ''
  try {
    const data = await listVenues()
    venues.value = data.venues
    if (!props.prior) {
      const date = addDays(data.now.slice(0,10),1)
      start.value = date + 'T09:00'
      end.value = date + 'T10:00'
    }
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}
function choose(from: string, to: string) {
  if (locked.value) return
  start.value = day.value + 'T' + from
  end.value = to === '24:00' ? addDays(day.value,1) + 'T00:00' : day.value + 'T' + to
}
function change(index: number | string) {
  venueId.value = choices.value[Number(index)].id
}
function applySentence(values: SentenceFields) {
  if (locked.value || admin) return
  if (values.venueId) venueId.value = values.venueId
  if (values.start) start.value = values.start
  if (values.end) end.value = values.end
  if (values.people) people.value = String(values.people)
  if (values.purpose) purpose.value = values.purpose
  error.value = ''
}
async function inspect() {
  checked.value = undefined
  if (!validStamp(start.value) || !validStamp(end.value)) error.value = '请选择有效的起止时间。'
  else error.value = slotIssue(slot.value,venue.value?.capacity || 0)
  if (error.value) return false
  checked.value = await checkAvailability(slot.value)
  return checked.value.available
}
async function submit(send: boolean) {
  if (!venue.value || locked.value) return
  error.value = ''
  busy.value = true
  const data = { ...slot.value, purpose: purpose.value.trim() }
  const identity = JSON.stringify(data)
  const previous = props.prior
  try {
    if (send && (!data.purpose || [...data.purpose].length > 300)) { error.value = '请填写 1 至 300 字预约用途。'; return }
    const retry = send && !previous && key === identity
    if (!retry && !await inspect()) { void refreshDay(); return }
    if (!send || admin) { void refreshDay(); return }
    const pending = checked.value?.pending || 0
    const summary = venue.value.name + ' · ' + data.people + ' 人\n' + rangeLabel(data,true) +
      (pending ? '\n该时段另有 ' + pending + ' 笔待审批。' : '') + '\n行政批准后才会占用场馆。'
    if (!await confirmAction(previous ? '修改后重提' : '提交场馆预约',summary,'提交')) return
    if (!retry) { key = identity; request = requestId() }
    const saved = previous
      ? await bookingAction(previous.id,{...data,version:previous.version,action:'resubmit',note:''})
      : await createBooking({...data,requestId:request})
    emit('saved',saved)
  } catch (e) {
    const status = (e as {status?: number}).status
    if (status) key = ''
    error.value = errorText(e)
    if (status === 409) {
      checked.value = undefined
      void refreshDay()
      if (previous) {
        try { stale.value = (await getBooking(previous.id)).version !== previous.version } catch { stale.value = true }
      }
    }
  } finally { busy.value = false }
}
onMounted(load)
</script>
<template>
  <view class="card">
    <view class="between">
      <text class="heading wrap">{{ venue?.name || '选择场馆' }}</text>
      <picker v-if="!admin && choices.length && (prior || choices.length > 1)" id="booking-venue" :disabled="locked" :range="choices" range-key="name" @change="change($event.detail.value)">
        <view class="link">更换场馆 ›</view>
      </picker>
      <text v-else-if="venue" class="state">{{ venue.capacity }} 人</text>
    </view>
    <view v-if="venue" class="hint wrap">{{ venue.location }} · 容纳 {{ venue.capacity }} 人</view>
    <view v-else-if="!busy" class="error">{{ error || '原场馆已停用，请选择其他开放场馆。' }}</view>
    <button v-if="!venue && !busy" class="link" @tap="load">重新加载</button>
    <view v-if="prior" class="notice warning wrap">退回原因　{{ prior.events[prior.events.length-1]?.note }}</view>
    <button v-if="prior && !venue" class="link actions" @tap="emit('cancel')">返回详情</button>
  </view>
  <template v-if="venue">
    <SentenceFill v-if="!admin" mode="booking" :current="{ venueId, start, end, people: Number(people), purpose }"
      :venues="venues" :disabled="locked" @apply="applySentence" />
    <view class="card">
      <view class="between"><text class="heading">使用时间</text><text class="hint">北京时间 · 最多 7 天</text></view>
      <LeaveStamp name="booking-start" label="开始时间" v-model="start" :disabled="locked" />
      <LeaveStamp name="booking-end" label="结束时间" v-model="end" :disabled="locked" />
      <view class="between day"><text>{{ day }} 空闲时段</text><button class="link" :disabled="locked" @tap="refreshDay">刷新</button></view>
      <view v-if="calendarError" class="error">{{ calendarError }}</view>
      <template v-else-if="calendar">
        <view v-if="calendar.free.length" class="row windows">
          <button v-for="period in calendar.free" :key="period.start" class="window" :disabled="locked" hover-class="pressed" @tap="choose(period.start,period.end)">
            {{ period.start }}–{{ period.end }}
          </button>
        </view>
        <view v-else class="hint">{{ calendar.open.length ? '当日已无可预约时段。' : '当日不开放。' }}</view>
        <view v-if="calendar.busy.length" class="hint">已占用 <text v-for="time in calendar.busy" :key="time.start"> {{ time.start }}–{{ time.end }}　</text></view>
        <view v-if="calendar.free.length" class="address">点选时段可自动填入，再按需调整。</view>
      </template>
      <view v-else class="hint">{{ day ? '正在查询空闲时段…' : '请设置开始日期。' }}</view>
      <FieldGuide :fields="[['booking-count','人数',people], ['booking-purpose','用途',admin||purpose]]" />
        <label id="booking-count" class="field">使用人数
        <input type="number" v-model="people" maxlength="5" :disabled="locked" placeholder="请输入人数" />
      </label>
      <button id="booking-check" class="check link" :disabled="locked" hover-class="pressed" @tap="submit(false)">检查时段与人数</button>
      <view v-if="checked" id="booking-result" class="notice" :class="{warning: !checked.available || checked.pending}">
        <view>{{ checked.available ? '所选时段可申请' : checked.reason || '当前时段不可预约' }}</view>
        <view v-for="r in checked.conflicts" :key="r.start">已占用　{{ rangeLabel(r,true) }}</view>
        <view v-if="checked.pending">同一时段有 {{ checked.pending }} 笔待审批，批准后才会占用场地。</view>
      </view>
      <label v-if="!admin" id="booking-purpose" class="field">预约用途
        <textarea v-model="purpose" maxlength="300" :disabled="locked" placeholder="请简述活动内容与用途（最多 300 字）" />
      </label>
      <view v-if="error" id="booking-error" class="error">{{ error }}</view>
      <button v-if="stale" class="link actions" @tap="emit('reload')">刷新查看最新进度</button>
      <view v-if="!admin" class="row actions">
        <button v-if="prior" class="secondary" :disabled="busy" @tap="emit('cancel')">取消修改</button>
        <button id="booking-submit" class="primary" :disabled="locked" hover-class="pressed" @tap="submit(true)">{{ busy ? '请稍候…' : prior ? '重新提交' : '提交预约' }}</button>
      </view>
    </view>
  </template>
</template>
<style scoped>
.day { margin: 24rpx 0 14rpx; font-weight: 600; font-size: 27rpx; }
.windows { gap: 12rpx; flex-wrap: wrap; margin-bottom: 10rpx; }
.window { padding: 12rpx 20rpx; color: var(--brand); background: var(--mist); border-radius: 12rpx; font-size: 26rpx; }
.hint { margin-top: 8rpx; }
.check { margin-top: 20rpx; text-align: center; border-radius: 16rpx; background: var(--mist); padding: 18rpx; }
.actions { gap: 18rpx; }
.primary, .secondary { text-align: center; border-radius: 18rpx; padding: 24rpx 30rpx; font-weight: 600; }
.primary { flex: 1; background: var(--brand); color: white; }
.secondary { color: var(--brand); background: var(--mist); }
.primary[disabled] { opacity: .55; }
</style>

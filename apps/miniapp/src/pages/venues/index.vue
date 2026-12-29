<script setup lang="ts">
import { computed, ref } from 'vue'
import { onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { currentUser, errorText, listBookings, listVenues, requireUser } from '@/api'
import { rangeLabel } from '@/leaves'
import { openBooking } from '@/routing'
import { bookingMatches, bookingStates, hoursLabel, type BookingRow, type Venue } from '@/venues'

const admin = currentUser()?.roles.some(r => r === 'administrator' || r === 'super_admin')
const view = ref<'catalog' | 'list' | 'todo'>(admin ? 'todo' : 'catalog')
const venues = ref<Venue[]>([])
const rows = ref<BookingRow[]>([])
const search = ref('')
const busy = ref(false)
const error = ref('')
const filtered = computed(() => venues.value.filter(v =>
  [v.name,v.location,v.note].some(value => value.toLowerCase().includes(search.value.trim().toLowerCase()))))
const todoCount = computed(() => rows.value.filter(r => r.todo).length)
const visible = computed(() => rows.value.filter(row => (view.value !== 'todo' || row.todo) && bookingMatches(row, search.value)))
let version = 0
async function refresh() {
  if (!requireUser()) return
  const n = ++version
  error.value = ''
  busy.value = true
  try {
    const [catalog, list] = await Promise.all([listVenues(), listBookings()])
    if (n !== version) return
    venues.value = catalog.venues
    rows.value = list
  } catch (e) {
    if (n === version) error.value = errorText(e)
  } finally { if (n === version) busy.value = false }
}
function select(mode: typeof view.value) { view.value = mode; search.value = '' }
function reserve(id: number) {
  uni.navigateTo({ url: '/pages/booking/index?venue=' + id })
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
        <view class="row heading"><image src="/static/desk-calendar.png" />{{ admin ? '场馆审批' : '场馆预约' }}</view>
        <button class="link" :disabled="busy" @tap="refresh">刷新</button>
      </view>
      <view class="modes">
        <button id="booking-catalog" :class="{ active: view === 'catalog' }" @tap="select('catalog')">选场馆</button>
        <button id="booking-todo" :class="{ active: view === 'todo' }" @tap="select('todo')">待处理 <text>{{ todoCount }}</text></button>
        <button id="booking-list" :class="{ active: view === 'list' }" @tap="select('list')">{{ admin ? '全部预约' : '我的预约' }}</button>
      </view>
    </view>
    <view class="row search">
      <image src="/static/desk-search.png" />
      <input id="venue-search" v-model="search" maxlength="120" :placeholder="view === 'catalog' ? '搜索场馆、地点或设施' : '搜索预约号、场馆、用途或会议'" confirm-type="search" />
      <button v-if="search" class="link" @tap="search = ''">清空</button>
    </view>
    <view v-if="busy" class="empty hint">正在更新…</view>
    <view v-else-if="error" class="card error">{{ error }}</view>
    <template v-else-if="view === 'catalog'">
      <view v-if="!filtered.length" class="card empty hint">{{ search ? '没有匹配的场馆' : '暂无开放场馆，请联系校务办公室。' }}</view>
      <button v-for="v in filtered" :key="v.id" class="card ticket" :data-book-venue="v.id" :disabled="!v.enabled" hover-class="pressed" @tap="reserve(v.id)">
        <view class="between">
          <text class="heading wrap">{{ v.name }}</text>
          <text class="state" :class="{ rejected: !v.enabled }">{{ v.enabled ? '容纳 ' + v.capacity + ' 人' : '已停用' }}</text>
        </view>
        <view class="address">{{ v.location }}</view>
        <view class="hours"><view v-for="(h,i) in v.hours" :key="i">{{ hoursLabel(h) }}</view></view>
        <view v-if="v.note" class="hint wrap">{{ v.note }}</view>
        <view class="between foot"><text class="hint">北京时间</text><text v-if="v.enabled" class="link">{{ admin ? '查看空闲' : '查空闲并预约' }} ›</text></view>
      </button>
    </template>
    <template v-else>
      <view v-if="!visible.length" class="card empty hint">{{ search ? '没有匹配的记录' : view === 'todo' ? '暂无待处理的预约' : '暂无预约记录' }}</view>
      <button v-for="r in visible" :key="r.id" class="card ticket" :data-booking-id="r.id" hover-class="pressed" @tap="openBooking(r.id)">
        <view class="between">
          <text class="heading wrap">{{ r.venueName }}</text>
          <text class="state" :class="{ archived: r.state === 'approved', rejected: r.state === 'returned' }">{{ bookingStates[r.state] }}</text>
        </view>
        <view class="row">
          <view class="summary">
            <view>{{ rangeLabel(r,true) }}</view>
            <view class="address">{{ r.applicant }} · {{ r.unitName }} · {{ r.people }} 人</view>
          </view>
          <view class="chevron" />
        </view>
        <view class="between foot hint"><text>{{ r.no }}</text><text>{{ r.meetingNo || '' }}</text></view>
      </button>
    </template>
  </view>
</template>
<style scoped>
@import '../../components/request-list.css';
.header { background: linear-gradient(120deg,#e2f6ef,#d8f0f3); }
.ticket + .ticket { margin-top: 22rpx; }
.address { margin-top: 8rpx; }
.hours { margin: 16rpx 0; font-size: 26rpx; }
</style>

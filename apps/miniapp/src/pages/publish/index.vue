<script setup lang="ts">
import FieldGuide from '@/components/FieldGuide.vue'
import { computed, ref } from 'vue'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { checkAvailability, errorText, listBookings, listVenues } from '@/api'
import { manager, audience, publishNotice, publishMeeting } from '@/admin-api'
import { addMinutes, meetingTimes, recipients, windowIssue, type Kind, type Roster, type Selection } from '@/admin-publishing'
import { requestId, type Attachment } from '@/office'
import { period } from '@/meetings'
import { slotIssue, type Venue, type BookingRow } from '@/venues'
import type { SentenceFields } from '@/sentence-fill'
import LeaveStamp from '@/components/LeaveStamp.vue'
import SentenceFill from '@/components/SentenceFill.vue'
import AdminAudience from '@/components/AdminAudience.vue'
import CampusButton from '@/components/CampusButton.vue'
import Attachments from '@/components/Attachments.vue'

const kind = ref<Kind>('notice'), meeting = computed(() => kind.value === 'meeting')
const owner = manager()?.id
const roster = ref<Roster>(), scope = ref<Selection>({ unitIds: [], userIds: [] })
const people = computed(() => recipients(roster.value?.users || [], scope.value))
const title = ref(''), body = ref(''), due = ref(''), textPlace = ref('')
const files = ref<Attachment[]>([]), uploading = ref(false)
const times = ref(meetingTimes(''))
const rooms = ref<Venue[]>([]), bookings = ref<BookingRow[]>([])
const modes = ['填写地点', '占用场馆', '关联预约']
const mode = ref(0), room = ref<Venue>(), booking = ref<BookingRow>()
const options = computed(() => mode.value === 1
  ? rooms.value.map(v => v.name + ' · ' + v.location + ' · ' + v.capacity + ' 人')
  : bookings.value.map(b => b.venueName + ' · ' + b.applicant + ' · ' + period(b.start,b.end)))
const place = computed(() => mode.value === 1 ? room.value?.name : mode.value === 2 ? booking.value?.venueName : textPlace.value.trim())
const sentence = computed(() => ({ title: title.value, place: place.value, ...times.value, venueId: mode.value === 1 ? room.value?.id : undefined }))
const preview = ref(false), busy = ref(false), error = ref(''), warning = ref(''), roomError = ref('')
let prior = '', key = '', active = true
function validOwner() { return !!owner && manager()?.id === owner }
function top() { uni.pageScrollTo({ scrollTop: 0, duration: 0 }) }
function editOrRefresh() {
  if (!preview.value) { void refresh(); return }
  preview.value = false
  error.value = ''
  top()
}
function choose(index: number) {
  if (mode.value === 1) room.value = rooms.value[index]
  else {
    const row = bookings.value[index]
    booking.value = row
    if (row) times.value = meetingTimes(row.start,row.end)
  }
}
function apply(change: SentenceFields) {
  if (change.title) title.value = change.title
  if (mode.value === 2) return
  if (change.venueId) {
    room.value = rooms.value.find(v => v.id === change.venueId)
    if (room.value) mode.value = 1
  } else if (change.place && mode.value === 0) textPlace.value = change.place
  for (const key of ['start','end','opens','closes'] as const) if (change[key]) times.value[key] = change[key]
}
async function refresh() {
  if (busy.value || !validOwner()) return
  busy.value = true
  preview.value = false
  error.value = roomError.value = ''
  try {
    const result = await audience(kind.value)
    if (meeting.value) {
      if (!result.now) throw new Error('未读到会议时间，请刷新后重试。')
      if (!roster.value) times.value = meetingTimes(addMinutes(result.now, 10))
      const fresh = await Promise.all([
        listVenues().catch(() => undefined), listBookings().catch(() => undefined)
      ])
      if (!fresh[0] || !fresh[1]) roomError.value = '部分场地信息读取失败，可重新加载名单与场地。'
      rooms.value = (fresh[0]?.venues || []).filter(r => r.enabled)
      const earliest = result.now.slice(0,16)
      bookings.value = (fresh[1] || []).filter(b => b.state === 'approved' && !b.meetingId && !b.direct && b.start >= earliest)
      room.value = rooms.value.find(r => r.id === room.value?.id)
      booking.value = bookings.value.find(b => b.id === booking.value?.id)
    } else if (!due.value) due.value = result.today
    if (!validOwner()) return
    const units = new Set(result.units.map(u => u.id)), users = new Set(result.users.map(u => u.id))
    scope.value = { unitIds: scope.value.unitIds.filter(id => units.has(id)), userIds: scope.value.userIds.filter(id => users.has(id)) }
    roster.value = result
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}
async function review() {
  if (!roster.value || busy.value || uploading.value || !validOwner()) return
  error.value = warning.value = ''
  const count = people.value.length
  if (!title.value.trim()) { error.value = meeting.value ? '请填写会议主题。' : '请填写通知标题。'; return }
  if (count < 1 || count > 10000) { error.value = '请选择 1 至 10000 名人员。'; return }
  if (meeting.value) {
    error.value = windowIssue(times.value, roster.value.now!)
    if (error.value) return
    if (!place.value) { error.value = '请确认会议地点。'; return }
    if (mode.value === 2) {
      const b = booking.value
      if (!b || times.value.start < b.start || times.value.end > b.end || count > b.people) {
        error.value = '会议时段或人数超出预约范围，请调整后重试。'; return
      }
    }
    if (mode.value === 1 && room.value) {
      const { start, end } = times.value
      const slot = { venueId: room.value.id, start, end, people: count }
      error.value = slotIssue(slot,room.value.capacity)
      if (error.value) return
      busy.value = true
      try {
        const result = await checkAvailability(slot)
        if (!result.available) { error.value = result.reason || '场馆不可用，请调整。'; return }
        if (result.pending) warning.value = '同时段有 ' + result.pending + ' 笔预约待审批。发布后本次会议将优先占用场馆。'
      } catch (e) { error.value = errorText(e); return }
      finally { busy.value = false }
    }
  } else if (!body.value.trim() || !due.value || due.value < roster.value.today || due.value > '2099-12-31') {
    error.value = '请填写通知正文，截止日期不能早于今天。'; return
  }
  preview.value = true
  top()
}
async function send() {
  if (!preview.value || busy.value || uploading.value || !validOwner()) return
  busy.value = true
  error.value = ''
  const base = { title: title.value.trim(), ...scope.value, recipientIds: people.value.map(u => u.id),
    attachmentIds: files.value.map(f => f.id) }
  const agenda = { ...base, place: place.value || '', note: body.value.trim(), ...times.value,
    ...(mode.value === 1 ? { venueId: room.value?.id } : mode.value === 2 ? { bookingId: booking.value?.id } : {}) }
  const memo = { ...base, body: body.value.trim(), due: due.value }
  // 超时重试相同内容必须沿用原请求号，避免重复发通知、创建会议或占用场馆。
  const serialized = JSON.stringify(meeting.value ? agenda : memo)
  if (serialized !== prior) { key = requestId(); prior = serialized }
  try {
    const row = meeting.value ? await publishMeeting({ ...agenda, requestId: key }) : await publishNotice({ ...memo, requestId: key })
    if (!active || !validOwner()) return
    uni.redirectTo({ url: '/pages/publication/index?kind=' + kind.value + '&id=' + row.id })
  } catch (e) {
    error.value = errorText(e)
    if ((e as { status?: number }).status === 409) { preview.value = false; error.value += ' 请刷新名单并重新核对。' }
  } finally { busy.value = false }
}
onLoad(q => {
  if (!owner) { error.value = '当前账号没有发布权限。'; return }
  kind.value = q?.kind === 'meeting' ? 'meeting' : 'notice'
  uni.setNavigationBarTitle({ title: meeting.value ? '发起会议' : '发布行政通知' })
  void refresh()
})
onHide(() => { active = false })
onUnload(() => { active = false })
onShow(() => {
  active = true
  if (!validOwner()) { roster.value = undefined; error.value = '请使用原发布账号重新进入。' }
})
</script>
<template>
  <view class="sheet">
    <template v-if="roster">
      <template v-if="!preview">
        <SentenceFill v-if="meeting" mode="meeting" :current="sentence" :venues="rooms"
          :meeting-mode="mode === 1 ? 'venue' : mode === 2 ? 'booking' : 'text'" :disabled="busy" @apply="apply" />
        <view class="card">
          <view class="between"><text class="heading">{{ meeting ? '会议安排' : '通知内容' }}</text><text class="hint">北京时间</text></view>
          <FieldGuide :fields="[['publish-title','标题',title], ['publish-body','通知正文',meeting||body]]" />
        <label class="field">{{ meeting ? '会议主题' : '通知标题' }}
            <input id="publish-title" v-model="title" maxlength="100" :disabled="busy" :placeholder="meeting ? '如 教学工作例会' : '如 期末材料提交安排'" />
          </label>
          <template v-if="meeting">
            <view class="modes row">
              <button v-for="(item,i) in modes" :key="item" :class="{ selected: i === mode }" :disabled="busy" @tap="mode = i">{{ item }}</button>
            </view>
            <template v-if="mode === 0">
              <label class="field">会议地点<input id="publish-place" v-model="textPlace" maxlength="120" :disabled="busy" placeholder="如 线上会议或校外地点" /></label>
              <view class="hint">手填地点不会占用校内场馆。</view>
            </template>
            <template v-else>
              <picker v-if="options.length" :range="options" :disabled="busy" @change="choose(Number($event.detail.value))">
                <view class="between picker"><text>{{ place || (mode === 1 ? '请选择场馆' : '请选择已批准预约') }}</text><view class="chevron" /></view>
              </picker>
              <view v-else class="notice warning">{{ mode === 1 ? '暂无开放场馆' : '暂无可关联的已批准预约' }}</view>
              <view v-if="mode === 1 && room" class="hint">{{ room.location }} · 容纳 {{ room.capacity }} 人</view>
              <view v-if="mode === 2 && booking" class="hint">{{ booking.applicant }} · {{ period(booking.start,booking.end) }} · {{ booking.people }} 人</view>
              <view v-if="roomError" class="error">{{ roomError }}</view>
            </template>
            <LeaveStamp v-model="times.start" label="开始时间" name="publish-start" :disabled="busy" />
            <LeaveStamp v-model="times.end" label="结束时间" name="publish-end" :disabled="busy" />
            <view class="between time"><text>签到时段</text>
              <button class="link" :disabled="busy" @tap="times = meetingTimes(times.start,times.end)">按会前 15 分钟重设</button>
            </view>
            <LeaveStamp v-model="times.opens" label="开放签到" name="publish-opens" :disabled="busy" />
            <LeaveStamp v-model="times.closes" label="签到截止" name="publish-closes" :disabled="busy" />
          </template>
          <label class="field">{{ meeting ? '会议说明（选填）' : '通知正文' }}
            <textarea id="publish-body" v-model="body" :maxlength="meeting ? 2000 : 5000" :disabled="busy" :placeholder="meeting ? '如 携带教研材料' : '填写通知和回执要求'" />
          </label>
          <template v-if="!meeting">
            <view class="field">回执截止日期</view>
            <picker mode="date" :value="due" :start="roster.today" end="2099-12-31" :disabled="busy" @change="due = String($event.detail.value)">
              <view class="between picker"><text>{{ due }}（含当天）</text><view class="chevron" /></view>
            </picker>
          </template>
        </view>
      </template>
      <view v-else class="card">
        <view class="between"><view class="heading">核对发布内容</view><text class="state">{{ people.length }} 人</text></view>
        <view class="heading wrap summary">{{ title }}</view>
        <template v-if="meeting">
          <view class="wrap">{{ place }} · {{ modes[mode] }}</view>
          <view class="hint">会议 {{ period(times.start,times.end) }}</view>
          <view class="hint">签到 {{ period(times.opens,times.closes) }}</view>
        </template>
        <view v-else class="hint">回执截止 {{ due }}</view>
        <view v-if="body" class="wrap summary">{{ body }}</view>
        <view v-if="warning" class="notice warning">{{ warning }}</view>
      </view>
      <view v-if="!preview || files.length" class="card">
        <Attachments :files="files" :editable="!preview" :disabled="busy" :capacity="5"
          :heading="meeting ? '会议材料' : '通知附件'" file-hint="选填，最多 5 份。"
          @change="files = $event" @busy="uploading = $event" />
      </view>
      <AdminAudience v-model="scope" :roster="roster" :frozen="preview || busy" />
    </template>
    <view v-if="error" class="error">{{ error }}</view>
    <view v-if="!roster && busy" class="empty hint">读取可选人员…</view>
    <view class="actions">
      <CampusButton v-if="roster" :loading="busy" :disabled="uploading" @click="preview ? send() : review()">{{ preview ? '确认发布' : '预览与核对' }}</CampusButton>
      <button v-if="owner" class="link modify" :disabled="busy || uploading" @tap="editOrRefresh">{{ preview ? '返回修改' : meeting ? '刷新名单与场地' : '刷新名单' }}</button>
    </view>
  </view>
</template>
<style scoped>
.picker { padding: 20rpx; background: #f5f8f8; margin-top: 12rpx; border: 1px solid var(--line); border-radius: 14rpx; }
.modes { margin-top: 28rpx; gap: 8rpx; }
.modes button { flex: 1; text-align: center; font-size: 26rpx; padding: 16rpx 0; border-radius: 14rpx; background: #f5f8f8; }
.modes .selected { background: var(--brand); color: white; }
.time { font-weight: 600; margin-top: 28rpx; }
.modify { text-align: center; padding: 24rpx 0; }
.summary { margin: 18rpx 0; }
</style>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { onHide, onLoad, onPullDownRefresh, onShow, onUnload } from '@dcloudio/uni-app'
import { errorText } from '@/api'
import { announcement, attendance, manager, remind } from '@/admin-api'
import { canRemind, phases, statuses, nextPhase, type HostDetail, type SentDetail } from '@/admin-publishing'
import { localTime, requestId } from '@/office'
import { confirmAction } from '@/routing'
import { period } from '@/meetings'
import CampusButton from '@/components/CampusButton.vue'
import MeetingDisplay from '@/components/MeetingDisplay.vue'
import Attachments from '@/components/Attachments.vue'
import MeetingContents from '@/components/MeetingContents.vue'

let id = 0, meeting = false, revision = 0, retryKey = '', retryTarget = ''
let timer: ReturnType<typeof setTimeout>
const owner = manager()?.id
const notice = ref<SentDetail>(), host = ref<HostDetail>()
const busy = ref(false), showCode = ref(false), error = ref(''), result = ref('')
const query = ref(''), pending = ref(false), selected = ref<number[]>([]), limit = ref(50)
const item = computed(() => notice.value || host.value)
const eligible = computed(() => notice.value?.recipients.filter(canRemind).map(p => p.id) || [])
const stats = computed(() => {
  const h = host.value, n = notice.value
  return h ? [['应到', h.total],['准时',h.present],['迟到',h.late],h.phase === 'closed' ? ['缺席',h.absent] : ['待签到',h.pending]]
    : n ? [['应收',n.total],['已读',n.readCount],['未读',n.total - n.readCount],['待回执',n.total - n.ackCount]] : []
})
const records = computed(() => {
  const list = host.value?.attendees.map(p => ({
    ...p, done: !!p.signedAt, label: statuses[p.status], detail: p.signedAt?.replace('T',' '), selectable: false,
  })) || notice.value?.recipients.map(p => ({
    ...p, done: !!p.ackAt, label: p.ackAt ? '已回执' : !p.available ? '不可送达' : p.readAt ? '已读待回执' : '未读',
    detail: p.ackAt ? localTime(p.ackAt) : p.remindCount ? '已催 ' + p.remindCount + ' 次' : '', selectable: canRemind(p),
  })) || []
  const term = query.value.trim().toLowerCase()
  return list.filter(p => (!pending.value || !p.done) && (p.name + ' ' + p.unitName).toLowerCase().includes(term))
})
const visible = computed(() => records.value.slice(0,limit.value).map(p => ({ ...p, chosen: selected.value.includes(p.id) })))
watch([pending,query], () => { limit.value = 50 })
function toggle(personId: number) {
  if (busy.value || !eligible.value.includes(personId)) return
  const prior = selected.value
  selected.value = prior.includes(personId) ? prior.filter(i => i !== personId) : [...prior,personId]
}
function stop() {
  ++revision
  clearTimeout(timer)
  showCode.value = false
  busy.value = false
}
async function refresh() {
  if (busy.value || showCode.value) return
  stop()
  const ticket = revision
  error.value = ''
  selected.value = []
  notice.value = host.value = undefined
  if (!owner || manager()?.id !== owner || !Number.isSafeInteger(id) || id <= 0) {
    error.value = '请使用发布账号从原列表进入。'; return
  }
  busy.value = true
  try {
    if (meeting) {
      const row = await attendance(id)
      if (ticket !== revision) return
      host.value = row
      const delay = nextPhase(row)
      if (Number.isFinite(delay)) timer = setTimeout(refresh, delay)
    } else {
      const row = await announcement(id)
      if (ticket === revision) notice.value = row
    }
  } catch (e) { if (ticket === revision) error.value = errorText(e) }
  finally { if (ticket === revision) busy.value = false }
}
function display(value: boolean) {
  clearTimeout(timer)
  showCode.value = value
  if (!value) void refresh()
  uni.pageScrollTo({ scrollTop: 0, duration: 0 })
}
async function nudge() {
  const row = notice.value
  if (!row || busy.value || !eligible.value.length || manager()?.id !== owner) return
  const ticket = revision
  const ids = selected.value.length ? selected.value.slice() : eligible.value.slice()
  error.value = result.value = ''
  busy.value = true
  try {
    if (!await confirmAction('催办未回执人员', '「' + row.title + '」\n提醒' + (selected.value.length ? '已选的 ' : '全部可催办的 ') + ids.length + ' 人。已回执及失效账号将自动跳过。', '催办')) return
    if (ticket !== revision || manager()?.id !== owner) return
    const target = ids.sort((a,b) => a-b).join(',')
    if (retryTarget !== target) { retryTarget = target; retryKey = requestId() }
    const r = await remind(id,retryKey,ids)
    if (ticket !== revision) return
    notice.value = r.detail
    result.value = '已提醒 ' + r.sent + ' 人。'
    selected.value = []
    retryTarget = ''
  } catch (e) {
    if (ticket !== revision) return
    if ((e as {status?:number}).status === 403) notice.value = undefined
    error.value = errorText(e)
  } finally { if (ticket === revision) busy.value = false }
}
onLoad(q => {
  id = Number(q?.id)
  meeting = q?.kind === 'meeting'
  uni.setNavigationBarTitle({ title: meeting ? '会议与签到' : '通知与回执' })
})
onShow(refresh)
onHide(stop)
onUnload(stop)
onPullDownRefresh(async () => { try { await refresh() } finally { uni.stopPullDownRefresh() } })
</script>
<template>
  <view class="sheet">
    <MeetingDisplay v-if="showCode && host" :item="host" @close="display(false)" />
    <template v-else-if="item">
      <view class="card">
        <view class="between"><text class="address">{{ item.no }}</text>
          <text v-if="host" class="state">{{ phases[host.phase] }}</text>
          <text v-if="notice" class="state">已回执 {{ notice.ackCount }} / {{ notice.total }}</text>
        </view>
        <view class="heading wrap subject">{{ item.title }}</view>
        <template v-if="notice">
          <view class="hint">回执截止 {{ notice.due }} · 已催办 {{ notice.remindCount }} 次</view>
          <view class="wrap text">{{ notice.body }}</view>
        </template>
        <template v-if="host">
          <view class="wrap text">{{ host.place }}</view>
          <view class="hint">会议 {{ period(host.start,host.end) }}</view>
          <view class="hint">签到 {{ period(host.opens,host.closes) }}</view>
          <view v-if="host.note" class="wrap text">{{ host.note }}</view>
        </template>
        <view class="row stats">
          <view v-for="pair in stats" :key="pair[0]"><view class="value">{{ pair[1] }}</view><text class="hint">{{ pair[0] }}</text></view>
        </view>
        <CampusButton v-if="host && host.phase === 'open'" id="host-display" @click="display(true)">出示动态签到码</CampusButton>
        <template v-if="notice && eligible.length">
          <CampusButton id="remind" :loading="busy" @click="nudge">{{ selected.length ? '催办已选 ' + selected.length + ' 人' : '催办全部未回执人员 · ' + eligible.length + ' 人' }}</CampusButton>
          <view class="hint tip">在下方勾选可单独催办。搜索仅筛选名单，不影响已选范围。</view>
        </template>
        <view v-if="result" class="notice">{{ result }}</view>
        <view v-if="error" class="error">{{ error }}</view>
      </view>
      <view v-if="notice?.files?.length" class="card">
        <Attachments :files="notice.files" heading="通知附件" />
      </view>
      <MeetingContents v-if="host" :item="host" />
      <view class="card">
        <view class="between">
          <text class="heading">{{ host ? '出勤' : '回执' }}明细</text>
          <button class="link" :disabled="busy" @tap="refresh">刷新</button>
        </view>
        <view class="row modes">
          <button :class="{ active: !pending }" @tap="pending = false">全部</button>
          <button :class="{ active: pending }" @tap="pending = true">{{ host ? '未签到' : '未回执' }}</button>
          <button v-if="selected.length" class="link" @tap="selected = []">取消勾选</button>
        </view>
        <input v-model="query" class="search" maxlength="60" placeholder="搜索姓名或部门" />
        <button v-for="p in visible" :key="p.id" :disabled="!p.selectable || busy" class="between person" :data-recipient="p.id" @tap="toggle(p.id)">
          <view class="row">
            <view v-if="p.selectable" class="check" :class="{ active: p.chosen }">{{ p.chosen ? '✓' : '' }}</view>
            <view><view>{{ p.name }}</view><view class="hint">{{ p.unitName }}</view></view>
          </view>
          <view class="right"><text class="state" :class="{ archived: p.done }">{{ p.label }}</text><view v-if="p.detail" class="address">{{ p.detail }}</view></view>
        </button>
        <view v-if="!visible.length" class="hint empty">没有符合条件的记录</view>
        <button v-if="records.length > visible.length" class="link more" @tap="limit += 50">查看更多</button>
      </view>
    </template>
    <view v-else class="card empty">
      <view :class="error ? 'error' : 'hint'">{{ error || '正在读取…' }}</view>
      <button v-if="error" class="link more" @tap="refresh">重新加载</button>
    </view>
  </view>
</template>
<style scoped>
.subject { margin: 18rpx 0; }
.text { margin: 16rpx 0; }
.stats { margin: 26rpx 0; border-radius: 18rpx; padding: 20rpx 0; background: #eff8f5; }
.stats > view { flex: 1; text-align: center; }
.value { color: var(--brand); font-weight: 700; font-size: 36rpx; }
.tip { margin-top: 16rpx; }
.modes { margin: 24rpx 0 16rpx; gap: 10rpx; }
.modes button { padding: 12rpx 24rpx; border-radius: 14rpx; color: var(--muted); }
.modes .active, .check.active { color: white; background: var(--brand); }
.search { width: 100%; box-sizing: border-box; border-radius: 14rpx; padding: 0 22rpx; background: #f5f8f8; height: 78rpx; }
.person { width: 100%; padding: 23rpx 0; border-bottom: 1px solid var(--line); }
.person[disabled] { color: var(--ink); }
.check { width: 38rpx; height: 38rpx; border: 1px solid var(--line); margin-right: 16rpx; text-align: center; line-height: 36rpx; border-radius: 10rpx; }
.right { text-align: right; }
.more { padding: 20rpx; text-align: center; }
</style>

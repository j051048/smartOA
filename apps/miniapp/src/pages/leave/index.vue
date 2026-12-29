<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { errorText, getLeave, leaveAction, requireUser } from '@/api'
import { localTime } from '@/office'
import { actionIssue, actionNames, calendarMinutes, duration, eventNames, leaveLabel, rangeLabel, type Leave, type LeaveAction, type LeaveInput } from '@/leaves'
import { confirmAction, openCalendar } from '@/routing'
import LeaveForm from '@/components/LeaveForm.vue'
import LeaveStamp from '@/components/LeaveStamp.vue'

let id = 0
const creating = ref(false)
const item = ref<Leave>()
const history = computed(() => item.value?.events.slice().reverse() || [])
const last = computed(() => history.value[0])
const busy = ref(false)
const stale = ref(false)
const error = ref('')
const action = ref<LeaveAction>()
const note = ref('')
const actual = ref('')
const hasCalendar = computed(() => item.value?.mine && ['approved', 'closing', 'closed'].includes(item.value.state))
const reason = computed(() => action.value === 'return' || action.value === 'sendBack')
const hints: Partial<Record<LeaveAction,string>> = {
  withdraw: '撤回后释放请假时段，需重新发起才能再次申请。',
  approve: '批准后将自动写入申请人的个人日程。',
  return: '退回后申请人可修改重提，原申请和意见会保留。',
  report: '请如实填写返岗时间。提前返岗须经部门负责人确认，晚返岗不自动延长假期。',
  confirm: '确认后将按实际返岗时间更新日程，最晚计至原请假结束时间。',
  sendBack: '申请人需重新提交销假。原批准的请假时段将保留。',
}
function reset() {
  action.value = undefined
  error.value = note.value = actual.value = ''
  stale.value = false
}
function saved(result: Leave) {
  item.value = result
  id = result.id
  creating.value = false
  reset()
  uni.setNavigationBarTitle({ title: '请假详情' })
  uni.pageScrollTo({ scrollTop: 0, duration: 150 })
  uni.showToast({ title: '已提交', icon: 'success' })
}
async function refresh() {
  if (!requireUser() || busy.value || creating.value) return
  if (action.value && !await confirmAction('刷新请假详情', '将清除尚未提交的内容。', '刷新', true)) return
  busy.value = true
  item.value = undefined
  reset()
  try {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('请从请假管理页面重新进入。')
    item.value = await getLeave(id)
  } catch (e) {
    error.value = errorText(e)
  } finally { busy.value = false }
}
function select(key: LeaveAction) {
  reset()
  action.value = key
  if (item.value && key === 'report') actual.value = item.value.end < item.value.now ? item.value.end : item.value.now
  if (key === 'resubmit') uni.pageScrollTo({ scrollTop: 0, duration: 150 })
}
async function commit() {
  const row = item.value
  const step = action.value
  if (!row || !step || step === 'resubmit' || busy.value || stale.value) return
  busy.value = true
  error.value = ''
  try {
    const common = { version: row.version, note: note.value.trim() }
    const input: LeaveInput = step === 'report' ? { ...common, action: step, actualEnd: actual.value } : { ...common, action: step }
    if (step === 'report') {
      const latest = await getLeave(row.id)
      if (latest.version !== row.version) { stale.value = true; error.value = '申请已更新，请刷新后再处理。'; return }
      row.now = latest.now
    }
    error.value = actionIssue(row, input)
    if (error.value) return
    const actualEnd = step === 'report' ? actual.value : step === 'confirm' ? row.actualEnd : ''
    const summary = actualEnd ? '实际返岗 ' + actualEnd.replace('T',' ') : row.applicant + ' · ' + rangeLabel(row,true)
    if (!await confirmAction(actionNames[step], summary + '。' + hints[step], '确认', reason.value || step === 'withdraw')) return
    saved(await leaveAction(row.id, input))
  } catch (e) {
    const status = (e as {status?:number})?.status
    if (status === 403) item.value = undefined
    stale.value = status === 409
    error.value = errorText(e)
  } finally { busy.value = false }
}
onLoad(query => {
  const user = requireUser()
  if (!user) return
  if (query?.new === '1') {
    if (!user.roles.includes('teacher')) { error.value = '仅教师可提交请假申请。'; return }
    creating.value = true
    uni.setNavigationBarTitle({ title: '发起请假' })
  } else id = Number(query?.id)
})
onShow(() => {
  if (!creating.value && !action.value && (id || !error.value)) void refresh()
})
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <LeaveForm v-if="creating || action === 'resubmit'" :prior="item" @saved="saved" @cancel="reset" @reload="refresh" />
    <view v-else-if="!item" class="card">
      <view :class="error ? 'error' : 'hint'">{{ error || '正在读取请假记录…' }}</view>
      <button v-if="error && id" class="link actions" @tap="refresh">重新读取</button>
    </view>
    <template v-else>
      <view id="leave-summary" class="card summary">
        <view class="between">
          <view class="row heading"><image src="/static/desk-clock.png" />{{ item.applicant }} · {{ item.kind }}</view>
          <text id="leave-state" class="state" :class="{ rejected: item.state === 'returned', archived: item.state === 'closed' }">{{ leaveLabel(item) }}</text>
        </view>
        <view id="leave-no" class="address">{{ item.no }} · 第 {{ item.revision }} 版</view>
        <view class="period">{{ rangeLabel(item, true) }}</view>
        <view class="hint">申请 {{ duration(item.minutes) }} · 北京时间</view>
        <view v-if="item.actualEnd" class="returning">实际返岗　{{ item.actualEnd.replace('T', ' ') }}</view>
        <view v-if="item.state === 'closed'" class="hint">日历有效时长　{{ duration(calendarMinutes(item)) }}</view>
        <view class="between bottom">
          <button id="leave-refresh" class="link" hover-class="pressed" :disabled="busy" @tap="refresh">刷新进度</button>
          <button v-if="hasCalendar && !action" id="leave-calendar" class="link" hover-class="pressed" @tap="openCalendar(item.start.slice(0,10))">查看个人日程 ›</button>
        </view>
      </view>
      <view class="card">
        <view class="between"><text class="heading">申请详情</text><text class="hint">{{ item.unitName }}</text></view>
        <view class="wrap body">{{ item.reason }}</view>
        <view class="hint wrap">审批人　{{ item.approver }}</view>
        <view v-if="last && (last.action === 'return' || last.action === 'sendBack')" class="notice warning wrap">退回原因　{{ last.note }}</view>
        <view v-if="item.state === 'closing' && item.mine" class="notice">销假已提交。负责人确认前，日历仍保留原批准时段。</view>
        <view v-else-if="item.state === 'approved' && item.mine && !item.actions.includes('report')" class="notice">请假开始并实际返岗后，可在此刷新进度并申请销假。</view>
        <view v-else-if="item.state === 'closed' && item.mine" class="notice">销假已确认，个人日程已更新。</view>
        <view v-if="item.actions.length && !action" class="row buttons">
          <button v-for="key in item.actions" :key="key" :id="'leave-act-' + key" class="button"
            :class="{ secondary: ['return','withdraw','sendBack'].includes(key) }" hover-class="pressed" @tap="select(key)">{{ actionNames[key] }}</button>
        </view>
      </view>
      <view v-if="action" class="card">
        <view class="heading">{{ actionNames[action] }}</view>
        <view class="hint body">{{ hints[action] }}</view>
        <LeaveStamp v-if="action === 'report'" name="leave-actual" label="实际返岗时间（北京时间）" v-model="actual" :disabled="busy || stale" />
        <label id="leave-note" class="field">{{ reason ? '退回原因' : '说明（选填）' }}
          <textarea v-model="note" maxlength="500" :disabled="busy || stale" :placeholder="reason ? '请说明退回原因和需要修改的内容' : '补充情况或处理意见'" />
        </label>
        <view v-if="error" class="error">{{ error }}</view>
        <button v-if="stale" class="link actions" @tap="refresh">刷新查看最新进度</button>
        <view class="row buttons">
          <button class="button secondary" :disabled="busy" @tap="reset">取消操作</button>
          <button id="leave-confirm" class="button" :disabled="busy || stale" hover-class="pressed" @tap="commit">{{ busy ? '请稍候…' : '确认提交' }}</button>
        </view>
      </view>
      <view class="card">
        <view class="heading">办理记录</view>
        <view v-for="event in history" :key="event.version" class="event" :data-version="event.version">
          <view class="between">
            <text class="link">{{ eventNames[event.action] }}</text><text class="hint">第 {{ event.revision }} 版</text>
          </view>
          <view class="address">{{ event.actor }} · {{ localTime(event.createdAt) }}</view>
          <view v-if="event.action === 'create' || event.action === 'resubmit'" class="hint">{{ event.kind }} · {{ rangeLabel(event,true) }}</view>
          <view v-if="event.action === 'report' && event.actualEnd" class="hint">实际返岗　{{ event.actualEnd.replace('T',' ') }}</view>
          <view v-if="event.note" class="wrap body">{{ event.note }}</view>
        </view>
      </view>
    </template>
  </view>
</template>
<style scoped>
@import '../../components/request-detail.css';
</style>

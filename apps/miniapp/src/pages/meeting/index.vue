<script setup lang="ts">
import { ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow, onUnload } from '@dcloudio/uni-app'
import { checkInMeeting, errorText, getMeeting, requireUser } from '@/api'
import { attendanceLabel, codeIssue, nextPhaseDelay, period, type MeetingDetail } from '@/meetings'
import { scanMeetingCode } from '@/scan-meeting'
import { refreshBadge } from '@/deskBadge'
import MeetingContents from '@/components/MeetingContents.vue'

let id = 0
let active = true
let timer: ReturnType<typeof setTimeout>
const detail = ref<MeetingDetail>()
const busy = ref(false)
const error = ref('')

function update(row: MeetingDetail) {
  if (!active) return
  detail.value = row
  clearTimeout(timer)
  const delay = nextPhaseDelay(row)
  if (delay) timer = setTimeout(refresh, delay)
}
async function refresh() {
  if (!requireUser() || busy.value) return
  if (!Number.isSafeInteger(id) || id <= 0) {
    error.value = '会议编号无效，请返回列表重试。'
    return
  }
  busy.value = true
  error.value = ''
  try { update(await getMeeting(id)) }
  catch (e) {
    detail.value = undefined
    error.value = errorText(e)
  } finally { busy.value = false }
}
async function scan() {
  const row = detail.value
  const actor = requireUser()
  if (!actor || !row || busy.value || row.status !== 'pending' || row.phase !== 'open') return
  busy.value = true
  clearTimeout(timer)
  error.value = ''
  try {
    const code = await scanMeetingCode()
    if (!active || !code || requireUser()?.id !== actor.id) return
    error.value = codeIssue(row.id, code)
    if (error.value) return
    update(await checkInMeeting(row.id, code))
    void refreshBadge()
  } catch (e) {
    error.value = errorText(e)
    if ((e as { status?: number })?.status === 403) detail.value = undefined
  } finally {
    busy.value = false
    if (active && detail.value?.status === 'pending') {
      // A scan or file chooser can outlive the sign-in window.
      const issue = error.value
      await refresh()
      if (detail.value?.status === 'pending' && !error.value) error.value = issue
    }
  }
}
onLoad(query => { id = Number(query?.id) })
onShow(refresh)
onUnload(() => { active = false; clearTimeout(timer) })
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view v-if="!detail" class="card empty">
      <view id="meeting-error" class="hint">{{ busy ? '正在读取会议…' : error }}</view>
      <button v-if="!busy" class="link retry" hover-class="pressed" @tap="refresh">重新加载</button>
    </view>
    <template v-else>
      <view class="card">
        <view class="between">
          <view class="row address"><image class="icon" src="/static/desk-meet.png" />{{ detail.no }}</view>
          <text class="state" :class="detail.status">{{ attendanceLabel(detail) }}</text>
        </view>
        <view id="meeting-title" class="title wrap">{{ detail.title }}</view>
        <view class="address">{{ detail.unitName }} · {{ detail.publisher }} 发布</view>
        <view class="line row"><text class="label">会议时间</text><text>{{ period(detail.start, detail.end) }}</text></view>
        <view class="row"><text class="label">会议地点</text><text class="wrap" user-select>{{ detail.place }}</text></view>
        <view v-if="detail.note" class="note wrap">{{ detail.note }}</view>
      </view>
      <view class="card">
        <view class="between"><text class="heading">我的签到</text><text class="address">北京时间</text></view>
        <view class="hint window">签到时段　{{ period(detail.opens, detail.closes) }}</view>
        <view v-if="detail.signedAt" id="meeting-receipt" class="notice between" :class="{ warning: detail.status === 'late' }">
          <text>{{ attendanceLabel(detail) }}</text><text>{{ detail.signedAt.replace('T', ' ') }}</text>
        </view>
        <view v-else-if="detail.phase === 'closed'" class="notice warning">签到已截止，未收到你的签到记录。</view>
        <view v-else-if="detail.phase === 'upcoming'" class="notice">签到尚未开放。到达会场后，请在规定时段内扫码签到。</view>
        <template v-else>
          <!-- #ifdef MP-WEIXIN -->
          <view class="hint">请扫描会场展示的二维码，识别成功后自动签到。</view>
          <!-- #endif -->
          <!-- #ifdef H5 -->
          <view class="hint">请选择会场最新的二维码图片，识别后自动签到。图片仅在本机读取。</view>
          <!-- #endif -->
          <button id="meeting-scan" class="scan row" hover-class="pressed" :disabled="busy" @tap="scan">
            <image class="icon" src="/static/desk-scan.png" />
            <!-- #ifdef MP-WEIXIN -->
            {{ busy ? '正在处理…' : '扫码签到' }}
            <!-- #endif -->
            <!-- #ifdef H5 -->
            {{ busy ? '正在处理…' : '选择签到码图片' }}
            <!-- #endif -->
          </button>
        </template>
        <view v-if="error" id="meeting-error" class="error">{{ error }}</view>
      </view>
      <MeetingContents :item="detail" />
    </template>
  </view>
</template>

<style scoped>
.icon { width: 38rpx; height: 38rpx; margin-right: 12rpx; }
.title { font-size: 38rpx; font-weight: 650; margin: 24rpx 0 12rpx; }
.state.pending { color: #6448af; background: #f0ecff; }
.state.present, #meeting-receipt { color: var(--brand); background: var(--mist); }
.state.late, .state.absent, #meeting-receipt.warning { color: #974519; background: #fff0df; }
.line { border-top: 1px solid var(--line); margin: 24rpx 0 12rpx; padding-top: 24rpx; }
.card .row { align-items: flex-start; font-size: 26rpx; }
.label { color: var(--muted); margin-right: 22rpx; flex-shrink: 0; }
.note { padding-top: 24rpx; line-height: 1.8; }
.window { margin-top: 22rpx; }
.scan.row { color: white; background: #7153bc; font-weight: 650; font-size: 30rpx; padding: 24rpx; border-radius: 20rpx; justify-content: center; align-items: center; margin-top: 28rpx; }
.scan[disabled] { opacity: .65; }
.retry { display: inline-block; margin-top: 24rpx; }
</style>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow, onUnload } from '@dcloudio/uni-app'
import { currentUser, decideMeetingTask, errorText, getMeetingTask, requireUser } from '@/api'
import { localTime, requestId, type Attachment } from '@/office'
import { confirmAction } from '@/routing'
import { refreshBadge } from '@/deskBadge'
import { taskActions, taskStatus, type MeetingTaskDetail, type TaskAction } from '../../../../shared/meeting-tasks'
import Attachments from '@/components/Attachments.vue'

const task = ref<MeetingTaskDetail>(), note = ref(''), files = ref<Attachment[]>([])
const busy = ref(false), uploading = ref(false), error = ref(''), conflict = ref(false)
const blocked = computed(() => busy.value || uploading.value || conflict.value)
const labels = { ...taskActions, assign: '分派任务', auto: '自动催办' }
const history = computed(() => (task.value?.events || []).slice().sort((a,b) => b.version - a.version))
const feedback = computed(() => task.value?.actions.includes('feedback'))
const review = computed(() => task.value?.actions.includes('accept'))
const remind = computed(() => task.value?.actions.includes('remind'))
const highlighted = computed(() => {
  const state = task.value?.state
  if (state === 'returned') return history.value.find(e => e.action === 'return')
  if (state === 'submitted') return history.value.find(e => e.action === 'feedback')
})
const rest = computed(() => history.value.filter(e => e !== highlighted.value))
let id = 0, owner = 0, active = true, last = '', key = ''
function current() { return active && !!owner && currentUser()?.id === owner }
function reset() {
  note.value = ''
  files.value = []
  last = ''
}
function fail(e: unknown) {
  const status = (e as { status?: number })?.status
  if (status === 403 || status === 404) {
    task.value = undefined
    reset()
    void refreshBadge()
  }
  if (status === 409) conflict.value = true
  error.value = errorText(e)
}
async function refresh() {
  if (busy.value || uploading.value || !requireUser()) return
  if (!current() || !Number.isSafeInteger(id) || id <= 0) {
    task.value = undefined
    reset()
    error.value = '请从当前账号的待办或会议页面重新进入。'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const row = await getMeetingTask(id)
    if (!current()) return
    const prior = task.value
    // 催办也会产生新版本。责任人仍可反馈时保留未提交的文字和附件。
    if (prior && row.version !== prior.version && !(prior.actions.includes('feedback') && row.actions.includes('feedback'))) reset()
    task.value = row
    conflict.value = false
  } catch (e) { if (current()) fail(e) }
  finally { busy.value = false }
}
async function act(action: Exclude<TaskAction,'reassign'>) {
  const row = task.value
  if (!row?.actions.includes(action) || blocked.value || !current()) return
  const text = note.value.trim()
  if (!text && (action === 'feedback' || action === 'return')) {
    error.value = action === 'feedback' ? '请填写落实情况。' : '请说明需要补充的内容。'
    return
  }
  const input = { action, version: row.version, note: text,
    ...(action === 'feedback' ? { attachmentIds: files.value.map(f => f.id) } : {}) }
  busy.value = true
  error.value = ''
  try {
    if (action !== 'feedback') {
      const prompt = action === 'accept' ? '通过后将结束此任务。' : action === 'return' ? '退回给' + row.assignee + '继续补充。' : '提醒' + row.assignee + '尽快提交反馈。'
      if (!await confirmAction(taskActions[action], '「' + row.title + '」\n' + prompt, taskActions[action], action === 'return') || !current()) return
    }
    const signature = JSON.stringify(input)
    if (signature !== last) { key = requestId(); last = signature }
    const updated = await decideMeetingTask(id, { ...input, requestId: key })
    if (!current()) return
    task.value = updated
    reset()
    void refreshBadge()
    uni.pageScrollTo({ scrollTop: 0, duration: 0 })
    uni.showToast({ title: { feedback: '已提交反馈', return: '已退回补充', accept: '已验收', remind: '已催办' }[action] })
  } catch (e) { if (current()) fail(e) }
  finally { busy.value = false }
}
onLoad(q => { id = Number(q?.id); owner = currentUser()?.id || 0 })
onShow(() => {
  // 选择聊天文件、相册和相机返回时也会触发 onShow。避免刷新将附件组件置为禁用，丢掉选择结果。
  if (!current() || !feedback.value || conflict.value) return refresh()
})
onUnload(() => { active = false })
onPullDownRefresh(async () => { try { await refresh() } finally { uni.stopPullDownRefresh() } })
</script>

<template>
  <view class="sheet">
    <view v-if="!task" class="card empty">
      <view :class="error ? 'error' : 'hint'">{{ error || '正在读取纪要任务…' }}</view>
      <button v-if="error" class="link" @tap="refresh">重新加载</button>
    </view>
    <template v-else>
      <view class="card">
        <view class="between">
          <text class="address">{{ task.meetingNo }}</text>
          <text id="task-state" class="state" :class="{ rejected: task.overdue || task.state === 'returned', archived: task.state === 'accepted' }">{{ taskStatus(task) }}</text>
        </view>
        <view class="heading wrap title">{{ task.title }}</view>
        <view class="hint wrap">{{ task.meetingTitle }} · {{ task.publisher }} 发布</view>
        <view class="between due"><text class="hint">责任人</text><text class="wrap">{{ task.unitName }} · {{ task.assignee }}</text></view>
        <view class="between"><text class="hint">落实期限</text><text :class="{ late: task.overdue }">{{ task.due }}（含当天）</text></view>
        <button v-if="feedback && !conflict" class="link update" :disabled="blocked" @tap="refresh">刷新任务进度</button>
        <view v-if="task.remindCount" class="hint">已催办 {{ task.remindCount }} 次 · 最近 {{ localTime(task.lastRemindAt) }}</view>
        <view v-if="task.actions.includes('reassign') && !task.available" class="notice warning">责任人已停用，请在 Web 端会议管理中改派。</view>
      </view>
      <view v-if="highlighted" class="card task-event">
        <view class="between"><text class="heading">{{ highlighted.action === 'return' ? '需补充的内容' : '落实反馈' }}</text><text class="hint">{{ localTime(highlighted.createdAt) }}</text></view>
        <view class="wrap text" user-select>{{ highlighted.note }}</view>
        <Attachments v-if="highlighted.files.length" :files="highlighted.files" heading="反馈附件" />
      </view>
      <view v-if="feedback || review || remind || error" class="card">
        <template v-if="feedback || review || remind">
          <label class="field">
            {{ feedback ? '落实情况' : review ? '验收意见' : '催办说明（选填）' }}
            <textarea id="task-note" v-model="note" :disabled="blocked" maxlength="1000" :cursor-spacing="24"
              :placeholder="feedback ? '请说明已完成的工作和结果' : review ? '如需退回，请写明补充要求' : '填写本次催办要求'" />
          </label>
          <view class="hint length">{{ note.length }} / 1000</view>
          <Attachments v-if="feedback" :files="files" editable :disabled="busy || conflict" :capacity="5"
            heading="反馈附件" file-hint="选填，最多 5 份。" @change="files = $event" @busy="uploading = $event" />
        </template>
        <view v-if="error" class="error">{{ error }}</view>
        <button v-if="conflict" class="link" :disabled="busy" @tap="refresh">刷新并核对最新进度</button>
        <view v-else class="row controls">
          <button v-if="feedback" id="task-feedback" :disabled="blocked" @tap="act('feedback')">提交反馈</button>
          <button v-if="remind" id="task-remind" :disabled="blocked" @tap="act('remind')">催办</button>
          <button v-if="task.actions.includes('return')" id="task-return" :disabled="blocked" @tap="act('return')">退回补充</button>
          <button v-if="review" id="task-accept" :disabled="blocked" @tap="act('accept')">验收通过</button>
        </view>
      </view>
      <view v-if="rest.length" class="card">
        <view class="heading">办理记录</view>
        <view v-for="event in rest" :key="event.version" class="task-event record">
          <view class="between"><text>{{ labels[event.action] }}</text><text class="hint">{{ localTime(event.createdAt) }}</text></view>
          <view class="hint wrap">{{ event.actor }} · 责任人 {{ event.assignee }} · {{ event.due }} 截止</view>
          <view v-if="event.note" class="wrap text" user-select>{{ event.note }}</view>
          <Attachments v-if="event.files.length" :files="event.files" heading="反馈附件" />
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.title { font-size: 36rpx; margin: 20rpx 0 10rpx; }
.due, .record { border-top: 1px solid var(--line); margin-top: 22rpx; padding-top: 18rpx; }
.between { gap: 16rpx; }
.between .hint { flex-shrink: 0; }
.late { color: #ad412a; }
.text { margin: 18rpx 0; line-height: 1.8; }
.field { margin-top: 0; }
.length { text-align: right; margin: 6rpx 0 18rpx; }
.controls { gap: 16rpx; margin-top: 20rpx; }
.controls button { flex: 1; border-radius: 16rpx; padding: 22rpx 0; text-align: center; background: var(--brand); color: white; font-weight: 600; }
.controls button[disabled] { opacity: .6; }
#task-return { background: #fff0df; color: #98490d; }
.link { margin-top: 22rpx; text-align: center; }
.link.update { text-align: right; font-size: 26rpx; padding: 8rpx 0; }
</style>

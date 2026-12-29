<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import Attachments from '@/components/Attachments.vue'
import { errorText, foodAction, getFood, getFoodBoard, requireUser } from '@/api'
import { localTime, type Attachment } from '@/office'
import { confirmAction } from '@/routing'
import { foodActions, foodStates, type FoodAction, type FoodDetail, type FoodHall } from '../../../../shared/food'
import { actionIssue, foodFields, foodInput } from '../../../../shared/food-forms'

const item = ref<FoodDetail>()
const action = ref<FoodAction>()
const hall = ref<FoodHall>()
const fields = ref(foodFields())
const hours = ref('24')
const files = ref<Attachment[]>([])
const busy = ref(false)
const uploading = ref(false)
const locked = computed(() => busy.value || uploading.value)
const error = ref('')
const issue = ref('')
const history = computed(() => item.value?.events.slice().reverse() ?? [])
const events = { ...foodActions, create: '提交记录', auto: '系统超时提醒' }
const steps = ['核实', '整改', '复核', '办结']
const current = computed(() => ['triage', 'rectify', 'verify', 'done'].indexOf(item.value?.state ?? ''))
const worker = computed(() => hall.value?.workers.find(w => w.id === fields.value.workerId))
const noteLabels = { assign: '核实意见', fix: '整改结果', reject: '退回原因', pass: '复核意见', remind: '' }
const tips = {
  assign: '填写现场核实情况和整改要求',
  fix: '说明处理措施、完成时间及整改效果',
  reject: '说明尚未达标的内容和需要补充的佐证',
  pass: '核对整改说明和照片后，填写验收结论',
  remind: '将向当前环节办理人发送催办提醒。',
}
let id = 0

function reset() {
  action.value = undefined
  fields.value = foodFields()
  hours.value = '24'
  files.value = []
  hall.value = undefined
  issue.value = ''
}
async function discard() {
  if (fields.value.note || fields.value.reply || fields.value.workerId || files.value.length) {
    if (!await confirmAction('放弃本次填写', '将清除尚未提交的内容和照片选择。', '放弃', true)) return false
  }
  reset()
  return true
}
function clear(message: string) {
  reset()
  item.value = undefined
  error.value = message
}
async function refresh() {
  if (locked.value || !requireUser()) return
  if (action.value && !await discard()) return
  busy.value = true
  clear('')
  try {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('记录编号无效。')
    const result = await getFood(id)
    if (result.id !== id) throw new Error('食安记录不匹配，请刷新后重试。')
    item.value = result
  } catch (e) { clear(errorText(e)) }
  finally { busy.value = false }
}
async function begin(step: FoodAction) {
  const row = item.value
  if (locked.value || !row?.actions.includes(step)) return
  reset()
  action.value = step
  if (step !== 'assign') return
  busy.value = true
  try {
    const board = await getFoodBoard()
    hall.value = board.halls.find(h => h.id === row.hallId)
    if (!hall.value?.workers.length) issue.value = '目前没有可选的整改负责人，请联系管理员。'
  } catch (e) { issue.value = errorText(e) }
  finally { busy.value = false }
}
async function commit() {
  const row = item.value
  const step = action.value
  if (!row || !step || locked.value) return
  const values = { ...fields.value, hours: /^\d+$/.test(hours.value) ? Number(hours.value) : 0 }
  issue.value = actionIssue(row, hall.value, step, values, files.value.length)
  if (issue.value) return
  const payload = foodInput(row, step, values, files.value.map(f => f.id))
  const prompt = {
    assign: '由' + worker.value?.name + '在 ' + values.hours + ' 小时内完成整改。',
    fix: '将提交整改结果和佐证照片，等待食安总监验收。',
    pass: '将办结此项问题，并向提交人反馈结果。',
    reject: '将退回食堂负责人重新整改。',
    remind: tips.remind,
  }
  busy.value = true
  try {
    if (!await confirmAction(foodActions[step], row.no + '。' + prompt[step], '确认', step === 'reject')) return
    const result = await foodAction(row.id, payload)
    reset()
    item.value = result
    uni.pageScrollTo({ scrollTop: 0, duration: 150 })
    uni.showToast({ title: step === 'remind' ? '已催办' : '已提交', icon: 'success' })
  } catch (e) {
    const status = (e as { status?: number })?.status
    if (status === 403 || status === 409) clear(errorText(e))
    else issue.value = errorText(e)
  } finally { busy.value = false }
}
onLoad(query => { id = Number(query?.id) })
onShow(() => { if (!action.value) void refresh() })
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view v-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="refresh">重新读取</button>
      <navigator class="link actions" url="/pages/food/index" open-type="redirect">查看食堂安全</navigator>
    </view>
    <view v-else-if="!item" class="hint empty">正在读取食安记录…</view>
    <template v-else>
      <view class="card" id="food-summary" :data-food-id="item.id" :data-food-state="item.state">
        <view class="row header">
          <image src="/static/desk-he.png" mode="aspectFit" />
          <view class="identity">
            <view class="heading wrap">{{ item.title }}</view>
            <view class="address">{{ item.hall }} · {{ item.no }}</view>
          </view>
          <text class="state" :class="{ rejected: item.overdue, archived: item.todo && !item.overdue }">{{ item.overdue ? '超时 · ' : '' }}{{ foodStates[item.state] }}</text>
        </view>
        <view v-if="current >= 0" class="steps">
          <view v-for="(name, i) in steps" :key="name" class="step" :class="{ reached: i <= current }">
            <view class="number">{{ i < current || current === 3 ? '✓' : i + 1 }}</view>{{ name }}
          </view>
        </view>
        <view class="facts">
          <view>提交时间　{{ localTime(item.createdAt) }}</view>
          <view v-if="item.worker">整改责任人　{{ item.worker }}</view>
          <view v-if="item.dueAt" :class="{ late: item.overdue }">办理截止　{{ localTime(item.dueAt) }}</view>
          <view v-if="item.reminders">已提醒　{{ item.reminders }} 次</view>
        </view>
        <view v-if="item.description" class="wrap description">{{ item.description }}</view>
        <view v-if="item.reply" class="notice wrap" id="food-reply"><view class="link">办理回复</view>{{ item.reply }}</view>
        <view v-if="!item.description && !item.events.length" class="hint description">当前岗位仅可查看办理进度。</view>
      </view>
      <view v-if="item.actions.length" class="card">
        <view v-if="!action">
          <view class="heading">办理事项</view>
          <view v-if="item.state === 'verify'" class="hint">请先核对下方记录中的整改结果和佐证照片。</view>
          <view class="row buttons">
            <button v-for="step in item.actions" :key="step" :id="'food-act-' + step" hover-class="pressed"
              class="primary" :class="{ reject: step === 'reject' }" :disabled="locked" @tap="begin(step)">{{ foodActions[step] }}</button>
          </view>
        </view>
        <template v-else>
          <view class="between">
            <view class="heading">{{ foodActions[action] }}</view>
            <button class="link" :disabled="locked" @tap="discard">取消</button>
          </view>
          <template v-if="action === 'assign'">
            <view class="field">整改负责人</view>
            <view v-if="busy && !hall" class="hint">正在读取本食堂可用人员…</view>
            <view v-else-if="hall" class="row choices">
              <button v-for="person in hall.workers" :key="person.id" :id="'food-worker-' + person.id"
                :disabled="locked" :class="{ chosen: fields.workerId === person.id }" @tap="fields.workerId = person.id">{{ person.name }}</button>
            </view>
            <label id="food-hours" class="field">整改时限（小时）
              <input v-model="hours" :disabled="locked" maxlength="3" type="number" placeholder="1 至 168 小时" />
            </label>
          </template>
          <view v-if="action === 'remind'" class="notice warning">{{ tips.remind }}</view>
          <label v-else id="food-note" class="field">{{ noteLabels[action] }}
            <textarea v-model="fields.note" :disabled="locked" maxlength="500" :placeholder="tips[action]" />
          </label>
          <label v-if="action === 'pass'" id="food-public-reply" class="field">回复提交人
            <textarea v-model="fields.reply" :disabled="locked" maxlength="200" placeholder="填写处理结果，不包含内部复核信息" />
          </label>
          <view v-if="action === 'fix'" class="field">
            <Attachments heading="整改佐证" :files="files" editable photos-only :disabled="locked"
              @change="files = $event" @busy="uploading = $event" />
          </view>
          <view v-if="issue" class="error">{{ issue }}</view>
          <view class="row buttons">
            <button id="food-confirm" class="primary" :class="{ reject: action === 'reject' }" :disabled="locked" hover-class="pressed" @tap="commit">
              {{ uploading ? '上传中…' : busy ? '请稍候…' : foodActions[action] }}
            </button>
          </view>
        </template>
      </view>
      <view v-if="history.length" class="card">
        <view class="heading">办理记录</view>
        <view v-for="(event, i) in history" :key="i" class="event">
          <view class="link">{{ events[event.action] || event.action }}</view>
          <view class="address">{{ event.actor ? event.actor + ' · ' : '' }}{{ localTime(event.createdAt) }}</view>
          <view v-if="event.note && event.note !== item.description" class="wrap description">{{ event.note }}</view>
          <view v-if="event.files.length" class="description">
            <Attachments :heading="event.action === 'fix' ? '整改佐证' : '现场照片'" :files="event.files" photos-only />
          </view>
        </view>
      </view>
      <button class="link bottom" :disabled="locked" @tap="refresh">刷新办理进度</button>
    </template>
  </view>
</template>

<style scoped>
.header { background: linear-gradient(120deg,#e0f6eb,#f0f9e4); margin: -28rpx -28rpx 0; padding: 24rpx; border-radius: 28rpx 28rpx 0 0; }
.header image { width: 90rpx; height: 90rpx; }
.identity { flex: 1; min-width: 0; margin: 0 14rpx; }
.steps { display: flex; text-align: center; margin-top: 24rpx; }
.step { position: relative; flex: 1; color: var(--muted); font-size: 25rpx; }
.step + .step::before { position: absolute; content: ''; top: 22rpx; right: calc(50% + 30rpx); width: calc(100% - 60rpx); height: 3rpx; background: #e0ebe5; }
.step.reached::before { background: #58ac8b; }
.number { height: 46rpx; width: 46rpx; margin: 0 auto 5rpx; line-height: 46rpx; background: #edf3f0; border-radius: 50%; }
.reached { color: var(--brand); font-weight: 650; }
.reached .number { color: white; background: var(--brand); }
.facts { margin-top: 24rpx; color: var(--muted); line-height: 1.75; font-size: 26rpx; }
.late { color: #9b4019; }
.description { margin-top: 16rpx; }
.choices { gap: 14rpx; margin-top: 14rpx; flex-wrap: wrap; }
.choices button { padding: 16rpx 24rpx; border-radius: 16rpx; background: #eff6f0; }
.choices .chosen { color: white; background: var(--brand); }
.buttons { gap: 16rpx; margin-top: 24rpx; }
.primary { flex: 1; padding: 22rpx 0; text-align: center; font-weight: 650; color: white; background: var(--brand); border-radius: 18rpx; }
.primary.reject { background: #fff0df; color: #98490d; }
.primary[disabled] { opacity: .6; }
.event { position: relative; margin-left: 10rpx; padding: 0 0 28rpx 28rpx; border-left: 3rpx solid #d4e9e1; }
.heading + .event { margin-top: 26rpx; }
.event:last-child { border-color: transparent; padding-bottom: 0; }
.event::before { position: absolute; left: -10rpx; top: 11rpx; width: 18rpx; height: 18rpx; content: ''; background: white; border-radius: 50%; border: 4rpx solid var(--brand); box-sizing: border-box; }
.bottom { margin: 30rpx auto; padding: 12rpx 20rpx; }
</style>

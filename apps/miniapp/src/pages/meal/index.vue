<script setup lang="ts">
import FieldGuide from '@/components/FieldGuide.vue'
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import Attachments from '@/components/Attachments.vue'
import { errorText, getMeal, remindMeal, requireUser, submitMeal } from '@/api'
import { refreshBadge } from '@/deskBadge'
import { appendObservation, mealIssue, mealStatus, quickNotes } from '@/meals'
import { localTime, type Attachment } from '@/office'
import { confirmAction, openFood } from '@/routing'
import { foodStates } from '../../../../shared/food'
import { mealNames, mealPeriods, mealPostNames, type MealDetail } from '../../../../shared/meals'

let id = 0
const item = ref<MealDetail>()
const note = ref('')
const abnormal = ref<boolean | null>(null)
const files = ref<Attachment[]>([])
const loading = ref(false)
const uploading = ref(false)
const locked = computed(() => loading.value || uploading.value)
const error = ref('')
const issue = ref('')
const caseLabel = computed(() => foodStates[item.value?.caseState as keyof typeof foodStates] ?? '查看办理进度')
const canSubmit = computed(() => item.value?.canSubmit && item.value.mine && !item.value.conflict && item.value.state === 'scheduled')
function addNote(text: string) {
  if (locked.value || abnormal.value !== false) return
  const next = appendObservation(note.value, text)
  if (next === note.value && !note.value.includes(text)) {
    uni.showToast({ title: '记录不能超过 500 字', icon: 'none' })
    return
  }
  note.value = next
  issue.value = ''
}
function clearForm() {
  note.value = ''
  abnormal.value = null
  files.value = []
  issue.value = ''
}
function unavailable(message: string) {
  error.value = message
  item.value = undefined
  clearForm()
}
async function refresh() {
  if (locked.value || !requireUser()) return
  if (!Number.isSafeInteger(id) || id <= 0) return unavailable('无效的陪餐安排，请从列表重新打开。')
  loading.value = true
  error.value = ''
  try {
    const row = await getMeal(id)
    if (!row.canSubmit || row.version !== item.value?.version) clearForm()
    item.value = row
  } catch (e) {
    const status = (e as {status?: number})?.status
    if (!item.value || status === 403 || status === 404) unavailable(errorText(e))
    else issue.value = errorText(e)
  } finally { loading.value = false }
}
async function save(remind: boolean) {
  const row = item.value
  if (!row || locked.value || (remind ? !row.canRemind : !canSubmit.value)) return
  const attachmentIds = files.value.map(f => f.id)
  issue.value = remind ? '' : mealIssue(row, abnormal.value, note.value, attachmentIds)
  if (issue.value) return
  const caption = row.hall + ' · ' + mealNames[row.meal]
  const hint = remind ? '将提醒该班次的陪餐人员填写记录。'
    : abnormal.value ? '提交后记录锁定，异常自动转交食品安全员核实，无需重复反馈。' : '请确认已实际陪餐，提交后记录锁定。'
  loading.value = true
  try {
    if (!await confirmAction(remind ? '催办陪餐' : '提交陪餐记录', caption + '。' + hint, remind ? '催办' : '提交')) return
    item.value = remind ? await remindMeal(id, { version: row.version })
      : await submitMeal(id, { version: row.version, abnormal: abnormal.value === true, note: note.value.trim(), attachmentIds })
    clearForm()
    uni.pageScrollTo({ scrollTop: 0, duration: 120 })
    uni.showToast({ title: remind ? '已发送催办' : '陪餐记录已提交', icon: 'success' })
    void refreshBadge()
  } catch (e) {
    const status = (e as {status?: number})?.status
    if (status === 403 || status === 404 || status === 409) unavailable(errorText(e))
    else issue.value = errorText(e)
  } finally { loading.value = false }
}
onLoad(query => { id = Number(query?.id) })
onShow(refresh)
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>
<template>
  <view class="sheet">
    <view v-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="refresh">重新读取</button>
      <navigator class="link actions" url="/pages/meals/index" open-type="redirect">查看陪餐安排</navigator>
    </view>
    <view v-else-if="!item" class="empty hint">正在读取陪餐记录…</view>
    <template v-else>
      <view class="card" id="meal-summary" :data-meal-id="item.id" :data-meal-state="item.state">
        <view class="row title">
          <image src="/static/desk-he.png" mode="aspectFit" />
          <view class="name">
            <view class="heading wrap">{{ item.hall }} · {{ mealNames[item.meal] }}</view>
            <view class="address">{{ item.date }}　{{ mealPeriods[item.meal] }}</view>
          </view>
          <text class="state" :class="{ rejected: (item.state === 'abnormal' && item.caseState !== 'done') || item.state === 'missed' || item.overdue || item.conflict, archived: item.state === 'submitted' || item.caseState === 'done' }">{{ mealStatus(item) }}</text>
        </view>
        <view class="between facts">
          <text v-if="item.person || item.mine" class="wrap">陪餐人员　{{ item.person || '本人' }}</text>
          <text v-else class="address">履职进度 · 人员信息已隐藏</text>
          <text v-if="item.reminders" class="address">已提醒 {{ item.reminders }} 次</text>
        </view>
        <view v-if="item.post" class="address">岗位　{{ mealPostNames[item.post] }}{{ item.changes ? ' · 已换班 ' + item.changes + ' 次' : '' }}</view>
        <view v-if="item.submittedAt" class="address">提交时间　{{ localTime(item.submittedAt) }}{{ item.lateSubmitted ? ' · 餐后补录' : '' }}</view>
        <view v-if="item.state === 'missed'" class="notice warning">当天未填报，已超过记录期限。</view>
        <view v-else-if="item.conflict" class="notice warning">该班次存在时间冲突，请联系食品安全员换班。调整前无法填报。</view>
        <view v-else-if="item.state === 'scheduled' && item.overdue" class="notice warning">餐次已结束，当天仍可由陪餐本人补录。</view>
        <view v-else-if="item.state === 'scheduled' && !canSubmit" class="notice">仅限排班当天由陪餐本人提交记录。</view>
        <button v-if="item.canRemind" id="meal-remind" class="primary" :disabled="locked" @tap="save(true)">催办陪餐记录</button>
        <view v-if="item.mine && item.state === 'scheduled' && !item.conflict && !item.overdue" class="address">如需换班，请提前联系食品安全员。</view>
      </view>
      <template v-if="canSubmit">
        <view class="card">
          <view class="heading">众小合 · 陪餐评价</view>
          <view class="row choices">
            <button id="meal-normal" :class="{ chosen: abnormal === false }" :disabled="locked" @tap="abnormal = false">总体满意</button>
            <button id="meal-abnormal" :class="{ chosen: abnormal === true }" :disabled="locked" @tap="abnormal = true">发现问题</button>
          </view>
          <FieldGuide :fields="[['meal-note','陪餐记录',note]]" />
        <label id="meal-note" class="field">
            <view class="between">陪餐记录<text class="hint">{{ note.length }} / 500</text></view>
            <textarea v-model="note" :disabled="locked" maxlength="500" :placeholder="abnormal ? '请写明发现问题的位置和具体情况' : '记录用餐环境、菜品情况与现场观察'" />
          </label>
          <view v-if="abnormal === false" class="row phrases">
            <button v-for="(text, i) in quickNotes" :key="text" :id="'meal-quick-' + i" :disabled="locked || note.includes(text)" @tap="addNote(text)">
              {{ note.includes(text) ? '✓' : '+' }} {{ text }}
            </button>
          </view>
          <view v-if="abnormal" class="notice warning">本次记录和照片将交由食品安全员核实，请避开就餐人员面部和个人信息。</view>
        </view>
        <view class="card">
          <Attachments heading="陪餐照片" :files="files" editable photos-only optional-photos :disabled="locked"
            @change="files = $event" @busy="uploading = $event" />
        </view>
      </template>
      <view v-else-if="item.note || item.files.length" class="card">
        <view class="heading">{{ item.state === 'abnormal' ? '发现问题' : '总体满意' }}</view>
        <view class="wrap record">{{ item.note }}</view>
        <Attachments v-if="item.files.length" heading="陪餐照片" photos-only :files="item.files" />
      </view>
      <view v-else-if="item.submittedAt" class="hint privacy">此处仅显示履职进度，不展示记录原文和照片。</view>
      <button v-if="item.caseId" id="meal-case" class="card between related" @tap="openFood(item.caseId)">
        <view><view class="heading">关联食安事项</view><view class="address">{{ item.caseNo }}</view></view>
        <view class="row link">{{ caseLabel }}<view class="chevron" /></view>
      </button>
      <view v-else-if="item.caseState" class="notice">关联食安事项 · {{ caseLabel }}</view>
      <view v-if="issue" class="error">{{ issue }}</view>
      <button v-if="canSubmit" id="meal-submit" class="primary" hover-class="pressed" :disabled="locked" @tap="save(false)">
        {{ uploading ? '上传中…' : loading ? '请稍候…' : abnormal ? '提交记录并转食安工单' : '提交陪餐记录' }}
      </button>
      <button v-else class="link bottom" :disabled="locked" @tap="refresh">刷新进度</button>
    </template>
  </view>
</template>

<style scoped>
.title { background: linear-gradient(115deg,#d9f4e5,#eef9de); margin: -28rpx -28rpx 0; padding: 26rpx 22rpx; border-radius: 28rpx 28rpx 0 0; }
.title image { width: 97rpx; height: 97rpx; }
.name { flex: 1; min-width: 0; margin: 0 14rpx; }
.name .address { margin-top: 6rpx; color: #416d58; }
.facts { margin: 22rpx 0 6rpx; gap: 14rpx; font-size: 27rpx; }
.choices { margin-top: 18rpx; gap: 16rpx; }
.choices button { flex: 1; padding: 19rpx 0; text-align: center; color: #41675b; border: 1px solid var(--line); border-radius: 16rpx; background: #f5f8f6; }
.choices .chosen { background: #e4f6ed; color: #095e4e; font-weight: 650; border-color: #118569; }
.choices #meal-abnormal.chosen { background: #fff2df; border-color: #ce7b32; color: #804918; }
.phrases { gap: 12rpx; margin-top: 16rpx; flex-wrap: wrap; }
.phrases button { background: #eaf6f1; color: var(--brand); font-size: 25rpx; padding: 12rpx 16rpx; border-radius: 14rpx; }
.phrases button[disabled] { color: #657976; }
.primary { margin-top: 24rpx; color: white; background: var(--brand); border-radius: 18rpx; padding: 23rpx 0; text-align: center; font-weight: 650; }
.primary[disabled] { opacity: .65; }
.related { width: 100%; margin-top: 20rpx; }
.record { margin: 16rpx 0; }
.chevron { margin: 0 5rpx 0 15rpx; }
.bottom { margin: 30rpx auto; padding: 14rpx 20rpx; }
.privacy { margin: 22rpx 6rpx; }
</style>

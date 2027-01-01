<script setup lang="ts">
import FieldGuide from '@/components/FieldGuide.vue'
import ProcessingResult from '@/components/ProcessingResult.vue'
import { repairReceipt } from '@/processing-result'
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import Attachments from '@/components/Attachments.vue'
import SentenceFill from '@/components/SentenceFill.vue'
import type { SentenceFields } from '@/sentence-fill'
import RepairActionPanel from '@/components/RepairAction.vue'
import { createRepair, currentUser, errorText, getRepair, remindRepair, toLogin } from '@/api'
import { formatCents } from '@/domain'
import { localTime, repairRole, requestId, type Attachment } from '@/office'
import { actionLabels, creationIssue, repairStates, type Repair, type RepairAction } from '@/repairs'
import { confirmAction, openDetail } from '@/routing'
import { currentAssignment, repairLanding, type RepairLanding } from '@/wechat'
import { deliveryIssue, deliveryLabels } from '../../../../shared/repair-service'

const eventLabels = { ...actionLabels, create: '提交报修', submit: '提交报账' }
const item = ref<Repair>()
const receiptVersion = ref<number>()
const creating = ref(false)
const title = ref('')
const place = ref('')
const description = ref('')
const files = ref<Attachment[]>([])
const uploading = ref(false)
const busy = ref(false)
const error = ref('')
const locked = computed(() => busy.value || uploading.value)
const history = computed(() => item.value?.events.slice().reverse() || [])
const latest = computed(() => history.value[0])
const currentQuote = computed(() => item.value?.amountCents ? history.value.find(e => e.action === 'quote') : undefined)
const panel = ref<InstanceType<typeof RepairActionPanel>>()
const dispatch = ref(false)
const followup = computed(() => item.value?.followup)
const stageName = (key: string) => repairStates[key as keyof typeof repairStates] ?? key
const linked = ref(false)
let target: RepairLanding | undefined
let invalid = false
let id = 0
let identity = ''
let request = ''

function applySentence(values: SentenceFields) {
  if (locked.value || !creating.value) return
  if (values.title) title.value = values.title
  if (values.place) place.value = values.place
  if (values.description) description.value = values.description
  error.value = ''
}

async function submit() {
  if (locked.value || !creating.value) return
  const data = { title: title.value.trim(), place: place.value.trim(), description: description.value.trim(),
    attachmentIds: files.value.map(f => f.id) }
  const key = JSON.stringify(data)
  if (key !== identity) {
    request = requestId()
    identity = key
  }
  const input = { ...data, requestId: request }
  error.value = creationIssue(input)
  if (error.value) return
  busy.value = true
  try {
    if (!await confirmAction('提交报修', data.title + ' · ' + data.place + '。提交后由行政安排维修人员。', '提交')) return
    const result = await createRepair(input)
    uni.redirectTo({ url: '/pages/repair/index?id=' + result.id })
  } catch (e) {
    error.value = errorText(e)
  } finally { busy.value = false }
}

function clearDetail(message: string) {
  item.value = undefined
  error.value = message
}
async function refresh(preserve = false) {
  if (invalid || busy.value || creating.value) return
  const user = currentUser()
  if (!user) { clearDetail(''); return toLogin(false, target) }
  if (!preserve && panel.value?.editing() && !await confirmAction('重新读取工单', '刷新将清除尚未提交的内容，是否继续？', '刷新', true)) return
  busy.value = true
  if (!preserve) clearDetail('')
  try {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('工单编号无效。')
    const latest = await getRepair(id, target?.assignment)
    if (latest.id !== id || target && !currentAssignment(target, user, latest))
      throw new Error('当前账号与本次派单不符。')
    if (!preserve || latest.version !== item.value?.version) item.value = latest
  } catch (e) {
    clearDetail(target && (e as {status?:number}).status === 403
      ? '此服务号链接已失效或当前账号无权查看。请核对派单和服务号绑定。' : errorText(e))
  } finally { busy.value = false }
}
async function remind() {
  const row = item.value
  if (!dispatch.value || !row?.followup.canRemind || busy.value || panel.value?.editing()) return
  busy.value = true
  try {
    if (!await confirmAction('确认催办', row.no + '。将通知本环节办理人，每个环节限手动催办一次。', '催办')) return
    item.value = await remindRepair(row.id, row.version)
    uni.showToast({ title: '催办已登记', icon: 'success' })
  } catch (e) { clearDetail(errorText(e)) }
  finally { busy.value = false }
}
function changed(next: Repair, action: RepairAction) {
  if (action === 'decline') {
    clearDetail('工单已退回行政重新派单。')
    if (getCurrentPages().length > 1) uni.navigateBack()
    else uni.redirectTo({ url: '/pages/repairs/index' })
    return
  }
  item.value = next
  receiptVersion.value = next.version
  uni.pageScrollTo({ scrollTop: 0, duration: 180 })
  uni.showToast({ title: '已提交', icon: 'success' })
}
onLoad(query => {
  linked.value = query?.assignment !== undefined
  if (linked.value) {
    target = repairLanding(query?.id, query?.assignment)
    if (!target || query?.new) {
      invalid = true
      error.value = '服务号工单链接无效。'
      return
    }
  }
  id = Number(query?.id)
  const user = currentUser()
  if (!user) return
  dispatch.value = repairRole(user) === 'dispatcher'
  if (query?.new === '1') {
    if (!user.roles.includes('teacher')) {
      error.value = '仅教师可提交报修。'
      return
    }
    creating.value = true
    uni.setNavigationBarTitle({ title: '发起报修' })
  }
})
onShow(() => {
  const editing = !!panel.value?.editing()
  if (!creating.value && (!editing || target) && (id || !error.value)) void refresh(editing)
})
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <navigator v-if="linked" class="link back" url="/pages/index/index" open-type="switchTab">‹ 工作台</navigator>
    <template v-if="creating">
      <SentenceFill mode="repair" :current="{ title, place, description }" :disabled="locked" @apply="applySentence" />
      <view class="card">
        <view class="row">
          <image class="tool" src="/static/repair.png" />
          <view class="heading">填写故障信息</view>
        </view>
        <FieldGuide :fields="[['repair-place','地点',place], ['repair-title','事项',title], ['repair-description','故障说明',description]]" />
        <label id="repair-place" class="field">报修地点
          <input v-model="place" :disabled="locked" maxlength="120" placeholder="例如，教学楼 302 教室" />
        </label>
        <label id="repair-title" class="field">报修事项
          <input v-model="title" :disabled="locked" maxlength="80" placeholder="例如，投影仪无法开机" />
        </label>
        <label id="repair-description" class="field">
          <view class="between">故障描述<text class="hint">{{ description.length }} / 1000</text></view>
          <textarea v-model="description" :disabled="locked" maxlength="1000" placeholder="请说明故障现象、发生时间和对教学的影响" />
        </label>
      </view>
      <view class="card">
        <Attachments heading="故障照片" :files="files" editable photos-only :disabled="locked"
          @change="files = $event" @busy="uploading = $event" />
      </view>
      <view v-if="error" class="error">{{ error }}</view>
      <button id="repair-submit" class="primary actions" :disabled="locked" hover-class="pressed" @tap="submit">{{ busy ? '请稍候…' : '提交报修' }}</button>
      <view class="hint caption">提交后可在「我的申请」查看进展。若涉及费用，将由使用部门负责人先行审批。</view>
    </template>
    <view v-else-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button v-if="!invalid" class="link actions" @tap="refresh()">重新读取</button>
    </view>
    <view v-else-if="!item" class="hint empty">正在读取工单…</view>
    <template v-else>
      <ProcessingResult v-if="receiptVersion===item.version" :result="repairReceipt(item)" :number="item.no" />
      <view class="card summary" id="repair-summary">
        <view class="between">
          <view class="row">
            <text class="state" :class="{ archived: item.todo }">{{ repairStates[item.state] }}</text>
            <text v-if="item.overdue" class="state rejected">已超时</text>
          </view>
          <button class="link" hover-class="pressed" @tap="refresh()">刷新</button>
        </view>
        <view class="heading caption wrap">{{ item.title }}</view>
        <view class="address">{{ item.no }} · {{ localTime(item.createdAt) }}</view>
        <view class="facts">
          <view>地点 · {{ item.place }}</view>
          <view>报修人 · {{ item.applicant }}（{{ item.unitName }}）</view>
          <view v-if="item.worker">维修方 · {{ item.worker }}</view>
          <view v-if="item.state === 'pricing' && item.approver">费用审批 · {{ item.approver }}</view>
        </view>
        <view class="wrap">{{ item.description }}</view>
        <view v-if="latest?.note && ['return','rework','pause','decline','reject','terminate','finish','progress'].includes(latest.action)" class="notice wrap">
          {{ eventLabels[latest.action] }} · {{ latest.note }}
        </view>
      </view>
      <view v-if="followup && (followup.dueAt || item.reminders?.length || dispatch && (followup.needsReassign || deliveryLabels[followup.delivery]))" id="repair-followup" class="card">
        <view class="between">
          <view class="heading">办理跟进</view>
          <button v-if="dispatch && followup.canRemind" id="repair-remind" class="link" :disabled="busy || !!panel?.editing()" @tap="remind">催办</button>
        </view>
        <view v-if="followup.dueAt" class="address">办理截止 {{ localTime(followup.dueAt) }} · 已提醒 {{ followup.count }} 次</view>
        <view v-if="dispatch && followup.declined" class="notice warning">请查看拒接原因并重新派单。</view>
        <view v-if="dispatch && followup.needsReassign" class="notice warning">原派单授权已失效，请核实维保资格并重新派单。</view>
        <view v-if="dispatch && deliveryLabels[followup.delivery]" class="notice" :class="{ warning: deliveryIssue(followup) }">
          {{ deliveryLabels[followup.delivery] }}{{ followup.reason ? ' · ' + followup.reason : '' }}
          <text v-if="followup.delivery === 'unknown'"> 请先联系维修方核实收件情况。</text>
        </view>
        <view v-for="r in item.reminders" :key="r.version + '-' + r.automatic" class="address" :data-repair-reminder="r.version">
          {{ localTime(r.createdAt) }}　{{ stageName(r.stage) }} · {{ r.automatic ? '系统超时提醒' : r.actor + ' 催办' }}
        </view>
      </view>
      <view v-if="item.amountCents" class="card">
        <view class="between">
          <text class="heading">维修报价 V{{ item.quoteVersion }}</text>
          <text class="link amount">¥{{ formatCents(item.amountCents) }}</text>
        </view>
        <template v-if="currentQuote">
          <view class="wrap caption">明细 · {{ currentQuote.note }}</view>
          <view class="hint wrap">依据 · {{ currentQuote.basis }}</view>
        </template>
        <view v-if="item.state === 'pricing'" class="notice warning">费用尚未批准，暂停施工。</view>
        <view v-if="item.budgetHint" class="notice">{{ item.budgetHint }}</view>
      </view>
      <view v-else-if="['working','accepting','closed'].includes(item.state)" class="card link">本次免费维修</view>
      <RepairActionPanel v-if="item.actions.length" :key="item.version" ref="panel" :item="item" @changed="changed" @invalid="clearDetail" />
      <view v-if="item.state === 'draft' && item.mine" class="card">
        <view class="heading">维修报账草稿</view>
        <view class="hint caption">工单和费用已关联，补齐发票等凭证后提交。</view>
        <navigator id="repair-bill" class="primary caption" :url="'/pages/precheck/index?repairId=' + item.id" hover-class="pressed">继续填写报账单</navigator>
      </view>
      <button v-else-if="item.claimId" class="card linked between" @tap="openDetail(item.claimId)">
        <view>
          <view class="link">关联报账 · {{ item.claimNo }}</view>
          <view class="hint">{{ item.claimState === 'archived' ? '已归档' : item.claimState === 'rejected' ? '已退回，待补件' : '审批中' }}</view>
        </view>
        <view class="chevron" />
      </button>
      <view class="card">
        <view class="heading">工单记录</view>
        <view v-for="event in history" :key="event.version" class="event">
          <view class="between">
            <view class="link">{{ eventLabels[event.action] || event.action }}</view>
            <text v-if="event.amountCents" class="cost">V{{ event.quoteVersion }} · ¥{{ formatCents(event.amountCents) }}</text>
          </view>
          <view class="address">{{ event.actor }} · {{ localTime(event.createdAt) }}</view>
          <view v-if="event.note" class="wrap caption">{{ event.note }}</view>
          <view v-if="event.basis" class="hint wrap">依据 · {{ event.basis }}</view>
          <view v-if="event.files.length" class="caption">
            <Attachments :heading="event.action === 'progress' ? '进度照片' : event.action === 'finish' ? '完工照片' : event.action === 'create' ? '故障照片' : '现场照片'" :files="event.files" />
          </view>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.back { margin-bottom: 18rpx; }
.tool { width: 54rpx; height: 54rpx; margin-right: 14rpx; }
.summary { background: linear-gradient(120deg, #e1f5ed, #faffff); }
.summary .heading { font-size: 36rpx; }
.state { background: white; margin-right: 10rpx; }
.state.archived { background: var(--brand); color: white; }
.facts { margin: 18rpx 0; color: #44615f; font-size: 26rpx; line-height: 1.75; overflow-wrap: anywhere; }
.amount { font-size: 34rpx; overflow-wrap: anywhere; }
.caption { margin-top: 18rpx; }
.primary { background: var(--brand); text-align: center; color: white; padding: 23rpx 10rpx; width: 100%; border-radius: 18rpx; font-weight: 600; }
.primary[disabled] { opacity: .6; }
.linked { width: 100%; text-align: left; }
.event { position: relative; margin-left: 10rpx; padding: 0 0 28rpx 29rpx; border-left: 3rpx solid #d4e9e1; }
.event:first-of-type { margin-top: 24rpx; }
.heading + .event { margin-top: 26rpx; }
.event:last-child { border-color: transparent; padding-bottom: 0; }
.event::before { position: absolute; left: -10rpx; top: 11rpx; width: 18rpx; height: 18rpx; content: ''; background: white; border-radius: 50%; border: 4rpx solid var(--brand); box-sizing: border-box; }
.cost { color: var(--muted); font-size: 25rpx; }
</style>

<script setup lang="ts">
import CampusButton from '@/components/CampusButton.vue'
import { computed, ref } from 'vue'
import { onHide, onLoad, onPullDownRefresh, onShow, onUnload } from '@dcloudio/uni-app'
import Attachments from '@/components/Attachments.vue'
import RepairSource from '@/components/RepairSource.vue'
import Resubmissions from '@/components/Resubmissions.vue'
import ContractResults from '@/components/ContractResults.vue'
import { currentUser, decide, errorText, getClaim, getContracts, getFinanceClearance, requireUser } from '@/api'
import { canSeeOriginal, needsReview, type ContractReport } from '@/contracts'
import { categories, formatCents } from '@/domain'
import { fundingLabels } from '@/budget'
import { clearanceMode, clearanceNotice, localTime, stages, statusText, type Claim, type Decision } from '@/office'
import { confirmAction, openClaims } from '@/routing'

const claim = ref<Claim>()
const opinion = ref('')
const error = ref('')
const decisionError = ref('')
const busy = ref(false)
const processing = ref(false)
const contracts = ref<ContractReport>()
const contractsError = ref('')
const hasContracts = computed(() => claim.value?.attachments.some(file => file.code === 'contract'))
const reviewPending = computed(() => needsReview(claim.value, contracts.value))
const clearance = ref<ReturnType<typeof clearanceNotice>>()
const clearanceLoading = ref(false)
const clearanceError = ref(false)
const approvalBlocked = computed(() => reviewPending.value || clearanceLoading.value || clearance.value?.late === false)
let clearanceRequest = 0
let clearanceTimer: ReturnType<typeof setTimeout> | undefined
const categoryLabels = Object.fromEntries(categories.map(item => [item.code, item.label]))
let id = 0
let hidden = false
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined

function returnToList() {
  const current = claim.value
  const user = requireUser()
  if (!current || !user) return
  if (current.submitterId === user.id) openClaims('mine')
  else if (current.state === 'archived') openClaims('archive')
  else openClaims(current.canDecide ? 'pending' : 'processed')
}

function stopChecking() {
  generation++
  clearTimeout(timer)
}

async function checkContracts() {
  stopChecking()
  if (hidden || !hasContracts.value) return
  const key = generation
  contractsError.value = ''
  try {
    const report = await getContracts(id)
    if (key !== generation) return
    contracts.value = report
    if (report.status === 'running') timer = setTimeout(checkContracts, 3000)
  } catch (e) {
    if (key !== generation) return
    contracts.value = undefined
    contractsError.value = errorText(e)
  }
}

function resetClearance() {
  clearanceRequest++
  clearTimeout(clearanceTimer)
  clearance.value = undefined
  clearanceLoading.value = clearanceError.value = false
}

async function checkClearance() {
  const item = claim.value
  const mode = item && clearanceMode(item, currentUser())
  if (!mode || hidden || !item) return
  const key = ++clearanceRequest
  clearanceLoading.value = mode === 'review'
  try {
    const report = await getFinanceClearance(item.id)
    if (hidden || key !== clearanceRequest || claim.value !== item) return
    clearance.value = clearanceNotice(mode, report)
    clearanceError.value = false
    if (report.formal && report.waiting && mode === 'review')
      clearanceTimer = setTimeout(checkClearance, 3500)
  } catch {
    // Only show errors for an actual current assignment. The server always rechecks approval.
    if (key === clearanceRequest && mode === 'review') clearanceError.value = true
  } finally {
    if (key === clearanceRequest) clearanceLoading.value = false
  }
}

function pause() {
  resetClearance()
  hidden = true
  stopChecking()
  contracts.value = undefined
}
onHide(pause)
onUnload(pause)
onShow(() => {
  if (!hidden) return
  hidden = false
  void refresh()
})

async function refresh() {
  if (busy.value || processing.value || !requireUser()) return
  busy.value = true
  stopChecking()
  resetClearance()
  contracts.value = undefined
  error.value = ''
  try {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('单据编号无效。')
    const latest = await getClaim(id)
    if (claim.value?.stage !== latest.stage || !latest.canDecide) opinion.value = ''
    claim.value = latest
    void checkContracts()
    void checkClearance()
    decisionError.value = ''
  } catch (e) {
    claim.value = undefined
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

async function act(decision: Decision) {
  const item = claim.value
  if (!item?.canDecide || processing.value || busy.value) return
  decisionError.value = ''
  const reason = opinion.value.trim()
  const returning = decision === 'rejected'
  if (!returning && approvalBlocked.value) return
  if (returning && !reason) {
    decisionError.value = '请填写退回原因，让经办人知道如何修改。'
    return
  }
  processing.value = true
  try {
    const settlement = item.budget?.state !== 'held' ? '' : returning ? '退回后将释放本笔占用。'
      : item.stage === 4 ? '本笔占用将转为实际扣减。' : ''
    const yes = await confirmAction(returning ? '退回经办人' : '同意此单据',
      item.title + ' · ¥' + formatCents(item.amountCents) + (item.stage === 4 && !returning ? '。终审通过后自动归档。' : '。确认后无法撤回。') + settlement,
      returning ? '退回' : '同意', returning)
    if (!yes) return
    claim.value = await decide(item.id, item.stage, decision, reason)
    resetClearance()
    void checkClearance()
    void checkContracts()
    opinion.value = ''
    uni.showToast({ title: returning ? '已退回' : '已审批通过', icon: 'success' })
  } catch (e) {
    decisionError.value = errorText(e) + ' 请刷新后核对进度。'
  } finally {
    processing.value = false
  }
}

onLoad(query => { id = Number(query?.id); void refresh() })
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view v-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="refresh">重新加载</button>
    </view>
    <view v-else-if="!claim" class="hint empty">正在读取单据…</view>
    <template v-else>
      <view class="card">
        <view class="between">
          <text class="state" :class="claim.state">{{ statusText(claim) }}</text>
          <button class="link" :disabled="busy || processing" hover-class="pressed" @tap="refresh">{{ busy ? '更新中' : '刷新' }}</button>
        </view>
        <view class="heading subject wrap">{{ claim.title }}</view>
        <view class="amount">¥{{ formatCents(claim.amountCents) }}</view>
        <view class="address">{{ claim.claimNo }} · 第 {{ claim.revision }} 版</view>
        <view v-if="claim.archiveNo" class="notice">
          <view class="link">归档号 · {{ claim.archiveNo }}</view>
          <view>归档时间 · {{ localTime(claim.archivedAt) }}</view>
        </view>
        <view class="data">
          <view>经办人 · {{ claim.submitterName }}（{{ claim.unitName }}）</view>
          <view>报账类别 · {{ categoryLabels[claim.category] }}</view>
          <view>提交时间 · {{ localTime(claim.createdAt) }}</view>
        </view>
        <view class="wrap">{{ claim.description }}</view>
      </view>
      <Resubmissions v-if="claim.revision > 1 && !busy" :key="claim.id" :claim-id="claim.id" />
      <RepairSource v-if="claim.repair" :source="claim.repair" />
      <view v-if="claim.budget" id="claim-budget" class="card">
        <view class="between">
          <view class="heading">项目经费</view>
          <text class="state" :class="claim.state">已{{ fundingLabels[claim.budget.state] }}</text>
        </view>
        <view class="wrap tip">{{ claim.budget.projectName }} · {{ claim.budget.projectCode }}</view>
        <view class="hint">{{ claim.budget.year }} 年度 · 预算 V{{ claim.budget.version }}</view>
        <view class="between tip"><text>本单金额</text><text>¥{{ formatCents(claim.budget.amountCents) }}</text></view>
        <view class="between">
          <text>{{ fundingLabels[claim.budget.state] }}后项目余额</text>
          <text>¥{{ formatCents(claim.budget.availableAfterCents) }}</text>
        </view>
        <view class="hint tip">占用时间 · {{ localTime(claim.budget.heldAt) }}</view>
        <view v-if="claim.budget.settledAt" class="hint">{{ fundingLabels[claim.budget.state] }}时间 · {{ localTime(claim.budget.settledAt) }}</view>
        <view v-if="claim.budget.warning" class="notice warning">提交时项目使用率达到预警线。</view>
      </view>
      <view class="card">
        <view class="policy link wrap">材料规则 V{{ claim.ruleVersion }} · {{ claim.policyName }}</view>
        <Attachments :files="claim.attachments" :contract-visible="canSeeOriginal(contracts)" />
      </view>
      <view v-if="hasContracts" class="card contract-report">
        <view class="between">
          <view class="heading">合同风险识别</view>
          <button class="link" :disabled="processing || busy" @tap="checkContracts">刷新结果</button>
        </view>
        <ContractResults v-if="contracts" :report="contracts" :claim-id="claim.id" />
        <view v-else-if="contractsError" class="error">{{ contractsError }}</view>
        <view v-else class="hint tip">正在读取本版合同识别结果…</view>
      </view>
      <view class="card">
        <view class="heading">审批记录</view>
        <view class="hint tip">{{ stages.join(' → ') }}</view>
        <view v-if="!claim.records.length" class="notice">已提交，等待部门负责人审批。</view>
        <view v-for="record in claim.records" :key="record.revision + '-' + record.stage" class="record">
          <view class="between">
            <text>第 {{ record.revision }} 版 · {{ stages[record.stage - 1] }}</text>
            <text class="state" :class="record.decision === 'approved' ? 'archived' : 'rejected'">{{ record.decision === 'approved' ? '通过' : '退回' }}</text>
          </view>
          <view class="hint">{{ record.actorName }} · {{ localTime(record.decidedAt) }}</view>
          <view v-if="record.opinion" class="wrap tip">{{ record.opinion }}</view>
        </view>
      </view>
      <view v-if="clearance || clearanceError || clearanceLoading" id="claim-clearance" class="card">
        <view class="heading">{{ clearance?.late ? '延迟识别待跟进' : '签收单与财务风险处置' }}</view>
        <view v-if="clearance" class="notice warning">
          {{ clearance.late ? '二审后识别结果有变化，' : '' }}还有 {{ clearance.count }} 项待核对。请在 Web 端打开本单，进入「签收单与财务风险处置」{{ clearance.late ? '登记跟进措施。' : '逐项核对，完成后刷新本页。需要补件时可直接退回。' }}
        </view>
        <view v-if="clearanceError" class="notice warning">暂时无法读取处置进度，请刷新重试。审批时系统会再次核验。</view>
        <view v-else-if="!clearance" class="hint">正在读取财务处置进度…</view>
        <button v-if="!clearanceLoading" class="link tip" :disabled="processing || busy" @tap="refresh">刷新进度</button>
      </view>
      <view v-if="claim.canDecide" class="card">
        <view class="heading">填写审批意见</view>
        <view v-if="reviewPending" class="notice warning">请先在 Web 端逐份完成人工复核，再刷新结果后同意。需要补件时可直接退回。</view>
        <label class="field">
          <textarea v-model="opinion" maxlength="500" :disabled="processing" placeholder="退回时请说明补件要求，最多 500 字" />
        </label>
        <view v-if="decisionError" class="error">{{ decisionError }}</view>
        <view class="row actions">
          <button class="return" :disabled="processing || busy" hover-class="pressed" @tap="act('rejected')">退回补件</button>
          <view class="approve">
            <CampusButton type="primary" size="large" block :round="false" :disabled="processing || busy || approvalBlocked" @click="act('approved')">
              {{ claim.stage === 4 ? '同意并归档' : '同意' }}
            </CampusButton>
          </view>
        </view>
      </view>
      <navigator v-if="claim.canResubmit" id="claim-resubmit" class="fix actions" :url="'/pages/precheck/index?previousId=' + claim.id" open-type="redirect" hover-class="pressed">补件并重新提交</navigator>
      <button class="back link" hover-class="pressed" @tap="returnToList">查看报账列表</button>
    </template>
  </view>
</template>

<style scoped>
.subject { margin-top: 28rpx; }
.amount { margin: 6rpx 0 14rpx; font-size: 50rpx; font-weight: 650; }
.data { margin: 28rpx 0 20rpx; padding-top: 22rpx; border-top: 1px solid var(--line); color: var(--muted); line-height: 1.9; overflow-wrap: anywhere; }
.record { margin-top: 24rpx; padding-top: 24rpx; border-top: 1px solid var(--line); }
.tip { margin-top: 14rpx; }
.policy { margin-bottom: 18rpx; }
.fix { padding: 24rpx; background: var(--brand); text-align: center; color: white; font-size: 31rpx; border-radius: 18rpx; font-weight: 650; }
.back { padding: 34rpx; text-align: center; }
.approve { flex: 1; }
.return { flex: 1; color: #a54a24; border: 1px solid #c9926d; border-radius: 14rpx; text-align: center; padding: 22rpx; margin-right: 20rpx; }
</style>

<script setup lang="ts">
import CampusButton from '@/components/CampusButton.vue'
import { computed, ref, watch } from 'vue'
import { onHide, onLoad, onPullDownRefresh, onShow, onUnload } from '@dcloudio/uni-app'
import Attachments from '@/components/Attachments.vue'
import RepairSource from '@/components/RepairSource.vue'
import Resubmissions from '@/components/Resubmissions.vue'
import { lateNotice } from '../../../../shared/approval-brief'
import ApprovalBrief from '@/components/ApprovalBrief.vue'
import ClaimFlow from '@/components/ClaimFlow.vue'
import { claimJourney } from '../../../../shared/claim-journey'
import ClaimPayment from '@/components/ClaimPayment.vue'
import { canViewClaimPayment } from '../../../../shared/claim-payment'
import { onAgreement, signLabel, type Signer, type SignRequest } from '../../../../shared/claim-flow'
import ReviewLights from '@/components/ReviewLights.vue'
import { addSigner, currentUser, decide, errorText, getClaim, getContracts, request, requireUser } from '@/api'
import { authorizedReport, type Clearance, type Finance } from '@/finance-audit'
import { canSeeOriginal, needsReview, type ContractReport } from '@/contracts'
import { categoryLabels, formatCents } from '@/domain'
import { fundingLabels } from '@/budget'
import { clearanceMode, localTime, stages, statusText, type Claim, type Decision } from '@/office'
import { confirmAction, openClaims, takeSubmission } from '@/routing'
import ProcessingResult from '@/components/ProcessingResult.vue'
import CorrectionComposer from '@/components/CorrectionComposer.vue'
import { claimReceipt, type ClaimAction } from '@/processing-result'
import { returnOpinion, type Position } from '@/correction-items'

const claim = ref<Claim>()
const expandedJourney=ref(false)
const ownJourney=computed(()=>claim.value && claim.value.submitterId===currentUser()?.id && currentUser()?.roles.includes('teacher')
  ?claimJourney(claim.value,stages,localTime):undefined)
const ownArchived = computed(() => claim.value && canViewClaimPayment(claim.value, currentUser()))
const opinion = ref('')
const corrections = ref<{ text:string; file:number; position?:Position }[]>([])
const composing = ref(false)
const returnedText = computed(()=>returnOpinion(corrections.value,opinion.value))
const hasCorrections = computed(()=>composing.value || corrections.value.length>0)
const lastAction = ref<ClaimAction>()
const receipt = computed(()=>{
  const c=claim.value
  if (!c || c.canDecide && lastAction.value!=='added') return
  if (!lastAction.value && !c.canResubmit && c.state!=='in_review') return
  return claimReceipt(c, stages, lastAction.value)
})
function resetOpinion() {
  opinion.value=''
  corrections.value=[]
  composing.value=false
}
const error = ref('')
const decisionError = ref('')
const busy = ref(false)
const processing = ref(false)
const adding = ref(false)
const signError = ref('')
const agreement = computed(() => claim.value && onAgreement(claim.value, stages))
const contracts = ref<ContractReport>()
const contractsError = ref('')
const hasContracts = computed(() => claim.value?.attachments.some(file => file.code === 'contract'))
const reviewPending = computed(() => needsReview(claim.value, contracts.value))
const clearanceReport = ref<Clearance>()
const finance = ref<Finance>()
const financeError = ref('')
const clearanceError = ref('')
const auditError = ref('')
const auditBusy = ref(false)
const editing = ref(false)
const revisionKey = ref(0)
const mode = computed(() => claim.value && clearanceMode(claim.value, currentUser()))
const reviewing = computed(() => mode.value === 'review' || mode.value === 'followup' && !!clearanceReport.value)
const clearanceLoading = ref(false)
const locked = computed(() => processing.value || busy.value || auditBusy.value)
const lateBlock = ref(false)
const approvalBlocked = computed(() => lateBlock.value || reviewPending.value || clearanceLoading.value ||
  claim.value?.stage === 2 && (!clearanceReport.value?.canReview ||
    clearanceReport.value.formal && clearanceReport.value.outstanding > 0))
let clearanceRequest = 0
let clearanceTimer: ReturnType<typeof setTimeout> | undefined
let id = 0
let hidden = false
const suspended = ref(false)
let sessionBeforeHide: ReturnType<typeof currentUser>
let resuming = false
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined

function jump(selector:string) {
  uni.pageScrollTo({selector, duration:180})
}

function addPhrase(value: string) {
  if (!claim.value?.canDecide || locked.value || !value.trim()) return
  const prior = opinion.value.replace(/\s+$/, '')
  if (prior.split('\n').includes(value)) {
    uni.showToast({ title: '已包含该意见', icon: 'none' })
    return
  }
  const next = prior ? prior + '\n' + value : value
  if (next.length > 500) {
    uni.showToast({ title: '意见不能超过 500 字', icon: 'none' })
    return
  }
  opinion.value = next
  uni.showToast({ title: prior ? '已追加到审批意见' : '已填入审批意见', icon: 'none' })
}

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
    if (contracts.value?.status === 'running' && report.status !== 'running') revisionKey.value++
    contracts.value = report
    if (report.status === 'running') timer = setTimeout(checkContracts, 3000)
  } catch (e) {
    if (key !== generation) return
    contracts.value = undefined
    contractsError.value = errorText(e)
  }
}

function stopFinance() {
  clearanceRequest++
  clearTimeout(clearanceTimer)
  clearanceLoading.value = false
}

function resetClearance() {
  stopFinance()
  finance.value = clearanceReport.value = undefined
  editing.value = false
  financeError.value = clearanceError.value = auditError.value = ''
}

async function checkClearance() {
  const item = claim.value
  if (!mode.value || hidden || !item) return
  stopFinance()
  const key = clearanceRequest
  const active = () => key === clearanceRequest && !hidden && claim.value === item
  const root = '/claims/' + item.id
  clearanceLoading.value = mode.value === 'review'
  const previous = clearanceReport.value
  try {
    const result = await request<Clearance>(root + '/clearance')
    if (!active()) return
    clearanceReport.value = authorizedReport(result,item)
    clearanceError.value = ''
    if (previous?.waiting && !result.waiting) revisionKey.value++
  } catch (e) {
    if (!active()) return
    clearanceReport.value = undefined
    clearanceError.value = errorText(e)
  } finally {
    if (active()) clearanceLoading.value = false
  }
  if (!reviewing.value) return
  try {
    const data = await request<Finance>(root + '/review')
    if (!active()) return
    finance.value = authorizedReport(data,item)
    financeError.value = ''
  } catch (e) {
    if (!active()) return
    finance.value = undefined
    financeError.value = errorText(e)
  }
  if (clearanceReport.value?.waiting || finance.value?.status === 'running')
    clearanceTimer = setTimeout(checkClearance, 3500)
}

async function reloadAudit() {
  if (hidden || locked.value || editing.value || !claim.value) return
  auditError.value = ''
  revisionKey.value++
  await Promise.all([checkContracts(),checkClearance()])
}

async function submitReview(path: string, body: object) {
  const item = claim.value
  if (!item || !reviewing.value || locked.value || hidden || editing.value && path !== 'review/corrections') return
  auditBusy.value = true
  auditError.value = ''
  stopFinance()
  stopChecking()
  try {
    await request('/claims/' + item.id + '/' + path, body)
    if (!hidden && claim.value === item) {
      uni.showToast({ title: ['contracts','review'].includes(path) ? '已发起识别' : '已保存', icon: 'success' })
    }
  } catch (e) {
    if (!hidden && claim.value === item) auditError.value = errorText(e) + ' 请核对最新记录后再操作。'
  } finally {
    if (!hidden && claim.value === item) {
      revisionKey.value++
      await Promise.all([checkContracts(), checkClearance()])
    }
    auditBusy.value = false
  }
}

function pause() {
  sessionBeforeHide = currentUser()
  suspended.value = true
  hidden = true
  stopChecking()
  stopFinance()
  toggleSign(false)
}
// 微信打开原件或系统切后台会触发 onHide。返回时先复验身份和最新分派，再显示同一版本下填写的意见。
async function resume() {
  if (hidden || locked.value || !suspended.value || resuming) return
  resuming = true
  try {
    if (!sessionBeforeHide || sessionBeforeHide !== currentUser()) {
      claim.value = contracts.value = undefined
      resetClearance()
      resetOpinion()
      lastAction.value=undefined
    }
    await refresh(true)
  } finally {
    resuming = false
    if (!hidden) suspended.value = false
  }
}
onHide(pause)
onUnload(() => {
  pause()
  resetClearance()
  sessionBeforeHide = claim.value = contracts.value = undefined
  resetOpinion()
  lastAction.value=undefined
})
onShow(() => {
  if (!hidden) return
  hidden = false
  void resume()
})
watch(locked, active => { if (!active) void resume() })

async function refresh(preserve = false) {
  if (locked.value || (editing.value && !preserve) || !requireUser()) return
  busy.value = true
  toggleSign(false)
  stopChecking()
  if (!preserve) {
    resetClearance()
    contracts.value = undefined
  }
  error.value = ''
  try {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('单据编号无效。')
    const latest = await getClaim(id)
    if (preserve && (!mode.value || mode.value !== clearanceMode(latest,currentUser()) || claim.value?.revision !== latest.revision))
      resetClearance()
    if (claim.value?.stage !== latest.stage || !latest.canDecide) resetOpinion()
    if (claim.value && (claim.value.stage!==latest.stage || claim.value.state!==latest.state ||
      claim.value.flow?.version!==latest.flow?.version || claim.value.canDecide!==latest.canDecide)) lastAction.value=undefined
    if (lastAction.value==='submitted' && (latest.submitterId!==currentUser()?.id || latest.state!=='in_review')) lastAction.value=undefined
    claim.value = latest
    revisionKey.value++
    if (preserve) await Promise.all([checkContracts(),checkClearance()])
    else {
      void checkContracts()
      void checkClearance()
    }
    decisionError.value = ''
  } catch (e) {
    claim.value = undefined
    contracts.value = undefined
    resetClearance()
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

function toggleSign(active: boolean) {
  adding.value = active
  signError.value = ''
}

async function sign(body: SignRequest, person: Signer) {
  const item = claim.value
  if (!item?.canDecide || !adding.value || locked.value || hidden || editing.value ||
      item.stage !== body.stage || item.flow?.version !== body.version || person.id !== body.userId) return
  processing.value = true
  signError.value = ''
  try {
    const yes = await confirmAction('确认加签？', '请' + person.unitName + '的' + person.name +
      '参加本环节审批。你仍需签署，所有人同意后才能流转，任一人退回即退回整单。', '确认加签')
    if (!yes || hidden || !adding.value || claim.value !== item) return
    const result = await addSigner(item.id, body)
    if (hidden || claim.value !== item) return
    claim.value = result
    revisionKey.value++
    toggleSign(false)
    void checkClearance()
    void checkContracts()
    lastAction.value='added'
    uni.showToast({ title: '已加签，你仍需审批', icon: 'none' })
  } catch (e) {
    if (!hidden && claim.value === item) signError.value = errorText(e) + ' 请刷新后核对进度。'
  } finally { processing.value = false }
}

async function act(decision: Decision) {
  const item = claim.value
  if (!item?.canDecide || locked.value || editing.value || adding.value) return
  decisionError.value = ''
  const returning = decision === 'rejected'
  const reason = returning ? returnedText.value : opinion.value.trim()
  if (composing.value || (!returning && corrections.value.length)) {
    decisionError.value = '请完成补正要求，或移除后再同意。'
    return
  }
  if (reason.length>500) {
    decisionError.value='补正要求与审批意见合计超过 500 字，请精简后再提交。'
    return
  }
  if (!returning && approvalBlocked.value) return
  if (returning && !reason) {
    decisionError.value = '请填写退回原因，让经办人知道如何修改。'
    return
  }
  processing.value = true
  try {
    const outcome = onAgreement(item, stages)
    const settlement = item.budget?.state !== 'held' ? '' : returning ? '退回后将释放本笔占用。'
      : outcome.finalStage ? '归档时本笔占用转为实际扣减。' : '项目经费继续占用。'
    const yes = await confirmAction(returning ? '退回经办人' : '同意此单据',
      item.title + ' · ¥' + formatCents(item.amountCents) + '。' + (returning ? '退回后当前审批结束。' : outcome.message) + settlement,
      returning ? '退回' : '同意', returning)
    if (!yes || hidden || claim.value !== item || !returning && approvalBlocked.value) return
    claim.value = await decide(item.id, item.stage, decision, reason, item.flow?.version)
    revisionKey.value++
    resetClearance()
    void checkClearance()
    void checkContracts()
    resetOpinion()
    lastAction.value=decision
    uni.pageScrollTo({scrollTop:0,duration:160})
    const waiting = !returning && claim.value.state === 'in_review' && claim.value.stage === item.stage
    uni.showToast({ title: returning ? '已退回' : waiting ? '已同意，等待其他人签署' : '已审批通过', icon: waiting ? 'none' : 'success' })
  } catch (e) {
    decisionError.value = errorText(e) + ' 请刷新后核对进度。'
    if ((e as { status?: number }).status === 409) {
      void checkContracts()
      void checkClearance()
      revisionKey.value++
    }
  } finally {
    processing.value = false
  }
}

onLoad(query => {
  id = Number(query?.id)
  if(takeSubmission(id)) lastAction.value='submitted'
  void refresh()
})
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view v-show="!suspended" class="sheet">
    <view v-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="refresh()">重新加载</button>
    </view>
    <view v-else-if="!claim" class="hint empty">正在读取单据…</view>
    <template v-else>
      <ProcessingResult v-if="receipt" :result="receipt" :number="claim.claimNo"
        :another="lastAction==='approved' || lastAction==='rejected'" @more="openClaims('pending')" />
      <navigator v-if="claim.canResubmit" id="claim-resubmit" class="fix actions" :url="'/pages/precheck/index?previousId=' + claim.id" open-type="redirect" hover-class="pressed">补件并重新提交</navigator>
      <view class="card">
        <view class="between">
          <text class="state" :class="claim.state">{{ statusText(claim) }}</text>
          <button class="link" :disabled="locked || editing" hover-class="pressed" @tap="refresh()">{{ busy ? '更新中' : '刷新' }}</button>
        </view>
        <view class="heading subject wrap">{{ claim.title }}</view>
        <view class="amount">¥{{ formatCents(claim.amountCents) }}</view>
        <view class="address">{{ claim.claimNo }} · 第 {{ claim.revision }} 版</view>
        <view v-if="!suspended && ownJourney" class="journey">
          <button class="link" @tap="expandedJourney=!expandedJourney">申请进度 · {{ ownJourney[ownJourney.length-1].title }} {{expandedJourney?'收起':'展开'}}</button>
          <view v-if="expandedJourney">
            <view v-for="(item,i) in ownJourney" :key="i" class="event" :class="{returned:item.warn}">
              <text>{{item.title}}</text><view class="hint">{{item.text}}</view>
            </view>
          </view>
        </view>
        <ClaimPayment v-if="!suspended && ownArchived" :claim-id="claim.id" :revision-key="revisionKey" :amount-cents="claim.amountCents" />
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
      <ApprovalBrief v-if="claim" :claim="claim" :revision-key="revisionKey" :reviewing="reviewing" @jump="jump" @phrase="addPhrase" @late="lateBlock = $event && claim.stage >= 3" />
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
      <view v-if="auditError" class="error">{{ auditError }}</view>
      <view id="financial-checks" v-if="hasContracts || reviewing">
      <ReviewLights :claim="claim" :reviewing="reviewing" :contracts="contracts"
        :finance="finance" :report="clearanceReport" :finance-error="financeError" :contract-error="contractsError"
        :check-error="clearanceError" :disabled="locked || suspended" :editing="editing"
        @editing="editing = $event" @submit="submitReview" @reload="reloadAudit" />
      </view>
      <ClaimFlow v-if="claim.flow" :key="claim.id + '/' + claim.flow.version" :claim="claim" :open="adding"
        :disabled="locked || editing || suspended" :error="signError" @editing="toggleSign" @add="sign" />
      <view class="card">
        <view class="heading">审批记录</view>
        <view v-if="!claim.flow" class="hint tip">{{ stages.join(' → ') }}</view>
        <view v-if="!claim.records.length" class="notice">已提交，等待{{ stages[claim.stage - 1] }}审批。</view>
        <view v-for="(record, index) in claim.records" :key="index" class="record">
          <view class="between">
            <text>第 {{ record.revision }} 版 · {{ signLabel(stages[record.stage - 1], record.kind) }}</text>
            <text class="state" :class="record.decision === 'approved' ? 'archived' : 'rejected'">{{ record.decision === 'approved' ? '通过' : '退回' }}</text>
          </view>
          <view class="hint">{{ record.actorName }} · {{ localTime(record.decidedAt) }}</view>
          <view v-if="record.opinion" class="wrap tip">{{ record.opinion }}</view>
        </view>
      </view>
      <view v-if="claim.canDecide" id="approval-opinion" class="card">
        <view class="heading">填写审批意见</view>
        <view v-if="adding" class="notice warning">请先完成或取消加签。</view>
        <view v-else-if="agreement" class="hint tip">{{ agreement.message }}</view>
        <view v-if="editing" class="notice warning">请先保存或取消票据修正。</view>
        <view v-if="lateBlock" class="notice warning">{{ lateNotice }}</view>
        <view v-if="reviewPending" class="notice warning">请在上方逐份完成合同复核。需要补件时可直接退回。</view>
        <view v-if="clearanceError || (clearanceReport?.formal && clearanceReport.outstanding)" class="notice warning">
          {{ clearanceError ? '核对进度读取失败，请刷新。' : '仍有 ' + clearanceReport?.outstanding + ' 项待核对。' }}
        </view>
        <label class="field">
          <textarea v-model="opinion" maxlength="500" :disabled="processing" placeholder="退回时请说明补件要求，最多 500 字" />
        </label>
        <CorrectionComposer v-if="mode==='review'" :claim="claim" :finance="finance" :contracts="contracts"
          :items="corrections" :length="returnedText.length" :disabled="locked || editing || adding"
          @change="corrections=$event" @editing="composing=$event" />
        <view v-if="decisionError" class="error">{{ decisionError }}</view>
        <view class="row actions">
          <button class="return" :disabled="locked || editing || adding || composing" hover-class="pressed" @tap="act('rejected')">退回补件</button>
          <view class="approve">
            <CampusButton type="primary" size="large" block :round="false" :disabled="locked || editing || adding || approvalBlocked || hasCorrections" @click="act('approved')">
              {{ agreement?.archive ? '同意并归档' : '同意' }}
            </CampusButton>
          </view>
        </view>
      </view>
      <button class="back link" hover-class="pressed" @tap="returnToList">查看报账列表</button>
    </template>
  </view>
</template>

<style scoped>
.journey { margin:14px 0 0; color:var(--teal); font-size:14px; overflow-wrap:anywhere }
.journey summary { cursor:pointer; font-weight:600; padding:8px 0 }
.journey .event { display:flex; gap:5px 12px; flex-wrap:wrap; justify-content:space-between; padding:8px 12px; margin-left:6px; border-left:2px solid #99d8c6 }
.journey .event.returned { border-color:#c94f2a; color:#a34224 }
.journey .event span { color:var(--muted); font-size:13px }

.subject { margin-top: 28rpx; }
.amount { margin: 6rpx 0 14rpx; font-size: 50rpx; font-weight: 650; }
.data { margin: 28rpx 0 20rpx; padding-top: 22rpx; border-top: 1px solid var(--line); color: var(--muted); line-height: 1.9; overflow-wrap: anywhere; }
.record { margin-top: 24rpx; padding-top: 24rpx; border-top: 1px solid var(--line); }
.tip { margin-top: 14rpx; }
.policy { margin-bottom: 18rpx; }
.fix { margin:0 0 20rpx; padding: 24rpx; background: var(--brand); text-align: center; color: white; font-size: 31rpx; border-radius: 18rpx; font-weight: 650; }
.back { padding: 34rpx; text-align: center; }
.approve { flex: 1; }
.return { flex: 1; color: #a54a24; border: 1px solid #c9926d; border-radius: 14rpx; text-align: center; padding: 22rpx; margin-right: 20rpx; }
</style>

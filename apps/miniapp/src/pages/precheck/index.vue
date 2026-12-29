<script setup lang="ts">
import CampusButton from '@/components/CampusButton.vue'
import { computed, onUnmounted, ref, watch } from 'vue'
import { onHide, onLoad, onShow } from '@dcloudio/uni-app'
import Attachments from '@/components/Attachments.vue'
import SentenceFill from '@/components/SentenceFill.vue'
import type { SentenceFields } from '@/sentence-fill'
import MaterialPreviews from '@/components/MaterialPreviews.vue'
import BudgetPanel from '@/components/BudgetPanel.vue'
import { errorText, getBudgetOptions, getClaim, getRepairDraft, precheck, requireUser, submitClaim } from '@/api'
import { createClaimDraft, getClaimDraft, listClaimDrafts, submitClaimDraft, updateClaimDraft } from '@/api'
import RepairSourceCard from '@/components/RepairSource.vue'
import { verifyRepairSource, type RepairSource } from '@/repairs'
import { estimateBudget, selectedProject, type BudgetOptions, type BudgetSelection } from '@/budget'
import { discardDraft, readDraft, saveDraft, type CloudDraft, type SaveDraft, type SavedDraft } from '@/draft'
import { bands, categories, formatCents, parseCents, type Category, type PrecheckResult } from '@/domain'
import { localTime, matchMaterials, materialIssue, materialProgress, requestId, validateApplication, type Application, type Attachment } from '@/office'
import { confirmAction, openDetail, openClaims } from '@/routing'
import type { ScanForm, ScanPatch } from '../../../../shared/scan-fill'
import { takeAgentFile } from '@/agents'

const title = ref('')
const category = ref<Category>('procurement')
const amount = ref('')
const description = ref('')
const files = ref<Attachment[]>([])
const invoiceScan = ref(false)
const newScan = ref(false)
const scannedFiles = new Set<number>()
const previousId = ref<number>()
const resubmissionNote = ref('')
const original = ref<Application & { attachments: Attachment[] }>()
const supplement = computed(() => previousId.value
  ? { previousId: previousId.value, ...(resubmissionNote.value.trim() ? { resubmissionNote: resubmissionNote.value.trim() } : {}) } : {})
const repair = ref<RepairSource>()
const rejection = ref('')
const previousProject = ref('')
const loading = ref(true)
const loadError = ref('')
const error = ref('')
const uploading = ref(false)
const checking = ref(false)
const submitting = ref(false)
const syncing = ref(false)
const cloud = ref<SavedDraft['cloud']>()
const saved = ref('')
const conflict = ref('')
const editingPreview = ref(false)
const visible = ref(true)
onHide(() => { visible.value = false })
onShow(() => { visible.value = true })
const locked = computed(() => submitting.value || uploading.value || syncing.value || editingPreview.value)
const checkError = ref('')
const result = ref<PrecheckResult>()
const unconfirmed = computed(() => !!result.value?.formal && !result.value.confirmed)
const priorVersion = ref<number>()
const rules = computed(() => result.value?.requirements ?? [])
// 金额待识别时允许先指定凭证类型。实际材料清单和份数始终以预检返回的制度为准。
const scanTypes = [
  { code: 'invoice', label: '发票', min: 0, max: 8 },
  { code: 'receipt', label: '签收单', min: 0, max: 8 },
  { code: 'contract', label: '合同', min: 0, max: 8 },
]
const fileRules = computed(() => amount.value.trim() ? rules.value : scanTypes)
const hasContract = computed(() => fileRules.value.some(r => r.code === 'contract'))
const scanForm = computed<ScanForm>(() => ({
  title: title.value, description: description.value, amount: amount.value, repairId: repair.value?.id,
}))
const scanMessage = ref('')
watch(scanForm, () => { scanMessage.value = '' }, { flush: 'sync' })
watch(() => files.value.map(f => f.id).join(','), () => {
  if (scanMessage.value) scanMessage.value = '凭证已变更，请重新核对报账信息。'
}, { flush: 'sync' })
const progress = computed(() => materialProgress(files.value, rules.value))
const values = computed<Application>(() => ({
  title: title.value.trim(), category: category.value,
  amountCents: parseCents(amount.value) ?? 0, description: description.value.trim(),
}))
const budget = ref<BudgetOptions>()
const selection = ref<BudgetSelection>()
const budgetLoading = ref(false)
const budgetError = ref('')
const staleBudget = ref(false)
const project = computed(() => selectedProject(budget.value, selection.value))
const estimate = computed(() => project.value && budget.value
  ? estimateBudget(project.value, values.value.amountCents, budget.value.warningPercent) : undefined)
const budgetIssue = computed(() => {
  if (budgetLoading.value) return '正在读取预算…'
  if (!budget.value) return budgetError.value || '请刷新预算后重试。'
  if (!budget.value.required) return ''
  if (!budget.value.version) return '本年度预算尚未发布，请联系财务。'
  if (!budget.value.projects.length) return '本部门尚未分配经费项目，请联系财务。'
  if (!project.value) return staleBudget.value ? '预算已更新，请重新选择经费项目。' : '请选择经费项目。'
  if (!project.value.balance.availableCents) return '该项目暂无可用余额，请更换项目或联系财务。'
  if (estimate.value?.exceeded) return '超出项目可用余额 ¥' + formatCents(-estimate.value.after) + '，请核对金额或更换项目。'
  return ''
})

function chooseProject(code: string) {
  const plan = budget.value
  if (locked.value || budgetLoading.value || !plan?.required || !plan.projects.some(p => p.code === code)) return
  selection.value = { budgetYear: plan.year, budgetVersion: plan.version, projectCode: code }
  staleBudget.value = false
}

async function refreshBudget() {
  if (budgetLoading.value) return
  budgetLoading.value = true
  budgetError.value = ''
  try {
    budget.value = await getBudgetOptions()
    if (selection.value && !project.value) {
      selection.value = undefined
      staleBudget.value = true
    }
  } catch (e) {
    budget.value = undefined
    budgetError.value = '预算读取失败。' + errorText(e)
  } finally {
    budgetLoading.value = false
  }
}

function formKey(version = result.value?.ruleVersion) {
  const chosen = selection.value
  return JSON.stringify([values.value, files.value.map(f => [f.id, f.code]), supplement.value, version,
    chosen?.budgetYear, chosen?.budgetVersion, chosen?.projectCode, repair.value?.id])
}
let identity = ''
let currentRequest = ''
let savedRequest = ''

// 同一份表单失败重试时沿用原请求号。字段改变后生成新号。
function formRequestId() {
  const key = formKey()
  if (key !== identity) {
    currentRequest = requestId()
    identity = key
  }
  return currentRequest
}

function populate(source: Application & { attachments: Attachment[]; ruleVersion?: number; resubmissionNote?: string }) {
  resubmissionNote.value = source.resubmissionNote || ''
  title.value = source.title
  category.value = source.category
  amount.value = source.amountCents ? formatCents(source.amountCents).replace(/,/g, '') : ''
  description.value = source.description
  files.value = source.attachments.slice()
  priorVersion.value = source.ruleVersion
}

function resume(draft: CloudDraft) {
  if (previousId.value !== draft.previousId || repair.value?.id !== draft.repairId) throw new Error('草稿来源已变化，请返回草稿箱核对。')
  if (repair.value) verifyRepairSource(repair.value.id, draft, repair.value)
  cancelCheck()
  result.value = undefined
  checkError.value = ''
  selection.value = draft.projectCode && draft.budgetYear && draft.budgetVersion
    ? { projectCode: draft.projectCode, budgetYear: draft.budgetYear, budgetVersion: draft.budgetVersion } : undefined
  staleBudget.value = false
  populate(draft)
  cloud.value = { id: draft.id, version: draft.version, updatedAt: draft.updatedAt }
  savedKey = formKey(draft.ruleVersion)
  conflict.value = saved.value = error.value = ''
  // 重新载入时即使金额和类别都没有变化，也要重新按现行规则预检。
  if (draft.amountCents) {
    cancelCheck()
    timer = setTimeout(runCheck, 300)
  }
}

async function sourceDraft(previous?: number, work?: number) {
  if (!previous && !work) return
  const rows = await listClaimDrafts()
  return rows.find(d => previous ? d.previousId === previous : d.repairId === work && !d.previousId)
}

onLoad(async query => {
  try {
    const user = requireUser()
    if (!user?.roles.includes('teacher')) throw new Error('仅经办教师可发起报账。')
    invoiceScan.value = query?.scan === 'invoice'
    newScan.value = invoiceScan.value && !query?.draft && !query?.cloudId && !query?.previousId && !query?.repairId
    const draft = query?.draft === '1' ? readDraft() : undefined
    if (query?.draft === '1' && !draft) throw new Error('本机没有可用草稿。')
    const cloudId = Number(query?.cloudId)
    if (query?.cloudId !== undefined && (!Number.isSafeInteger(cloudId) || cloudId < 1))
      throw new Error('草稿编号无效。')
    const linked = cloudId ? await getClaimDraft(cloudId) : undefined
    const source = linked ? linked.previousId : draft?.previousId ?? query?.previousId
    const workId = linked ? linked.repairId : draft?.repairId ?? query?.repairId
    if (workId !== undefined && (!Number.isSafeInteger(Number(workId)) || Number(workId) < 1))
      throw new Error('维修工单编号无效。')
    if (source !== undefined) {
      const id = Number(source)
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('单据编号无效。')
      const previous = await getClaim(id)
      if (!previous.canResubmit || previous.submitterId !== user.id || previous.state !== 'rejected') {
        throw new Error('该版本无法再提交，请在我的申请查看最新进度。')
      }
      previousId.value = id
      original.value = previous
      if (previous.repair || workId !== undefined) {
        repair.value = verifyRepairSource(Number(workId ?? previous.repair?.id), previous, previous.repair)
      }
      rejection.value = previous.records.filter(r => r.decision === 'rejected').pop()?.opinion || '请按退回意见修订。'
      populate(previous)
      if (previous.budget) previousProject.value = previous.budget.year + ' 年度 · ' + previous.budget.projectCode
      uni.setNavigationBarTitle({ title: '补件重提' })
    } else if (workId !== undefined) {
      const bill = await getRepairDraft(Number(workId))
      repair.value = verifyRepairSource(Number(workId), bill, bill.source)
      populate({ ...bill, attachments: [] })
      uni.setNavigationBarTitle({ title: '维修报账' })
    }
    const existing = linked || (!draft && await sourceDraft(previousId.value, repair.value?.id))
    if (existing) {
      resume(existing)
      if (!previousId.value && !repair.value) uni.setNavigationBarTitle({ title: '继续填写报账单' })
    } else if (draft) {
      if (repair.value) verifyRepairSource(repair.value.id, draft, repair.value)
      populate(draft)
      cloud.value = draft.cloud
      selection.value = draft.budgetSelection
      savedRequest = currentRequest = draft.requestId
      identity = formKey(draft.ruleVersion)
    } else if (!previousId.value && !repair.value) {
      category.value = categories.find(item => item.code === query?.category)?.code ?? 'procurement'
      if (query?.agentCall) {
        const file = takeAgentFile(user.id, Number(query.agentCall))
        if (!file) throw new Error('凭证交接已失效，请返回智能体结果重新带入。')
        files.value = [file]
        scanMessage.value = '已带入智能体凭证，请核对材料类别和识别内容。'
      }
    }
    if (invoiceScan.value) uni.setNavigationBarTitle({ title: '发票扫描录入' })
  } catch (e) {
    loadError.value = errorText(e)
  } finally {
    loading.value = false
  }
  if (!loadError.value) await refreshBudget()
})

// 输入时不锁表单。旧请求即便晚到，也不能覆盖新金额或类别的预检结果。
let sequence = 0
let timer: ReturnType<typeof setTimeout> | undefined
function cancelCheck() {
  clearTimeout(timer)
  sequence++
  checking.value = false
}
onUnmounted(cancelCheck)
watch([category, amount], () => {
  cancelCheck()
  result.value = undefined
  checkError.value = ''
  if (parseCents(amount.value)) timer = setTimeout(runCheck, 300)
}, { flush: 'sync' })
watch(() => formKey(), () => { saved.value = error.value = '' }, { flush: 'sync' })

function updateFiles(next: Attachment[]) {
  if (invoiceScan.value && next.length > files.value.length) {
    newScan.value = false
    scannedFiles.add(next[next.length - 1].id)
  }
  // 先按通用凭证识别，等制度预检后再把新增发票匹配到合适的栏位。
  const invoice = rules.value.find(r => r.code === 'invoice')
  if (invoice) next = next.map(f => !f.code && scannedFiles.has(f.id) ? { ...f, code: invoice.code, label: invoice.label } : f)
  files.value = matchMaterials(next, rules.value)
}

function storeDraft() {
  if (locked.value) return
  if (!values.value.amountCents) {
    error.value = '保存前请填写有效金额。'
    return
  }
  const draft: SavedDraft = {
    ...values.value, attachments: files.value.map(file => ({ ...file })), requestId: formRequestId(),
    ...(cloud.value ? { cloud: { ...cloud.value } } : {}),
    ...(selection.value ? { budgetSelection: { ...selection.value } } : {}),
    ...(result.value ? { ruleVersion: result.value.ruleVersion } : {}),
    ...supplement.value,
    ...(repair.value ? { repairId: repair.value.id } : {}),
  }
  saveDraft(draft)
}

let savedKey = ''
let pending: { key: string; data: SaveDraft } | undefined

function draftData(): SaveDraft {
  return {
    ...values.value, ...selection.value, requestId: requestId(),
    attachmentIds: files.value.map(file => file.id),
    materialCodes: files.value.map(file => file.code || ''),
    ...(result.value ? { ruleVersion: result.value.ruleVersion } : {}),
    ...supplement.value,
    ...(repair.value ? { repairId: repair.value.id } : {}),
  }
}

async function savePending(operation: NonNullable<typeof pending>) {
  const current = cloud.value
  try {
    const data = current
      ? await updateClaimDraft(current.id, { ...operation.data, version: current.version })
      : await createClaimDraft(operation.data)
    savedKey = operation.key
    cloud.value = { id: data.id, version: data.version, updatedAt: data.updatedAt }
    pending = undefined
    conflict.value = ''
  } catch (e) {
    const status = (e as { status?: number }).status
    if (status && status < 500) pending = undefined
    if (status === 409 || status === 404) conflict.value = '本端内容已保留。请核对云草稿的最新版本。'
    throw e
  }
}

async function persist(force = false) {
  // 上次响应丢失，先按原请求号确认是否已保存，避免同一表单产生两份草稿。
  const key = formKey()
  if (pending) {
    await savePending(pending)
    force = false
  }
  if (force || !cloud.value || savedKey !== key) {
    pending = { key, data: draftData() }
    await savePending(pending)
  }
  return cloud.value!
}

async function syncDraft() {
  if (locked.value || checking.value || budgetLoading.value) return
  error.value = saved.value = ''
  if (amount.value.trim() && !values.value.amountCents) {
    error.value = '金额可留空，填写时请输入正数且最多保留两位小数。'
    return
  }
  if (!values.value.amountCents && !values.value.title && !values.value.description && !files.value.length) {
    error.value = '请先上传一份凭证或填写部分报账信息。'
    return
  }
  syncing.value = true
  try {
    if (values.value.amountCents && !result.value) await runCheck()
    const next = await persist(true)
    saved.value = '已保存云草稿 V' + next.version + '，可在电脑端继续填写。'
  } catch (e) {
    error.value = errorText(e) + (pending ? ' 请保持当前页面并重试保存。' : '')
  } finally { syncing.value = false }
}

async function reload() {
  if (locked.value || budgetLoading.value) return
  syncing.value = true
  try {
    const next = cloud.value ? await getClaimDraft(cloud.value.id) : await sourceDraft(previousId.value, repair.value?.id)
    if (!next) throw new Error('未找到可继续填写的云草稿，请在我的申请中核对提交状态。')
    if (!await confirmAction('重新载入云草稿', '将用云端 V' + next.version + ' 覆盖本端尚未保存的修改。', '重新载入', true)) return
    resume(next)
    pending = undefined
    await refreshBudget()
  } catch (e) { error.value = errorText(e) }
  finally { syncing.value = false }
}

function showFiles() {
  uni.pageScrollTo({ selector: '#claim-files', duration: 180 })
}

function continueForm() {
  if (locked.value) return
  invoiceScan.value = false
  uni.setNavigationBarTitle({ title: previousId.value ? '补件重提' : repair.value ? '维修报账' : cloud.value ? '继续填写报账单' : '发起报账' })
  uni.pageScrollTo({ scrollTop: 0, duration: 160 })
}

function applySentence(patch: SentenceFields) {
  if (locked.value || checking.value || !visible.value) return
  if (repair.value && (patch.amount !== undefined || patch.category !== undefined)) return
  if (patch.amount !== undefined && !parseCents(patch.amount)) return
  if (patch.title) title.value = patch.title
  if (patch.description) description.value = patch.description
  if (patch.category) category.value = patch.category
  if (patch.amount) amount.value = patch.amount
}

function applyScan(patch: ScanPatch) {
  if (locked.value || checking.value || !visible.value || !files.value.length) return
  if (patch.amount !== undefined && (repair.value || !parseCents(patch.amount))) return
  if (patch.title !== undefined) title.value = patch.title
  if (patch.description !== undefined) description.value = patch.description
  // 沿用手填金额的预检和预算重算，保留经办人所选经费项目。
  if (patch.amount !== undefined) amount.value = patch.amount
  scanMessage.value = '已带入所选内容。请核对报账信息，跨端续填前请保存云草稿。'
  if (invoiceScan.value) continueForm()
  else uni.pageScrollTo({ selector: '#claim-entry', duration: 180 })
}

async function runCheck() {
  cancelCheck()
  const id = sequence
  checkError.value = ''
  result.value = undefined
  const cents = parseCents(amount.value)
  if (cents === null) {
    checkError.value = '请输入有效金额，最多保留两位小数。'
    return
  }
  checking.value = true
  try {
    const data = await precheck(category.value, cents)
    if (id !== sequence) return
    result.value = data
    updateFiles(files.value)
    return result.value
  } catch (e) {
    if (id === sequence) checkError.value = errorText(e)
  } finally {
    if (id === sequence) checking.value = false
  }
}

async function submit() {
  if (locked.value || checking.value || budgetIssue.value) return
  const policy = result.value ?? (values.value.amountCents ? await runCheck() : undefined)
  if (locked.value || checking.value || budgetIssue.value) return
  error.value = validateApplication(values.value, files.value.length)
  if (error.value) return
  if (!policy || policy !== result.value) {
    error.value = checkError.value || '请等材料预检和上传完成后再提交。'
    return
  }
  if (unconfirmed.value) { error.value = '本金额档尚未确认，请先保存云草稿并联系财务。'; return }
  if (previousId.value && policy.formal && !resubmissionNote.value.trim()) {
    error.value = '请填写补正说明，回应上次退回意见。'
    return
  }
  error.value = materialIssue(files.value, policy.requirements)
  if (error.value) return
  submitting.value = true
  let submitted = false
  try {
    const funding = project.value && budget.value ? {
      budgetYear: budget.value.year, budgetVersion: budget.value.version, projectCode: project.value.code,
    } : undefined
    const reservation = funding && estimate.value
      ? '将占用项目 ' + funding.projectCode + ' 的额度，预计剩余 ¥' + formatCents(estimate.value.after)
        + (estimate.value.warning ? '，使用率已达预警线。' : '。')
      : ''
    const confirmed = await confirmAction(
      previousId.value ? '确认重新提交' : '确认提交报账',
      '合计 ¥' + formatCents(values.value.amountCents) + '，共 ' + files.value.length + ' 份凭证，材料规则 V' + policy.ruleVersion + '。' + reservation + '提交后将从部门负责人开始逐级审批。',
      '提交',
    )
    if (!confirmed) return
    const id = formRequestId()
    const current = cloud.value || pending ? await persist() : undefined
    const claim = current
      ? await submitClaimDraft(current.id, { version: current.version })
      : await submitClaim({
        ...values.value, ...funding, requestId: id, attachmentIds: files.value.map(f => f.id),
        ruleVersion: policy.ruleVersion, materialCodes: files.value.map(f => f.code!),
        ...supplement.value,
        ...(repair.value ? { repairId: repair.value.id } : {}),
      })
    submitted = true
    const draft = readDraft()
    if (draft && (draft.requestId === id || draft.requestId === savedRequest)) discardDraft()
    openDetail(claim.id, true)
  } catch (e) {
    if ((e as { status?: number })?.status === 409) {
      if (cloud.value || previousId.value || repair.value) conflict.value = '本端内容已保留。如另一端已修改，请重新载入云草稿。'
      priorVersion.value = policy.ruleVersion
      await Promise.all([runCheck(), refreshBudget()])
      error.value = errorText(e) + (result.value ? ' 已重新预检，请核对材料和预算后再操作。' : ' 请重试材料预检。')
    } else {
      error.value = errorText(e) + ' 若网络中断，请先查看“我的申请”，或保持表单不变后重试。'
    }
  } finally {
    if (!submitted) submitting.value = false
  }
}
</script>

<template>
  <view class="sheet">
    <view v-if="loading" class="empty hint">正在读取报账资料…</view>
    <view v-else-if="loadError" class="card">
      <view class="hint">{{ loadError }}</view>
      <button class="link actions" hover-class="pressed" @tap="openClaims('mine')">查看我的申请</button>
    </view>
    <template v-else>
      <view v-if="invoiceScan" class="card scan-head">
        <view class="row">
          <image src="/static/desk-he.png" mode="aspectFit" />
          <view class="scan-copy">
            <view class="heading">众小合 · 发票核对</view>
            <view class="hint tip">拍照或选取发票，核对原件后勾选要带入的字段。</view>
          </view>
        </view>
        <view class="between scan-target">
          <text class="wrap">{{ title || (cloud ? '云草稿' : '新建报账单') }}{{ cloud ? ' · V' + cloud.version : '' }}</text>
          <navigator v-if="newScan && !locked" id="scan-choose" class="link" open-type="redirect" url="/pages/drafts/index?scan=invoice">选择草稿 ›</navigator>
        </view>
      </view>
      <template v-else>
      <view class="card sync-info">
        <view class="between">
          <view class="heading">{{ cloud ? '云草稿 V' + cloud.version : '跨端续填' }}</view>
          <button id="claim-scan" class="link" hover-class="pressed" @tap="showFiles">扫描填单 ↓</button>
        </view>
        <view v-if="cloud" class="hint tip">{{ localTime(cloud.updatedAt) }} 更新 · 修改后请保存云草稿</view>
        <view class="hint tip">核对原件后选择要带入的字段。保存云草稿后可在电脑续填，草稿不占经费。</view>
      </view>
      <view v-if="previousId" class="card">
        <view class="heading">退回意见</view>
        <view id="claim-rejection" class="notice warning wrap">{{ rejection }}</view>
        <view v-if="previousProject" class="hint">原经费项目为 {{ previousProject }}，已释放占用。{{ selection ? '请核对本次选择。' : '补件时请重新选择项目。' }}</view>
        <view class="hint tip">可保留原凭证，或移除后重新上传。重提会保留上一版审批记录。</view>
        <view v-if="original" class="hint wrap tip">
          <view>上版金额 ¥{{ formatCents(original.amountCents) }} · {{ original.title }}</view>
          <view v-if="description.trim() !== original.description">原报账事由　{{ original.description }}</view>
          <view v-for="file in original.attachments" :key="file.id">原材料　{{ file.label }} · {{ file.name }}</view>
        </view>
        <label id="claim-resubmission-note" class="field">
          <view class="between"><text>补正说明{{ result?.formal ? '（重提必填）' : '' }}</text><text class="hint">{{ resubmissionNote.length }} / 1000</text></view>
          <textarea v-model="resubmissionNote" :disabled="locked" maxlength="1000" placeholder="请回应退回意见，说明本次改动及补充材料。" />
        </label>
      </view>
      <RepairSourceCard v-if="repair" :source="repair" editing />
      <SentenceFill mode="claim" :key="cloud?.id || 0" :current="{ title, description, category, amount }"
        :disabled="locked || checking" :repair-locked="!!repair" @apply="applySentence" />
      <view id="claim-entry" class="card">
        <view v-if="scanMessage" id="scan-applied" class="notice">{{ scanMessage }}</view>
        <view class="heading">报账类别</view>
        <view v-if="repair" class="options link">维修 · 来自已验收工单</view>
        <view v-else class="options">
          <button v-for="item in categories" :key="item.code" class="option" :class="{ active: item.code === category }"
            :aria-label="item.label + (item.code === category ? '，已选择' : '')"
            :disabled="locked" hover-class="pressed" @tap="category = item.code">
            {{ item.label }}
          </button>
        </view>
        <view class="between">
          <view class="heading">报账总金额</view>
          <button id="materials-check" class="link" :disabled="locked || checking" hover-class="pressed" @tap="runCheck">{{ checking ? '预检中…' : '材料预检' }}</button>
        </view>
        <view id="claim-amount" class="row amount">
          <text>¥</text>
          <input v-model="amount" type="digit" :disabled="locked || !!repair" confirm-type="done" placeholder="0.00"
            aria-label="报账总金额，单位元" placeholder-style="color:#a7b8bd" @confirm="runCheck" />
          <text class="hint">元</text>
        </view>
        <view class="hint tip">{{ repair ? '按批复金额自动预检。' : '填写金额后自动预检。' }}材料清单见下方报账凭证。</view>
        <view v-if="checkError" class="error">{{ checkError }}</view>
        <view v-if="result" class="notice">
          <view class="link">{{ result.formal ? '正式制度 · V' + result.ruleVersion : bands[result.band] }}</view>
          <view v-if="unconfirmed" class="notice warning">本金额档尚未确认，可先保存云草稿。</view>
          <view v-for="(notice, index) in result.notices" :key="index" class="tip">{{ notice }}</view>
          <view v-if="result.approvalSteps.length" class="tip">审批顺序 · {{ result.approvalSteps.join(' → ') }}</view>
        </view>
        <label id="claim-title" class="field">
          <text>报账标题</text>
          <input v-model="title" :disabled="locked" maxlength="100" placeholder="例如，教研活动办公用品采购" />
        </label>
        <label id="claim-description" class="field">
          <view class="between"><text>报账事由</text><text class="hint">{{ description.length }} / 1000</text></view>
          <textarea v-model="description" :disabled="locked" maxlength="1000" placeholder="填写费用用途、时间和明细等" />
        </label>
      </view>
      <view v-if="!budget || budget.required" id="budget-panel" class="card">
        <BudgetPanel :budget="budget" :project="project" :estimate="estimate" :amount-cents="values.amountCents"
          :disabled="locked" :loading="budgetLoading" :issue="budgetIssue" :stale="staleBudget"
          @select="chooseProject" @refresh="refreshBudget" />
      </view>
      </template>
      <view id="claim-files" class="card">
        <view v-if="!invoiceScan && result" class="checklist">
          <view class="policy link wrap">材料规则 V{{ result.ruleVersion }} · {{ result.policyName }}</view>
          <view v-if="priorVersion && priorVersion !== result.ruleVersion" class="notice warning">原规则为 V{{ priorVersion }}，请按当前版本核对材料。</view>
          <view v-for="item in progress" :key="item.code" class="requirement">
            <view class="between">
              <text class="wrap">{{ item.label }}</text>
              <text v-if="item.issue" class="state rejected">{{ item.issue }}</text>
              <text v-else-if="item.count" class="state archived">已齐</text>
            </view>
            <view class="hint">{{ item.quantity }} · 已选 {{ item.count }} 份</view>
          </view>
        </view>
        <view v-else-if="!invoiceScan" class="hint checklist">{{ checking ? '正在核对材料清单…' : checkError || '金额可稍后再填。上传后自动识别，如有偏差可选择材料类别。填入金额后请按制度核对必交材料。' }}</view>
        <Attachments :files="files" editable :invoice-scan="invoiceScan" :heading="invoiceScan ? '扫描发票' : '报账凭证'"
          :rules="fileRules" :disabled="locked" @change="updateFiles" @busy="uploading = $event" />
        <button v-if="invoiceScan" id="scan-manual" class="link manual" :disabled="locked" @tap="continueForm">继续填写报账单 ›</button>
      </view>
      <MaterialPreviews v-if="files.length" :files="files" :version="cloud?.version" :amount-cents="values.amountCents"
        :disabled="locked || checking" :active="visible && !submitting" :has-contract="hasContract"
        :scan-form="scanForm" @scan="applyScan" @editing="editingPreview = $event" />
      <view v-if="editingPreview" class="hint tip">请先保存或取消材料核对记录，再继续填写或提交。</view>
      <view v-if="saved" id="draft-saved" class="notice">{{ saved }}</view>
      <view v-if="conflict" id="draft-conflict" class="notice warning">{{ conflict }}</view>
      <view v-if="error" class="error">{{ error }}</view>
      <view v-if="!invoiceScan || files.length" class="actions">
        <button id="claim-save" class="save-cloud" hover-class="pressed" :disabled="locked || checking || budgetLoading" @tap="syncDraft">
          {{ syncing ? '同步中…' : '保存云草稿' }}
        </button>
        <CampusButton v-if="!invoiceScan" type="primary" block size="large" :round="false" :loading="submitting" :disabled="checking || locked || !!budgetIssue || unconfirmed" @click="submit">
          {{ submitting ? '正在提交' : previousId ? '补件并重新提交' : '提交报账' }}
        </CampusButton>
        <view class="between">
          <button v-if="!invoiceScan" class="link save" hover-class="pressed" :disabled="locked || !!pending" @tap="storeDraft">保存本机草稿</button>
          <button v-if="cloud || (conflict && (previousId || repair))" id="draft-reload" class="link save"
            hover-class="pressed" :disabled="locked || budgetLoading" @tap="reload">重新载入云草稿</button>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.scan-head { background: linear-gradient(110deg,#e1f5eb,#f0f8e7); }
.scan-head image { width: 122rpx; height: 122rpx; margin-right: 22rpx; }
.scan-copy { flex: 1; }
.scan-target { border-top: 1px solid #cbdfd6; margin-top: 24rpx; padding-top: 20rpx; gap: 18rpx; font-size: 28rpx; }
.scan-target .link { flex-shrink: 0; }
.manual { padding: 24rpx 0 4rpx; width: 100%; text-align: center; }
.options { margin: 22rpx 0 40rpx; display: flex; gap: 14rpx; flex-wrap: wrap; }
.option { width: 31%; padding: 19rpx 0; color: var(--ink); border: 1px solid var(--line); border-radius: 16rpx; text-align: center; font-size: 28rpx; }
.option.active { color: var(--brand); background: var(--mist); border-color: var(--brand); font-weight: 650; }
.amount { border-bottom: 2rpx solid #bcd4d4; padding: 12rpx 0; font-size: 46rpx; }
.amount input { flex: 1; width: 0; height: 94rpx; font-size: 52rpx; margin: 0 16rpx; font-weight: 600; }
.tip { margin-top: 14rpx; }
.checklist { padding-bottom: 26rpx; margin-bottom: 26rpx; border-bottom: 1px solid var(--line); }
.requirement { margin-top: 20rpx; }
.requirement .between { gap: 16rpx; }
.save { text-align: center; padding: 30rpx 0 10rpx; }
.sync-info { background: #e5f4ee; border-color: #cfe8df; }
.save-cloud { background: #fff; color: var(--brand); padding: 24rpx 0; margin-bottom: 20rpx; text-align: center; font-size: 30rpx; font-weight: 600; border: 1px solid currentColor; border-radius: 18rpx; }
.save-cloud[disabled] { color: var(--muted); }
</style>

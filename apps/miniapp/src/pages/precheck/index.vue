<script setup lang="ts">
import CampusButton from '@/components/CampusButton.vue'
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { onHide, onLoad, onShow } from '@dcloudio/uni-app'
import Attachments from '@/components/Attachments.vue'
import SentenceFill from '@/components/SentenceFill.vue'
import AiAdvice from '@/components/AiAdvice.vue'
import { guideInput } from '../../../../shared/ai-advice'
import type { SentenceFields } from '@/sentence-fill'
import MaterialPreviews from '@/components/MaterialPreviews.vue'
import CorrectionChecklist from '@/components/CorrectionChecklist.vue'
import type { CorrectionItem } from '@/correction-items'
import { suggestedTitle } from '@/correction-replies'
import { recentChoice, simulatedPath, claimSteps as stepNames, materialIssue as nextMaterialAction, confirmationAnchor, type ConfirmationEdit } from '../../../../shared/teacher-entry'
import { draftResolution, type ConflictRow } from '../../../../shared/draft-resume'
import BudgetPanel from '@/components/BudgetPanel.vue'
import { currentUser, errorText, getBudgetOptions, getClaim, getRepairDraft, precheck, requireUser, submitClaim } from '@/api'
import { createClaimDraft, getClaimDraft, listClaimDrafts, remindClaimPolicy, submitClaimDraft, updateClaimDraft } from '@/api'
import RepairSourceCard from '@/components/RepairSource.vue'
import { verifyRepairSource, type RepairSource } from '@/repairs'
import { estimateBudget, selectedProject, type BudgetOptions, type BudgetSelection } from '@/budget'
import { discardDraft, readDraft, saveDraft, type CloudDraft, type SaveDraft, type SavedDraft } from '@/draft'
import { bands, categories, categoryLabels, formatCents, parseCents, type Category, type PrecheckResult } from '@/domain'
import { localTime, matchMaterials, materialIssue, materialProgress, requestId, validateApplication, type Application, type Attachment, type Claim } from '@/office'
import { confirmAction, openDetail, openClaims } from '@/routing'
import { autoInvoicePatch, undoInvoicePatch, type ScanForm, type ScanPatch } from '../../../../shared/scan-fill'
import { matchingReport, previewInput, type PreviewReport } from '@/material-previews'
import { takeAgentFile } from '@/agents'

const title = ref('')
const category = ref<Category>('procurement')
const amount = ref('')
const description = ref('')
const files = ref<Attachment[]>([])
const step = ref(1)
const editFocus = ref('')
const editFile = ref(0)
watch(step, value => {
  if (value !== 2) { editFocus.value = ''; editFile.value = 0 }
})
const categoryLabel = computed(() => categories.find(item => item.code === category.value)?.label)
const previewEpoch = ref(0)
const invoiceScan = ref(false)
const newScan = ref(false)
const scannedFiles = new Set<number>()
const previousId = ref<number>()
const resubmissionNote = ref('')
const original = ref<Claim>()
const supplement = computed(() => previousId.value
  ? { previousId: previousId.value, ...(resubmissionNote.value.trim() ? { resubmissionNote: resubmissionNote.value.trim() } : {}) } : {})
const repair = ref<RepairSource>()
const rejection = ref('')
const previousProject = ref('')
const loading = ref(true)
const loadError = ref('')
const error = ref('')
const uploading = ref(false)
const failedTransfers = ref(0)
const checking = ref(false)
const submitting = ref(false)
const syncing = ref(false)
const reminding = ref(false)
const cloud = ref<SavedDraft['cloud']>()
const saved = ref('')
const conflict = ref('')
const differences = ref<ConflictRow[]>([])
const choosing = computed(() => !!differences.value.length)
const incomplete = computed(() => differences.value.some(row => !row.choice))
let base: CloudDraft | undefined
let resolution: { latest: CloudDraft; merge: ReturnType<typeof draftResolution<CloudDraft>>; stamp: string } | undefined
const editingPreview = ref(false)
const visible = ref(true)
const autoBusy = ref(false)
const dirty = ref(false)
const saveError = ref('')
let ownerId = 0
let disposed = false
function sameOwner() {
  if (disposed || loadError.value) return false
  const user = currentUser()
  if (user?.id === ownerId && user.roles.includes('teacher')) return true
  loadError.value = '登录身份已变化，请返回工作台重新打开报账。'
  cancelSave()
  cancelCheck()
  return false
}
onHide(() => { visible.value = false; editFocus.value = ''; cancelSave() })
onShow(() => {
  visible.value = true
  if (ownerId && sameOwner()) {
    // Reconnect may have fired while the camera or another page was open.
    if (pending && saveError.value) reconnect({ isConnected: true })
    else scheduleSave()
  }
})
const locked = computed(() => submitting.value || uploading.value || syncing.value || editingPreview.value || reminding.value || choosing.value)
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
const fileRules = computed(() => {
  if (amount.value.trim()) return rules.value
  // 已按制度保存的草稿可能只有通用凭证，未试算前保留它，避免误报“原类别不适用”。
  return files.value.some(f => f.code === 'voucher')
    ? [...scanTypes, { code: 'voucher', label: '报账凭证', min: 0, max: 8 }] : scanTypes
})
const hasContract = computed(() => fileRules.value.some(r => r.code === 'contract'))
const scanForm = computed<ScanForm>(() => ({
  title: title.value, description: description.value, amount: amount.value, repairId: repair.value?.id,
}))
const scanMessage = ref('')
// 只跟踪当前页面新上传的原件。手填（包括主动清空）与明确勾选的内容均归教师保管。
const newFiles = new Set<number>()
const manual = new Set<keyof ScanPatch>()
let derivedTitle = ''
const automatic = ref<ScanPatch>({})
let source: { id: number; task: number; version: number } | undefined
let writing = false
watch(scanForm, (now, before) => {
  scanMessage.value = ''
  if (writing || loading.value || syncing.value) return
  for (const key of ['amount', 'description', 'title'] as const) {
    if (now[key] !== before[key]) {
      manual.add(key)
      delete automatic.value[key]
    }
  }
}, { flush: 'sync' })
watch(() => files.value.map(f => f.id).join(','), () => {
  editFile.value = 0
  if (scanMessage.value) scanMessage.value = '凭证已变更，请重新核对报账信息。'
}, { flush: 'sync' })
const progress = computed(() => materialProgress(files.value, rules.value))
const attachments = ref<{
  completeMaterial: (code?: string, id?: number) => void
  previewPrevious: (id: number) => void
  replaceMaterial: (id: number) => void
}>()
const previews = ref<{ locateCorrection: (id: number, page?: number, line?: number) => boolean }>()
const previousOpen = ref(false)
const amountChanged = computed(() => !!original.value && !!values.value.amountCents && values.value.amountCents !== original.value.amountCents)
const expanded = ref(false)
const checklist = computed(() => expanded.value ? progress.value : progress.value.filter(item => item.issue))
const reminded = ref('')
const reminderKey = computed(() => JSON.stringify([cloud.value?.id, category.value, result.value?.ruleVersion,
  result.value?.fromCents, result.value?.toCents]))
const remindedHere = computed(() => !!reminded.value && reminded.value === reminderKey.value)
const values = computed<Application>(() => ({
  title: title.value.trim(), category: category.value,
  amountCents: parseCents(amount.value) ?? 0, description: description.value.trim(),
}))
const guidance = computed(() => guideInput(category.value, values.value.amountCents, files.value))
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

const routeHint = computed(() => simulatedPath(result.value?.simulation))
const suggestion = computed(() => {
  const data=result.value, plan=budget.value
  if (!data || previousId.value || repair.value || locked.value || conflict.value || checking.value ||
      budgetLoading.value || staleBudget.value || data.amountCents!==values.value.amountCents || data.category!==category.value) return
  return recentChoice(data.simulation, category.value, selection.value?.projectCode || '',
    plan?.required ? plan.projects : [], values.value.amountCents, categoryLabels)
})
function useSuggestion() {
  const pick=suggestion.value
  if (!pick) return
  if (pick.project && !selection.value?.projectCode) chooseProject(pick.project)
  category.value=pick.category
}
function chooseProject(code: string) {
  const plan = budget.value
  if (locked.value || budgetLoading.value || !plan?.required || !plan.projects.some(p => p.code === code)) return
  selection.value = { budgetYear: plan.year, budgetVersion: plan.version, projectCode: code }
  staleBudget.value = false
  changed()
}

async function refreshBudget() {
  if (budgetLoading.value) return
  budgetLoading.value = true
  budgetError.value = ''
  try {
    const plan = await getBudgetOptions()
    if (!sameOwner()) return
    budget.value = plan
    if (selection.value && !project.value) {
      selection.value = undefined
      staleBudget.value = true
    } else if (!selection.value && !previousId.value && !staleBudget.value && plan.required && plan.version) {
      const available = plan.projects.filter(p => p.balance.availableCents > 0)
      if (available.length === 1)
        selection.value = { budgetYear: plan.year, budgetVersion: plan.version, projectCode: available[0].code }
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
  base = draft
  cancelCheck()
  cancelSave()
  previewEpoch.value++
  recognized.clear()
  scannedFiles.clear()
  newFiles.clear()
  manual.clear()
  derivedTitle = ''
  source = undefined
  automatic.value = {}
  reminded.value = ''
  result.value = undefined
  checkError.value = ''
  selection.value = draft.projectCode && draft.budgetYear && draft.budgetVersion
    ? { projectCode: draft.projectCode, budgetYear: draft.budgetYear, budgetVersion: draft.budgetVersion } : undefined
  staleBudget.value = false
  populate(draft)
  cloud.value = { id: draft.id, version: draft.version, updatedAt: draft.updatedAt }
  savedKey = formKey(draft.ruleVersion)
  dirty.value = false
  conflict.value = saved.value = error.value = saveError.value = ''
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
    ownerId = user.id
    if (typeof uni.offNetworkStatusChange === 'function') uni.onNetworkStatusChange?.(reconnect)
    invoiceScan.value = query?.scan === 'invoice'
    newScan.value = invoiceScan.value && !query?.draft && !query?.cloudId && !query?.previousId && !query?.repairId
    const draft = query?.draft === '1' ? readDraft() : undefined
    if (query?.draft === '1' && !draft) throw new Error('本机没有可用草稿。')
    const cloudId = Number(query?.cloudId)
    if (query?.cloudId !== undefined && (!Number.isSafeInteger(cloudId) || cloudId < 1))
      throw new Error('草稿编号无效。')
    const linked = cloudId ? await getClaimDraft(cloudId) : undefined
    if (!sameOwner()) return
    if (cloudId && (!linked || linked.id !== cloudId || !Number.isSafeInteger(linked.version) || linked.version < 1))
      throw new Error('草稿信息有变化，请返回草稿箱刷新。')
    const source = linked ? linked.previousId : draft?.previousId ?? query?.previousId
    const workId = linked ? linked.repairId : draft?.repairId ?? query?.repairId
    if (workId !== undefined && (!Number.isSafeInteger(Number(workId)) || Number(workId) < 1))
      throw new Error('维修工单编号无效。')
    if (source !== undefined) {
      const id = Number(source)
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('单据编号无效。')
      const previous = await getClaim(id)
      if (!sameOwner()) return
      if (!previous.canResubmit || previous.submitterId !== user.id || previous.state !== 'rejected') {
        throw new Error('该版本无法再提交，请在我的申请查看最新进度。')
      }
      previousId.value = id
      original.value = previous
      if (previous.repair || workId !== undefined) {
        repair.value = verifyRepairSource(Number(workId ?? previous.repair?.id), previous, previous.repair)
      }
      rejection.value = previous.records.filter(r => r.revision === previous.revision && r.decision === 'rejected').pop()?.opinion || '请按退回意见修订。'
      // A reply belongs only to the current round. Restore it from the matching draft below.
      populate({ ...previous, resubmissionNote: '' })
      if (previous.budget) previousProject.value = previous.budget.year + ' 年度 · ' + previous.budget.projectCode
      uni.setNavigationBarTitle({ title: '补件重提' })
    } else if (workId !== undefined) {
      const bill = await getRepairDraft(Number(workId))
      if (!sameOwner()) return
      repair.value = verifyRepairSource(Number(workId), bill, bill.source)
      populate({ ...bill, attachments: [] })
      uni.setNavigationBarTitle({ title: '维修报账' })
    }
    const existing = linked || (!draft && await sourceDraft(previousId.value, repair.value?.id))
    if (!sameOwner()) return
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
        newFiles.add(file.id)
        dirty.value = true
        scanMessage.value = '已带入智能体凭证，请核对材料类别和识别内容。'
      }
    }
    if (invoiceScan.value) uni.setNavigationBarTitle({ title: '发票扫描录入' })
    else if (linked || (!previousId.value && (existing || draft || repair.value))) step.value = 2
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
function reconnect(event: { isConnected: boolean }) {
  if (!event.isConnected || !canSave() || !pending || !saveError.value || !sameOwner()) return
  saveError.value = ''
  scheduleSave()
}
onUnmounted(() => { disposed = true; cancelCheck(); cancelSave(); uni.offNetworkStatusChange?.(reconnect) })
watch([category, amount], () => {
  cancelCheck()
  result.value = undefined
  checkError.value = ''
  if (parseCents(amount.value)) timer = setTimeout(runCheck, 300)
}, { flush: 'sync' })
watch(() => formKey(), () => { saved.value = error.value = '' }, { flush: 'sync' })
watch([title, category, amount, description, resubmissionNote], changed, { flush: 'sync' })
watch([checking, budgetLoading, uploading, editingPreview], scheduleSave, { flush: 'sync' })

// 仅补齐未分类且制度允许的凭证，人工指定的类别始终优先。
const recognized = new Map<number, string>()
function recognize(id: number, code: string) {
  if (!visible.value || locked.value || step.value === 3 || !sameOwner()) return
  if (!files.value.some(file => file.id === id && !file.code)) return
  recognized.set(id, code)
  if (rules.value.some(rule => rule.code === code)) updateFiles(files.value)
}

function updateFiles(next: Attachment[], edited = true) {
  if (edited) {
    for (const file of next) if (!files.value.some(f => f.id === file.id)) newFiles.add(file.id)
    if (source && (!next.some(f => f.id === source!.id && (!f.code || ['invoice','voucher'].includes(f.code)))
      || next.some(f => f.id !== source!.id && f.code === 'invoice'))) undoScan()
  }
  if (invoiceScan.value && next.length > files.value.length) {
    newScan.value = false
    for (const file of next) if (!files.value.some(f => f.id === file.id)) scannedFiles.add(file.id)
  }
  // 先按通用凭证识别，等制度预检后再把新增发票匹配到合适的栏位。
  next = next.map(file => {
    if (file.code) return file
    const hint = recognized.get(file.id) ?? (scannedFiles.has(file.id) ? 'invoice' : '')
    const rule = rules.value.find(item => item.code === hint)
    return rule ? { ...file, code: rule.code, label: rule.label } : file
  })
  files.value = matchMaterials(next, rules.value)
  if (edited) changed()
}

function writeScan(patch: ScanPatch) {
  if (patch.title !== undefined) title.value = patch.title
  if (patch.description !== undefined) description.value = patch.description
  if (patch.amount !== undefined) amount.value = patch.amount
}

function undoScan() {
  if (source) newFiles.delete(source.id)
  writing = true
  try { writeScan(undoInvoicePatch(scanForm.value, automatic.value)) }
  finally { writing = false }
  source = undefined
  automatic.value = {}
}

const previewNote = ref('')
watch(() => JSON.stringify([previewInput(files.value, values.value.amountCents),previewEpoch.value]), () => {
  previewNote.value=files.value.length?'部分材料待复核，提交后由财务核对。':''
}, {flush:'sync'})
function autoFill(report: PreviewReport) {
  if (matchingReport(report, previewInput(files.value, values.value.amountCents))) {
    const alerts=(report.issues || []).filter(i=>i.level==='warning').length+
      report.items.reduce((sum,i)=>sum+(i.contract?.findings?.filter(f=>['medium','high'].includes(f.level)).length||0),0)
    previewNote.value=report.items.some(i=>i.state==='running'||i.state==='failed')
      ? '部分材料待复核，提交后由财务核对。' : alerts?'有 '+alerts+' 项风险提示，请核对材料后提交。':''
  }
  if (locked.value || checking.value || !visible.value || step.value === 3 || conflict.value ||
    previousId.value || repair.value || !sameOwner() || !matchingReport(report, previewInput(files.value, values.value.amountCents))
    || report.items.some(i => i.state === 'running')) return
  const invoices = report.items.filter(i => i.voucher?.kind === 'invoice' && !i.contract)
  const item = invoices[0]
  if (invoices.length !== 1 || item.state !== 'ready' || !['', 'invoice', 'voucher'].includes(item.code)) {
    if (source && (invoices.length > 1 || report.items.some(i => i.id === source!.id && i.state === 'ready'))) undoScan()
    return
  }
  if (!newFiles.has(item.id)) return
  if (source?.id === item.id && source.task === item.taskId && source.version === item.version) return
  // 重新核对后的新版本只能更新仍由本次识别填入的值。撤销后同一张票不会再次自动带入。
  const reset = undoInvoicePatch(scanForm.value, automatic.value)
  const patch = autoInvoicePatch(report, { ...scanForm.value, ...reset })
  for (const key of manual) delete patch[key]
  if (!Object.keys(patch).length && !source) return
  source = { id: item.id, task: item.taskId, version: item.version }
  automatic.value = patch
  writing = true
  try { writeScan({ ...reset, ...patch }) }
  finally { writing = false }
}

function storeDraft() {
  if (locked.value || autoBusy.value || pending || !sameOwner()) return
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
let saveTimer: ReturnType<typeof setTimeout> | undefined
const invalidAmount = computed(() => !!amount.value.trim() && !parseCents(amount.value))
const hasInput = computed(() => !!(amount.value.trim() || title.value.trim() || description.value.trim() || files.value.length))

function cancelSave() { clearTimeout(saveTimer) }

// #ifdef MP-WEIXIN
// A back gesture may arrive before the delayed write, or after a failed request.
watch(() => visible.value && (failedTransfers.value > 0 || (dirty.value || autoBusy.value || uploading.value) &&
  (hasInput.value || !!cloud.value || !!pending || uploading.value)), warn => {
  if (warn) uni.enableAlertBeforeUnload?.({ message: '还有内容未同步到云草稿。现在离开可能丢失修改。' })
  else uni.disableAlertBeforeUnload?.()
}, { flush: 'sync' })
// #endif

function changed() {
  if (loading.value || syncing.value || submitting.value) return
  dirty.value = true
  saveError.value = ''
  scheduleSave()
}

function canSave() {
  return !loading.value && !loadError.value && visible.value && !locked.value && !checking.value &&
    !budgetLoading.value && !conflict.value && !autoBusy.value && !disposed
}

function scheduleSave() {
  cancelSave()
  if (!dirty.value || !canSave() || saveError.value || invalidAmount.value || (!hasInput.value && !cloud.value && !pending)) return
  saveTimer = setTimeout(() => syncDraft(true), 950)
}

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
  if (!sameOwner()) throw new Error('登录身份已变化，已停止保存。')
  const current = cloud.value
  try {
    const data = current
      ? await updateClaimDraft(current.id, { ...operation.data, version: current.version })
      : await createClaimDraft(operation.data)
    if (!sameOwner()) throw new Error('登录身份已变化，已停止保存。')
    savedKey = operation.key
    base = data
    cloud.value = { id: data.id, version: data.version, updatedAt: data.updatedAt }
    pending = undefined
    conflict.value = ''
  } catch (e) {
    const status = (e as { status?: number }).status
    if (status && status < 500 && status !== 408) pending = undefined
    if (status === 409 || status === 404 || status === 403) conflict.value = '保存已暂停，本端内容已保留。请核对最新云草稿或查看我的申请。'
    throw e
  }
}

async function persist() {
  // 上次响应丢失，先按原请求号确认是否已保存，避免同一表单产生两份草稿。
  if (pending) {
    await savePending(pending)
    if (!visible.value || invalidAmount.value || checking.value || uploading.value || editingPreview.value) return cloud.value!
  }
  const key = formKey()
  if (!cloud.value || savedKey !== key) {
    pending = { key, data: draftData() }
    await savePending(pending)
  }
  return cloud.value!
}

async function syncDraft(automatic = false) {
  if (!canSave() || !sameOwner() || (automatic && (!dirty.value || saveError.value))) return
  cancelSave()
  saveError.value = saved.value = ''
  if (!automatic) error.value = ''
  if (invalidAmount.value) {
    error.value = '金额可留空，填写时请输入正数且最多保留两位小数。'
    return
  }
  if (!hasInput.value && !cloud.value && !pending) {
    error.value = '请先上传一份凭证或填写部分报账信息。'
    return
  }
  // 自动保存期间仍可编辑。写入始终串行，成功后用当时的快照比较是否还有新修改。
  if (automatic) autoBusy.value = true
  else syncing.value = true
  try {
    if (!automatic && values.value.amountCents && !result.value) await runCheck()
    if (!sameOwner() || !visible.value) return
    await persist()
    dirty.value = invalidAmount.value || savedKey !== formKey()
    if (!dirty.value) saved.value = '已保存云草稿，可在电脑续填'
  } catch (e) {
    if (!sameOwner()) return
    saveError.value = errorText(e) + (pending ? ' 请保持当前页面并重试保存。' : '')
    if (!automatic) error.value = saveError.value
  } finally {
    syncing.value = autoBusy.value = false
    scheduleSave()
  }
}

async function reload() {
  if (locked.value || autoBusy.value || budgetLoading.value || !sameOwner()) return
  if (failedTransfers.value) { error.value = '请先重试或取消未上传的材料。'; materialSection(); return }
  cancelSave()
  syncing.value = true
  try {
    const next = cloud.value ? await getClaimDraft(cloud.value.id) : await sourceDraft(previousId.value, repair.value?.id)
    if (!next) throw new Error('未找到可继续填写的云草稿，请在我的申请中核对提交状态。')
    if (!sameOwner() || !await confirmAction('重新载入云草稿', '将用最新云草稿替换本端尚未保存的修改。', '重新载入', true) || !sameOwner()) return
    resume(next)
    if (step.value === 3) step.value = 2
    pending = undefined
    await refreshBudget()
  } catch (e) { error.value = errorText(e) }
  finally { syncing.value = false; scheduleSave() }
}

function cancelMerge() { resolution = undefined; differences.value = [] }
async function compareCloud() {
  if (locked.value || !conflict.value || autoBusy.value || budgetLoading.value || !sameOwner()) return
  if (!base || !cloud.value) return reload()
  if (invalidAmount.value) { error.value = '请先修正本端金额后再合并。'; return }
  if (failedTransfers.value) { error.value = '请先处理上传失败的材料。'; materialSection(); return }
  cancelSave()
  syncing.value = true
  error.value = ''
  try {
    const latest = await getClaimDraft(cloud.value.id)
    if (!sameOwner() || !visible.value) return
    const local = { ...values.value, ...selection.value, ...supplement.value,
      repairId: repair.value?.id, attachments: files.value }
    const labels: Record<string, string> = {}
    for (const row of [...categories, ...fileRules.value]) labels[row.code] = row.label
    const merge = draftResolution(base, local, latest, labels)
    resolution = { latest, merge, stamp: formKey() }
    differences.value = merge.rows
    if (!choosing.value) await applyMerge()
    else {
      await nextTick()
      uni.pageScrollTo({ scrollTop: 0, duration: 150 })
    }
  } catch (e) { if (sameOwner()) error.value = errorText(e) }
  finally { syncing.value = false; scheduleSave() }
}
async function applyMerge() {
  if (!resolution || !conflict.value || incomplete.value || !sameOwner() || !visible.value) return
  if (resolution.stamp !== formKey()) {
    cancelMerge()
    error.value = '本端表单又有变化，请重新核对云草稿。'
    return
  }
  syncing.value = true
  try {
    const { latest, merge } = resolution
    const item = merge.resolve(differences.value)
    if (repair.value) verifyRepairSource(repair.value.id, item, repair.value)
    cancelMerge()
    resume(latest)
    populate(item)
    priorVersion.value = latest.ruleVersion
    selection.value = item.projectCode && item.budgetVersion && item.budgetYear
      ? { projectCode: item.projectCode, budgetYear: item.budgetYear, budgetVersion: item.budgetVersion } : undefined
    dirty.value = formKey(latest.ruleVersion) !== savedKey
    step.value = 2
    invoiceScan.value = false
    await Promise.all([refreshBudget(), item.amountCents ? runCheck() : undefined])
    if (sameOwner()) scanMessage.value = '已合并，请核对经费、材料和金额。'
  } catch (e) { if (sameOwner()) error.value = errorText(e) }
  finally { syncing.value = false; scheduleSave() }
}

function showFiles() {
  if (locked.value) return
  step.value = 1
  error.value = ''
  uni.pageScrollTo({ scrollTop: 0, duration: 160 })
}

function continueForm() {
  if (locked.value) return
  step.value = 2
  error.value = ''
  invoiceScan.value = false
  uni.setNavigationBarTitle({ title: previousId.value ? '补件重提' : repair.value ? '维修报账' : cloud.value ? '继续填写报账单' : '发起报账' })
  uni.pageScrollTo({ scrollTop: 0, duration: 160 })
}

async function locateField(selector: string) {
  await nextTick()
  if (!visible.value || !sameOwner()) return
  const canType = step.value === 2 && !locked.value &&
    ['#claim-amount', '#claim-description', '#claim-title', '#claim-resubmission-note'].includes(selector)
  const fallback = () => uni.pageScrollTo({ selector: '#claim-files', duration: 180 })
  uni.pageScrollTo({ selector, duration: canType ? 0 : 180, fail: () => {
    if (!visible.value || !sameOwner()) return
    if (selector.startsWith('#attachment-')) {
      // Native custom components can require a cross-component selector.
      uni.pageScrollTo({ selector: '#claim-files >>> ' + selector, duration: 180, fail: fallback })
    } else fallback()
  } })
  if (canType) editFocus.value = selector
}

async function editFromConfirmation(target: ConfirmationEdit) {
  if (step.value !== 3 || locked.value || busyLabel.value || !visible.value || !sameOwner()) return
  const anchor = confirmationAnchor(target, files.value, !!repair.value, true)
  if (!anchor) return
  step.value = 2
  error.value = ''
  editFile.value = typeof target === 'number' ? target : 0
  await locateField(anchor)
}

function materialSection() {
  if (!locked.value && visible.value) uni.pageScrollTo({ selector: '#claim-files', duration: 180 })
}
function addMissing(code: string) {
  if (!locked.value && visible.value && sameOwner()) attachments.value?.completeMaterial(code)
}
function showPrevious(id: number) {
  if (!locked.value && visible.value && sameOwner()) attachments.value?.previewPrevious(id)
}
function locateCorrection(item: CorrectionItem) {
  const id = item.attachmentId
  if (!id || locked.value || !visible.value || !sameOwner() || !original.value?.attachments.some(f => f.id === id)) return
  if (files.value.some(f => f.id === id) && previews.value?.locateCorrection(id, item.page, item.line)) return
  attachments.value?.previewPrevious(id)
}
function replaceCorrection(id: number) {
  if (!locked.value && visible.value && sameOwner()) attachments.value?.replaceMaterial(id)
}

// Manual users may describe the expense once. Never replace a cleared or previously entered title.
function fillTitle() {
  if (title.value !== derivedTitle || manual.has('title') || previousId.value || repair.value || locked.value) return
  derivedTitle = suggestedTitle(description.value)
  writing = true
  try { title.value = derivedTitle }
  finally { writing = false }
}

async function confirmReplacement(next: string) {
  const before = formKey()
  const agreed = await confirmAction('确认修改补件金额', '当前 ¥' + formatCents(values.value.amountCents)
    + '，将改为 ¥' + formatCents(parseCents(next)!) + '。请确认是否为整单报账金额。', '修改金额')
  return agreed && before === formKey() && !locked.value && visible.value && sameOwner()
}
async function applySentence(patch: SentenceFields) {
  if (locked.value || checking.value || !visible.value) return
  if (repair.value && (patch.amount !== undefined || patch.category !== undefined)) return
  if (patch.amount !== undefined && !parseCents(patch.amount)) return
  if (previousId.value && patch.amount && values.value.amountCents && parseCents(patch.amount) !== values.value.amountCents
    && !await confirmReplacement(patch.amount)) return
  if (patch.title) title.value = patch.title
  if (patch.description) description.value = patch.description
  if (patch.category) category.value = patch.category
  if (patch.amount) amount.value = patch.amount
}

async function applyScan(patch: ScanPatch) {
  // 写入新金额会取消旧预检，不能在预审刷新期间丢掉用户确认的合计。
  if (locked.value || !visible.value || !files.value.length) return
  if (patch.amount !== undefined && (repair.value || !parseCents(patch.amount))) return
  if (previousId.value && patch.amount && values.value.amountCents && parseCents(patch.amount) !== values.value.amountCents
    && !await confirmReplacement(patch.amount)) return
  // 沿用手填金额的预检和预算重算，保留经办人所选经费项目。
  writeScan(patch)
  scanMessage.value = '已带入所选内容，请对照原件核对报账信息。'
  continueForm()
  uni.pageScrollTo({ selector: '#claim-entry', duration: 180 })
}

async function runCheck() {
  if (!sameOwner()) return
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
    if (id !== sequence || !sameOwner()) return
    result.value = data
    updateFiles(files.value, false)
    return result.value
  } catch (e) {
    if (id === sequence) checkError.value = errorText(e)
  } finally {
    if (id === sequence) checking.value = false
  }
}

async function validateForm() {
  if (locked.value || checking.value || conflict.value || !sameOwner()) return
  const policy = result.value ?? (values.value.amountCents ? await runCheck() : undefined)
  if (locked.value || checking.value || conflict.value || !sameOwner()) return
  const issue = blocker.value
  error.value = issue?.message || issue?.detail || issue?.label || ''
  if (issue) return
  if (!policy || policy !== result.value) {
    error.value = checkError.value || '请等材料预检和上传完成后再提交。'
    return
  }
  return policy
}

// 主按钮显示当前能做的事。未核定时可以先留存金额和附件，核定后仍须逐项校验才能提交。
type Guide = { label: string; detail?: string; message?: string; target?: string; action?: 'reload' | 'remind' | 'check' | 'budget' | 'material'
  code?: string; id?: number }
const blocker = computed<Guide | undefined>(() => {
  if (editingPreview.value) return { label: '继续核对凭证', detail: '请先保存核对记录或取消修改。', target: '#preview-editor' }
  if (failedTransfers.value) return { label: '处理上传失败的材料', detail: '还有 ' + failedTransfers.value + ' 份未上传，请单独重试或取消。', target: '#claim-files' }
  if (conflict.value) return { label: cloud.value || previousId.value || repair.value ? '核对云草稿' : '查看我的申请', action: 'reload' }
  if (!values.value.amountCents) return { label: '填写报账金额', detail: invalidAmount.value ? '请输入正数，最多两位小数。' : '', target: '#claim-amount' }
  if (unconfirmed.value) return {
    label: remindedHere.value ? '刷新材料清单' : '保存并提醒管理员',
    message: '本金额档尚未确认，请先保存云草稿并联系财务。',
    detail: remindedHere.value ? '已提醒管理员。待制度核定后再提交。' : categoryLabel.value + '类当前金额档尚未核定，暂不能提交。',
    action: remindedHere.value ? 'check' : 'remind',
  }
  if (!result.value) return { label: checkError.value ? '重试材料预检' : '核对材料清单', action: 'check', detail: checkError.value }
  if (!values.value.description) return { label: '填写报账事由', target: '#claim-description' }
  if (values.value.description.length > 1000) return { label: '修改报账事由', detail: '报账事由最多 1000 字。', target: '#claim-description' }
  if (!values.value.title) return { label: '填写报账标题', target: '#claim-title' }
  if (values.value.title.length > 100) return { label: '修改报账标题', detail: '报账标题最多 100 字。', target: '#claim-title' }
  if (previousId.value && result.value.formal && !resubmissionNote.value.trim())
    return { label: '填写补正说明', target: '#claim-resubmission-note' }
  if (resubmissionNote.value.trim().length > 1000) return { label: '修改补正说明', detail: '补正说明最多 1000 字。', target: '#claim-resubmission-note' }
  const issue = nextMaterialAction(rules.value, files.value)
  const message = validateApplication(values.value, files.value.length) || materialIssue(files.value, rules.value)
  if (issue?.kind === 'reduce') return { label: issue.label, detail: issue.hint,
    message, target: issue.id ? '#material-' + issue.id : '#claim-files' }
  if (issue) return { label: issue.label, detail: issue.hint, action: 'material', id: issue.id, code: issue.code, message }
  if (message) return { label: '核对报账凭证', detail: message, target: '#claim-files' }
  if (budgetIssue.value) return budget.value?.version && budget.value.projects.length
    ? { label: '选择经费项目', target: '#budget-panel', detail: budgetIssue.value }
    : { label: '刷新预算', action: 'budget', target: '#budget-panel', detail: budgetIssue.value }
})
// Step one allows manual entry without a file. The header, action bar and
// confirmation step all consume the very same blocker after that.
const guide = computed(() => step.value === 1 && !conflict.value && !failedTransfers.value && !editingPreview.value
  ? undefined : blocker.value)
const busyLabel = computed(() => choosing.value ? '请先选择保留内容' : uploading.value ? '正在上传…' : syncing.value ? '正在同步…' : reminding.value ? '正在提醒…'
  : submitting.value ? '正在提交…' : step.value !== 1 && checking.value ? '正在核对清单…'
  : step.value !== 1 && budgetLoading.value ? '正在读取预算…'
  : autoBusy.value && (step.value === 3 || conflict.value || guide.value?.action === 'remind') ? '正在同步…' : '')
const primaryLabel = computed(() => busyLabel.value || guide.value?.label ||
  (step.value === 1 ? files.value.length ? '下一步 · 核对信息' : '直接手填' : '下一步 · 确认提交'))

async function remindPolicy() {
  if (!unconfirmed.value || !canSave() || !sameOwner()) return
  const key = formKey()
  await syncDraft()
  if (saveError.value || conflict.value || locked.value || !cloud.value || key !== savedKey || key !== formKey()
    || !visible.value || !sameOwner() || !unconfirmed.value) return
  reminding.value = true
  try {
    const response = await remindClaimPolicy(cloud.value.id, cloud.value.version)
    if (!sameOwner() || key !== formKey()) return
    if (response.state === 'sent' || response.state === 'already') {
      reminded.value = reminderKey.value
    } else {
      priorVersion.value = result.value?.ruleVersion
      await runCheck()
    }
  } catch (e) {
    if (!sameOwner()) return
    if ((e as { status?: number }).status === 409) conflict.value = '云草稿已变化，请核对后重新提醒。'
    else error.value = '草稿已保存，提醒失败。' + errorText(e)
  } finally {
    reminding.value = false
    scheduleSave()
  }
}

async function advance() {
  if (busyLabel.value || !sameOwner() || !visible.value) return
  const next = guide.value
  if (!next) return step.value === 1 ? continueForm() : review()
  if (step.value === 3) continueForm()
  if (next.action === 'reload') return cloud.value || previousId.value || repair.value ? compareCloud() : openClaims('mine')
  if (next.action === 'remind') return remindPolicy()
  if (next.action === 'check') {
    if (await runCheck() && !guide.value) await review()
    return
  }
  if (next.action === 'budget') void refreshBudget()
  if (next.action === 'material') attachments.value?.completeMaterial(next.code, next.id)
  if (next.target || next.action === 'material') {
    await locateField(next.target || (next.id ? '#material-' + next.id : '#claim-files'))
  }
}

async function review() {
  if (step.value !== 2 || locked.value) return
  if (!await validateForm()) {
    if (error.value && visible.value) {
      await nextTick()
      uni.pageScrollTo({ selector: '#claim-error', duration: 180 })
    }
    return
  }
  if (step.value !== 2 || locked.value || !visible.value) return
  step.value = 3
  uni.pageScrollTo({ scrollTop: 0, duration: 160 })
}

async function submit() {
  if (autoBusy.value) return
  const startStep = step.value
  const policy = await validateForm()
  if (!policy || startStep !== step.value || locked.value || autoBusy.value || !sameOwner() || !visible.value) return
  cancelSave()
  submitting.value = true
  let submitted = false
  let sent = false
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
      '合计 ¥' + formatCents(values.value.amountCents) + '，共 ' + files.value.length + ' 份凭证。' + reservation + '提交后将进入审批。',
      '提交',
    )
    if (!confirmed || !sameOwner() || !visible.value) return
    const id = formRequestId()
    const current = cloud.value || pending ? await persist() : undefined
    if (!sameOwner() || !visible.value) return
    sent = true
    const claim = current
      ? await submitClaimDraft(current.id, { version: current.version })
      : await submitClaim({
        ...values.value, ...funding, requestId: id, attachmentIds: files.value.map(f => f.id),
        ruleVersion: policy.ruleVersion, materialCodes: files.value.map(f => f.code!),
        ...supplement.value,
        ...(repair.value ? { repairId: repair.value.id } : {}),
      })
    submitted = true
    dirty.value = false
    if (!sameOwner()) return
    const draft = readDraft()
    if (draft && (draft.requestId === id || draft.requestId === savedRequest)) discardDraft()
    openDetail(claim.id, true, 'submitted')
  } catch (e) {
    if (!sameOwner()) return
    if ((e as { status?: number })?.status === 409) {
      if (cloud.value && /草稿/.test(errorText(e))) conflict.value = '本端内容已保留，请重新载入云草稿或查看我的申请。'
      priorVersion.value = policy.ruleVersion
      await Promise.all([runCheck(), refreshBudget()])
      step.value = 2
      error.value = errorText(e) + (result.value ? ' 已重新预检，请核对材料和预算后再操作。' : ' 请重试材料预检。')
    } else {
      error.value = errorText(e) + ' 若网络中断，请先查看“我的申请”，或保持表单不变后重试。'
    }
  } finally {
    if (!submitted) submitting.value = false
    if (!sent && !pending) scheduleSave()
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
      <view class="between steps">
        <view v-for="(name, i) in stepNames" :key="name" :id="'claim-step-' + (i + 1)" class="row stage"
          :class="{ active: step === i + 1, done: step > i + 1 }">
          <text>{{ step > i + 1 ? '✓' : i + 1 }}</text>{{ name }}
        </view>
      </view>
      <view v-if="choosing" id="draft-differences" class="card">
        <view class="heading">两端都修改了 {{ differences.length }} 项</view>
        <view class="hint tip">请逐项选择，其余修改自动合并。合并后仍需核对提交。</view>
        <view v-for="row in differences" :key="row.key" class="divider">
          <view class="hint wrap">{{ row.label }} · 修改前 {{ row.before }}</view>
          <button class="merge-choice wrap" :class="{ selected: row.choice === 'local' }" @tap="row.choice = 'local'">
            {{ row.choice === 'local' ? '✓ ' : '' }}本端　{{ row.local }}
          </button>
          <button class="merge-choice wrap" :class="{ selected: row.choice === 'cloud' }" @tap="row.choice = 'cloud'">
            {{ row.choice === 'cloud' ? '✓ ' : '' }}云端　{{ row.cloud }}
          </button>
        </view>
        <view class="between tip">
          <button class="link save" @tap="cancelMerge">暂不合并</button>
          <button class="link save" :disabled="incomplete || syncing" @tap="applyMerge">合并到草稿</button>
        </view>
      </view>
      <view v-if="step === 1 && !previousId" class="card scan-head">
        <view class="row">
          <image src="/static/desk-ke.png" mode="aspectFit" />
          <view class="scan-copy">
            <view class="heading">众小科 · {{ invoiceScan ? '发票扫描' : '报账助手' }}</view>
            <view class="hint tip">{{ repair ? '维修金额已锁定，请上传并核对凭证。' : '单张发票自动填空，多张可合并。也可下一步手填。' }}</view>
          </view>
        </view>
        <view v-if="invoiceScan || (!previousId && !repair && !cloud && !hasInput)" class="between scan-target">
          <text class="wrap">{{ title || (cloud ? '云草稿' : '新建报账单') }}</text>
          <navigator v-if="newScan && !locked" id="scan-choose" class="link" open-type="redirect" url="/pages/drafts/index?scan=invoice">选择草稿 ›</navigator>
          <navigator v-else-if="!invoiceScan && !locked" class="link" open-type="redirect" url="/pages/drafts/index">继续已有草稿 ›</navigator>
        </view>
      </view>
      <view v-if="original && step !== 3" class="card">
        <CorrectionChecklist :key="previewEpoch" :compact="step === 2" :previous="original" :opinion="rejection" :files="files"
          :disabled="locked" :note="resubmissionNote" @answer="resubmissionNote = $event"
          @locate="locateCorrection" @replace="replaceCorrection" @materials="materialSection" />
        <AiAdvice v-if="visible && !locked && step === 1"
          :input="{ scene: 'supplement', claimId: original.id, revision: original.revision }" />
        <view v-if="previousProject" class="hint">原经费项目为 {{ previousProject }}，已释放占用。{{ selection ? '请核对本次选择。' : '补件时请重新选择项目。' }}</view>
        <button class="between previous" :disabled="locked" @tap="previousOpen = !previousOpen">
          <text>上版金额 ¥{{ formatCents(original.amountCents) }}</text>
          <text class="link">{{ previousOpen ? '收起' : '对照上版' }}</text>
        </button>
        <view v-if="previousOpen" class="hint wrap tip">
          <view>{{ original.title }}</view>
          <view v-if="description.trim() !== original.description">原报账事由　{{ original.description }}</view>
          <button v-for="file in original.attachments" :key="file.id" :disabled="locked" class="link old-file wrap"
            @tap="showPrevious(file.id)">{{ file.label }} · {{ file.name }} ›</button>
        </view>
        <label v-show="step === 2" id="claim-resubmission-note" class="field">
          <view class="between"><text>补正说明{{ result?.formal ? '（重提必填）' : '' }}</text><text class="hint">{{ resubmissionNote.length }} / 1000</text></view>
          <textarea v-model="resubmissionNote" :focus="editFocus === '#claim-resubmission-note'" @blur="editFocus = ''"
            :disabled="locked" maxlength="1000" placeholder="请回应退回意见，说明本次改动及补充材料。" />
        </label>
      </view>
      <view v-show="step === 2" class="check-fields">
        <RepairSourceCard v-if="repair" :source="repair" editing />
        <SentenceFill mode="claim" :key="previewEpoch" :current="{ title, description, category, amount }"
          :disabled="locked || checking" :repair-locked="!!repair" @apply="applySentence" />
        <view id="claim-entry" class="card">
          <view v-if="scanMessage" id="scan-applied" class="notice">{{ scanMessage }}</view>
          <view class="between">
            <view class="heading">报账类别</view>
            <button id="claim-scan" class="link" :disabled="locked" hover-class="pressed" @tap="showFiles">扫描填单</button>
          </view>
          <view v-if="repair" class="options link">维修 · 来自已验收工单</view>
          <view v-else class="options">
            <button v-for="item in categories" :key="item.code" class="option" :class="{ active: item.code === category }"
              :aria-label="item.label + (item.code === category ? '，已选择' : '')"
              :disabled="locked" hover-class="pressed" @tap="category = item.code">
              {{ item.label }}
            </button>
          </view>
          <view v-if="suggestion" id="claim-habit" class="notice between">
            <text class="hint wrap">{{ suggestion.reason }}</text>
            <button class="link" @tap="useSuggestion">{{ suggestion.label }}</button>
          </view>
          <view class="notice between">
            <text class="wrap" aria-live="polite">{{ busyLabel || (guide ? guide.detail || guide.label : '可进入确认页，请再核对金额和材料。') }}</text>
            <button v-if="guide && !busyLabel" class="link guide-action" hover-class="pressed" @tap="advance">{{ guide.detail ? guide.label : '去处理' }} ›</button>
          </view>
        <view class="between">
            <view class="heading">报账总金额</view>
            <button id="materials-check" class="link" :disabled="locked || checking" hover-class="pressed" @tap="runCheck">{{ checking ? '预检中…' : '材料预检' }}</button>
          </view>
          <view id="claim-amount" class="row amount">
            <text>¥</text>
            <input v-model="amount" :focus="editFocus === '#claim-amount'" @blur="editFocus = ''"
              type="digit" :disabled="locked || !!repair" confirm-type="done" placeholder="0.00"
              aria-label="报账总金额，单位元" placeholder-style="color:#a7b8bd" @confirm="runCheck" />
            <text class="hint">元</text>
          </view>
          <view v-if="repair" class="hint tip">按批复金额自动核对。</view>
          <view v-if="amountChanged && original" class="notice warning">金额已变更，上版 ¥{{ formatCents(original.amountCents) }}。请核对整单合计。</view>
          <view v-if="checkError" class="error">{{ checkError }}</view>
          <view v-if="unconfirmed" id="claim-policy" class="notice warning">
            {{ remindedHere ? '已提醒学校管理员，核定后可重新检查制度并提交。' : '学校尚未核定这一档的材料要求。可用下方按钮保存草稿并提醒管理员，无需重复填单。' }}
          </view>
          <label id="claim-description" class="field">
            <view class="between"><text>报账事由</text><text class="hint">{{ description.length }} / 1000</text></view>
            <textarea v-model="description" :focus="editFocus === '#claim-description'" :disabled="locked" maxlength="1000"
              @blur="editFocus = ''; fillTitle()" placeholder="填写用途，例如教研活动办公用品采购" />
          </label>
          <label id="claim-title" class="field">
            <text>报账标题</text>
            <input v-model="title" :focus="editFocus === '#claim-title'" @blur="editFocus = ''"
              :disabled="locked" maxlength="100" :placeholder="previousId || repair ? '输入报账标题' : '根据事由生成，也可自行填写'" />
          </label>
        </view>
        <view v-if="!budget || budget.required" id="budget-panel" class="card">
          <BudgetPanel :budget="budget" :project="project" :estimate="estimate" :amount-cents="values.amountCents"
            :disabled="locked" :loading="budgetLoading" :issue="budgetIssue" :stale="staleBudget"
            @select="chooseProject" @refresh="refreshBudget" />
        </view>
      </view>
      <view v-show="step !== 3" class="check-files">
        <view id="claim-files" class="card">
          <view v-if="!invoiceScan && result" class="checklist">
            <button id="claim-checklist" class="between policy" @tap="expanded = !expanded">
              <text class="heading">{{ unconfirmed ? '清单待核定' : checklist.length || !files.length ? '材料清单' : '查看材料要求' }}</text>
              <text class="link">{{ expanded ? '收起' : '查看全部' }}</text>
            </button>
            <view v-if="expanded" class="hint wrap tip">
              <view>{{ result.policyName }} · V{{ result.ruleVersion }}{{ result.formal ? '' : ' · ' + bands[result.band] }}</view>
              <view v-for="(notice, index) in result.notices" :key="index">{{ notice }}</view>
            </view>
            <view v-if="priorVersion && priorVersion !== result.ruleVersion" class="notice warning">材料要求有更新，请按新清单核对。</view>
            <view v-for="item in checklist" :key="item.code" class="requirement">
              <view class="between">
                <text class="wrap">{{ item.label }}</text>
                <text v-if="item.issue" class="state rejected">{{ item.issue }}</text>
                <text v-else-if="item.count" class="state archived">已齐</text>
              </view>
              <button v-if="item.count < item.min && files.length < 8 && !unconfirmed && !failedTransfers" :id="'complete-' + item.code"
                class="link add-missing" :disabled="locked" @tap="addMissing(item.code)">补传{{ item.label }} ›</button>
              <view v-if="expanded" class="hint">{{ item.quantity }} · 已选 {{ item.count }} 份</view>
            </view>
          </view>
          <view v-else-if="step === 2" class="hint checklist">{{ checking ? '正在核对材料清单…' : '填写金额后将显示必交材料。' }}</view>
          <AiAdvice v-if="step === 2 && result && visible && !locked && !checking && values.amountCents"
            :input="guidance" :stamp="result.ruleVersion" />
          <Attachments ref="attachments" :files="files" :highlight-id="editFile" :previous-files="original?.attachments" editable resumable @failures="failedTransfers = $event"
            :invoice-scan="invoiceScan" :heading="invoiceScan ? '扫描发票' : '报账凭证'"
            :rules="fileRules" :disabled="locked" @change="updateFiles" @busy="uploading = $event" />
          <button v-if="invoiceScan" id="scan-manual" class="link manual" :disabled="locked" @tap="continueForm">继续填写报账单 ›</button>
        </view>
        <MaterialPreviews v-if="files.length" ref="previews" :files="files" :version="previewEpoch" :amount-cents="values.amountCents"
          :disabled="locked" :active="visible && !submitting && step !== 3" :has-contract="hasContract"
          :scan-form="scanForm" :automatic="automatic" @analyzed="autoFill" @undo="undoScan"
          @recognized="recognize" @scan="applyScan" @editing="editingPreview = $event" />
      </view>
      <view v-if="step === 3" id="claim-summary" class="card summary">
        <view class="between">
          <text class="state archived">{{ categoryLabel }}报账</text>
          <text class="hint">{{ files.length }} 份凭证</text>
        </view>
        <view class="summary-row">
          <view class="total wrap">¥{{ formatCents(values.amountCents) }}</view>
          <button v-if="!repair" id="confirm-edit-amount" class="link" :disabled="!!busyLabel" hover-class="pressed"
            @tap="editFromConfirmation('amount')">改金额</button>
        </view>
        <view v-if="amountChanged && original" class="notice warning">上版 ¥{{ formatCents(original.amountCents) }}，本次将按新金额提交。</view>
        <view class="heading wrap">{{ values.title }}</view>
        <view class="summary-row tip">
          <view class="wrap">{{ values.description }}</view>
          <button id="confirm-edit-description" class="link" :disabled="!!busyLabel" hover-class="pressed"
            @tap="editFromConfirmation('description')">改事由</button>
        </view>
        <view v-if="repair" class="hint tip">维修工单 · {{ repair.no }}</view>
        <view v-if="resubmissionNote.trim()" class="notice summary-row">
          <view class="wrap">补正说明　{{ resubmissionNote.trim() }}</view>
          <button id="confirm-edit-note" class="link" :disabled="!!busyLabel" hover-class="pressed"
            @tap="editFromConfirmation('resubmission-note')">改说明</button>
        </view>
        <view v-if="project && estimate" class="notice wrap" :class="{ warning: estimate.warning }">
          <view class="summary-row">
            <view class="wrap">经费项目　{{ project.name }} · {{ project.code }}</view>
            <button id="confirm-edit-project" class="link" :disabled="!!busyLabel" hover-class="pressed"
              @tap="editFromConfirmation('project')">改项目</button>
          </view>
          <view>提交后预计可用 ¥{{ formatCents(estimate.after) }}</view>
          <view v-if="estimate.warning">已达预警线，请核实后提交。</view>
        </view>
        <view class="divider">
          <view v-for="file in files" :key="file.id" class="summary-row">
            <view class="wrap"><text class="hint">{{ file.label }}　</text>{{ file.name }}</view>
            <button :id="'confirm-edit-file-' + file.id" class="link" :disabled="!!busyLabel" hover-class="pressed"
              :aria-label="'核对材料 ' + file.name" @tap="editFromConfirmation(file.id)">核对</button>
          </view>
        </view>
        <view v-if="result" class="hint tip">{{ result.policyName }} · V{{ result.ruleVersion }} · 已核对必需材料</view>
        <view v-if="previewNote" class="notice warning">{{ previewNote }}</view>
        <view v-if="routeHint" id="claim-route" class="divider tip wrap">{{ routeHint }}</view>
        <view v-else-if="result && result.approvalSteps.length" class="divider">
          <view class="hint">默认审批顺序</view>
          <view class="link wrap tip">{{ result.approvalSteps.join(' → ') }}</view>
          <view class="hint tip">提交时按部门、类别和金额匹配流程，实际进度见报账详情。</view>
        </view>
      </view>
      <view v-if="conflict && !choosing" id="draft-conflict" class="notice warning">
        {{ conflict }}
        <button v-if="cloud" class="link tip" :disabled="locked || autoBusy || budgetLoading" @tap="compareCloud">核对并合并</button>
        <button class="link tip" @tap="openClaims('mine')">查看我的申请</button>
      </view>
      <view v-if="saveError && !conflict" id="draft-save-error" class="notice warning">未能保存。{{ saveError }}</view>
      <view v-if="error && error !== saveError" id="claim-error" class="error">{{ error }}</view>
      <view class="between draft-tools">
        <button class="link save" hover-class="pressed" :disabled="locked || autoBusy || !!pending" @tap="storeDraft">保存本机草稿</button>
        <button v-if="cloud || (conflict && (previousId || repair))" id="draft-reload" class="link save"
          hover-class="pressed" :disabled="locked || autoBusy || budgetLoading" @tap="reload">重新载入云草稿</button>
      </view>
      <view class="claim-actions">
        <view v-if="guide?.detail" id="claim-guide" class="guide wrap">{{ guide.detail }}</view>
        <view class="between sync-info">
          <view v-if="conflict" class="hint">云草稿有变化，请先核对</view>
          <view v-else-if="syncing || autoBusy" class="hint">正在保存云草稿…</view>
          <view v-else-if="saveError" class="hint">未保存，请重试</view>
          <view v-else-if="invalidAmount" class="hint">金额有误，暂未保存</view>
          <view v-else-if="saved" id="draft-saved" class="hint">{{ saved }}</view>
          <view v-else-if="dirty && (hasInput || cloud)" class="hint">等待自动保存…</view>
          <view v-else-if="cloud" class="hint">云草稿 · {{ localTime(cloud.updatedAt) }}</view>
          <view v-else class="hint">自动保存云草稿，不占经费</view>
          <button id="claim-save" class="link" hover-class="pressed" :disabled="locked || autoBusy || checking || budgetLoading || !!conflict" @tap="syncDraft()">
            {{ saveError && !conflict ? '重试保存' : '保存云草稿' }}
          </button>
        </view>
        <view class="row controls">
          <button v-if="step > 1" id="claim-back" class="link back" :disabled="locked" hover-class="pressed"
            @tap="step === 2 ? showFiles() : continueForm()">上一步</button>
          <button v-if="step < 3 || guide" id="claim-next" class="next" :disabled="!!busyLabel"
            hover-class="pressed" @tap="advance">{{ primaryLabel }}</button>
          <view v-else id="claim-submit" class="finish">
            <CampusButton type="primary" block size="large" :round="false" :loading="submitting" :disabled="!!busyLabel" @click="submit">
              {{ busyLabel || (previousId ? '补件并重新提交' : '提交报账') }}
            </CampusButton>
          </view>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.merge-choice { width:100%; margin-top:16rpx; padding:18rpx; text-align:left; border:1px solid var(--line); border-radius:14rpx; }
.merge-choice.selected { color:var(--brand); background:var(--mist); border-color:currentColor; }
.guide-action { flex-shrink:0; max-width:42%; margin-left:12rpx; min-height:62rpx; }
.scan-head { background: linear-gradient(110deg,#e4f2ff,#eefaf9); }
.scan-head image { width: 104rpx; height: 104rpx; margin-right: 20rpx; }
.previous { width: 100%; margin-top: 16rpx; padding: 18rpx 0 6rpx; border-top: 1px solid var(--line); color: var(--ink); font-size: 27rpx; }
.old-file, .add-missing { text-align: left; font-size: 27rpx; padding: 16rpx 0; }
#claim-entry .field { margin-top: 21rpx; }
#claim-entry textarea, #claim-resubmission-note textarea { height: 136rpx; }
.scan-copy { flex: 1; }
.scan-target { border-top: 1px solid #cbdfd6; margin-top: 24rpx; padding-top: 20rpx; gap: 18rpx; font-size: 28rpx; }
.scan-target .link { flex-shrink: 0; }
.manual { padding: 24rpx 0 4rpx; width: 100%; text-align: center; }
.options { margin: 16rpx 0 28rpx; display: flex; gap: 10rpx; flex-wrap: wrap; }
.option { flex: 1; min-width: 96rpx; padding: 18rpx 0; color: var(--ink); border: 1px solid var(--line); border-radius: 16rpx; text-align: center; font-size: 27rpx; }
.option.active { color: var(--brand); background: var(--mist); border-color: var(--brand); font-weight: 650; }
.amount { border-bottom: 2rpx solid #bcd4d4; padding: 12rpx 0; font-size: 46rpx; }
.amount input { flex: 1; width: 0; height: 94rpx; font-size: 52rpx; margin: 0 16rpx; font-weight: 600; }
.tip { margin-top: 14rpx; }
.checklist { padding-bottom: 26rpx; margin-bottom: 26rpx; border-bottom: 1px solid var(--line); }
.policy { width: 100%; }
.guide { padding: 10rpx 16rpx; margin-top: 10rpx; max-height: 100rpx; overflow-y: auto; font-size: 25rpx; color: #864507; background: #fff6e6; border-radius: 12rpx; }
.requirement { margin-top: 20rpx; }
.requirement .between { gap: 16rpx; }
.steps { gap: 8rpx; margin: 4rpx 0 26rpx; }
.stage { color: var(--muted); gap: 8rpx; font-size: 26rpx; }
.stage text { border-radius: 50%; text-align: center; width: 38rpx; line-height: 38rpx; background: #e3eae8; }
.stage.active, .stage.done { color: var(--brand); }
.stage.active { font-weight: 650; }
.stage.active text { background: var(--brand); color: #fff; }
.stage.done text { background: #d4efe6; }
.check-fields, .check-files { margin-top: 22rpx; }
.total { font-size: 56rpx; font-weight: 650; margin: 20rpx 0 10rpx; color: var(--brand); }
.summary-row { display: flex; align-items: baseline; justify-content: space-between; gap: 16rpx; }
.summary-row .wrap { min-width: 0; }
.summary-row button { flex: none; font-size: 26rpx; padding: 16rpx 0 16rpx 10rpx; }
.divider { margin-top: 24rpx; padding-top: 16rpx; border-top: 1px solid var(--line); }
.draft-tools { margin: 8rpx 0; }
.save { padding: 22rpx 0; font-size: 26rpx; color: var(--muted); }
.claim-actions { position: sticky; z-index: 5; bottom: 0; margin: 0 -24rpx calc(-48rpx - env(safe-area-inset-bottom)); padding: 4rpx 24rpx calc(20rpx + env(safe-area-inset-bottom)); background: white; border-top: 1px solid var(--line); }
.sync-info { gap: 12rpx; min-height: 78rpx; }
.sync-info .hint { font-size: 24rpx; }
.sync-info button { flex-shrink: 0; padding: 16rpx 0 16rpx 6rpx; font-size: 26rpx; }
.controls { gap: 16rpx; }
.next, .back { padding: 22rpx 14rpx; border-radius: 18rpx; text-align: center; font-weight: 600; font-size: 30rpx; }
.back { width: 28%; background: var(--mist); }
.next, .finish { flex: 1; min-width: 0; }
.next { color: white; background: var(--brand); white-space: normal; overflow-wrap: anywhere; }
button[disabled] { opacity: .6; }
</style>

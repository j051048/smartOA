<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { Check, Cloud, Download, RefreshCw, Upload, X } from '@lucide/vue'
import { ApiError, downloadAttachment, errorText, request, sessionGeneration } from './api'
import { createReadGuard } from './scoped-read'
import { categories, formatAmount, precheck, quantityText, toCents, type Precheck } from './reimbursement'
import { localTime, type Claim, type User } from './office'
import type { RepairSource } from './repairs'
import { checkAmount, checkSource, checkSubmission, checkUpload, draftAction, fromClaim, selection, sameContent,
  type CloudDraft, type DraftFields, type Material, type RepairDraft, type StartDraft } from './claim-drafts'
import { canStart, createDraftWriter, defaultProject, inferredType } from './draft-sync'
import { createInvoiceFill } from './invoice-fill'
import BudgetTrial from './BudgetTrial.vue'
import AiAdvice from './AiAdvice.vue'
import { guideInput } from '../../shared/ai-advice'
import DraftConfirmation from './DraftConfirmation.vue'
import RepairFiles from './RepairFiles.vue'
import MaterialPreviews from './MaterialPreviews.vue'
import CorrectionReplies from './CorrectionReplies.vue'
import type { CorrectionItem } from '../../shared/correction-items'
import SentenceFill from './SentenceFill.vue'
import type { SentenceFields } from '../../miniapp/src/sentence-fill'
import helperImage from '../../miniapp/src/static/desk-he.png'
import type { ScanPatch } from '../../shared/scan-fill'
import { recentChoice, simulatedPath, claimSteps as steps, confirmationAnchor, type ConfirmationEdit } from '../../shared/teacher-entry'
import { suggestedTitle } from '../../shared/correction-replies'
import { draftResolution, type ConflictRow } from '../../shared/draft-resume'
import { materialUpload, type UploadRow } from '../../shared/material-upload'

const props = defineProps<{ user: User; target: StartDraft; drafts: CloudDraft[]; draftError: string }>()
const emit = defineEmits<{ closed: []; submitted: [claim: Claim]; choose: [id: number] }>()
const invoiceScan = ref('scan' in props.target ? !!props.target.scan : 'category' in props.target && !props.target.amountCents)
const confirming = ref(false)
const step = computed(() => confirming.value || retrying.value ? 3 : invoiceScan.value ? 1 : 2)
const manualCodes = new Set<number>()
const inferred = ref(new Map<number, string>())
const identity = props.user.id
const generation = sessionGeneration()
const active = () => open.value && !reads.released() && props.user.id === identity && sessionGeneration() === generation
const top = ref<HTMLElement>()
function continueForm(back = false) {
  invoiceScan.value = back
  top.value?.scrollIntoView({ block: 'start' })
}
function chooseDraft(event: Event) {
  const id = Number((event.target as HTMLSelectElement).value)
  if (active() && !locked.value && !dirty.value && !saving.value && !saved.value && props.drafts.some(d => d.id === id)) emit('choose', id)
}
const open = ref(true)
const checks = createReadGuard()
const reads = createReadGuard()
const busy = ref('')
const failure = ref('')
const conflict = ref(false)
const differences = ref<ConflictRow[]>([])
let resolution: { latest: CloudDraft; merge: ReturnType<typeof draftResolution<CloudDraft>>; stamp: string } | undefined
const choosing = computed(() => !!differences.value.length)
const incomplete = computed(() => differences.value.some(row => !row.choice))
const transfers = ref<UploadRow[]>([])
const failedTransfers = computed(() => transfers.value.filter(row => row.state === '失败').length)
let batch: ReturnType<typeof materialUpload<File, Material>> | undefined
const syncFailure = ref('')
const saving = ref(false)
const unresolved = ref(false)
const stale = ref(false)
const closing = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let precheckTimer: ReturnType<typeof setTimeout> | undefined
const checkFailure = ref('')
const checking = ref(false)
const result = ref<Precheck>()
const previous = ref<Claim>()
const repair = ref<RepairSource>()
const form = ref<DraftFields>()
const saved = ref<CloudDraft>()
const loaded = ref(0)
const amount = ref('')
const cents = computed(() => toCents(amount.value))
const project = ref('')
const confirmedProject = ref('')
const budget = ref<InstanceType<typeof BudgetTrial>>()
const previews = ref<InstanceType<typeof MaterialPreviews>>()
const supplementFile = ref<HTMLInputElement>()
const supplementCode = ref('')
const reminder = ref('')
const fill = createInvoiceFill()
const auto = fill.applied
const scanForm = computed(() => ({
  title: form.value?.title ?? '', description: form.value?.description ?? '', amount: amount.value, repairId: form.value?.repairId,
}))
const retrying = ref(false)
const locked = computed(() => !!busy.value || retrying.value || stale.value || closing.value || choosing.value)
const currentProject = computed(() => {
  const data = budget.value?.data
  return data ? selection(data, project.value) : undefined
})
const changedBudget = computed(() => {
  const options = budget.value?.data
  const prior = saved.value ?? form.value
  return !!(options && prior?.projectCode && project.value === prior.projectCode &&
    (!currentProject.value || ((prior.budgetYear !== options.year || prior.budgetVersion !== options.version)
      && confirmedProject.value !== JSON.stringify(currentProject.value))))
})
const suggestion = computed(() => {
  const f=form.value, policy=result.value, plan=budget.value?.data
  if (!f || !policy || f.previousId || repair.value || f.repairId || conflict.value || checking.value ||
      locked.value || budget.value?.busy || changedBudget.value || !cents.value ||
      policy.category!==f.category || policy.amountCents!==cents.value) return
  return recentChoice(policy.simulation, f.category, project.value, plan?.required ? plan.projects : [], cents.value, categories)
})
function useSuggestion() {
  const pick=suggestion.value
  if (!pick || !form.value) return
  if (pick.project && !project.value) project.value=pick.project
  form.value.category=pick.category
}
function confirmProject() { confirmedProject.value = JSON.stringify(currentProject.value) || '' }
const userInput = computed(() => JSON.stringify([form.value?.title, form.value?.category, form.value?.description,
  amount.value, project.value, confirmedProject.value, form.value?.attachments, form.value?.resubmissionNote]))
const snapshot = ref('')
const dirty = computed(() => !!form.value && userInput.value !== snapshot.value && (!!saved.value ||
  !!amount.value || form.value.category !== 'procurement' || canStart(form.value)))
const syncState = computed(() => conflict.value ? 'conflict' : saving.value ? 'saving' :
  syncFailure.value || unresolved.value ? 'error' : dirty.value ? 'pending' : saved.value ? 'saved' : 'new')
const syncHint = computed(() => {
  switch (syncState.value) {
    case 'conflict': return '草稿有变化，请先核对'
    case 'saving': return '正在保存…'
    case 'error': return '有修改尚未保存'
    case 'pending': return '等待保存…'
    case 'saved': return '已保存 · ' + localTime(saved.value!.updatedAt)
    default: return '填写或上传后自动保存'
  }
})
function writerForDrawer() {
  return createDraftWriter({
    active: () => active() && !retrying.value && !conflict.value,
    current: () => saved.value,
    write: (path, body) => request<CloudDraft>(path, body),
    adopt: (updated, stamp) => {
      saved.value = updated
      snapshot.value = stamp
    },
  })
}
let writer = writerForDrawer()
const showMaterial = (code: string) => result.value?.requirements.find(r => r.code === code)?.label ||
  scanTypes.find(r => r.code === code)?.label || previous.value?.attachments.find(f => f.code === code)?.label || '待核对'
const reason = computed(() => previous.value?.records.find(r => r.decision === 'rejected' && r.revision === previous.value?.revision)?.opinion)
const unconfirmed = computed(() => result.value?.formal && !result.value.confirmed)
const reminderKey = computed(() => JSON.stringify([form.value?.category, cents.value, result.value?.ruleVersion]))
const reminded = computed(() => unconfirmed.value && reminder.value === reminderKey.value)
const action = computed(() => form.value ? draftAction(fields(), result.value, budget.value?.data) : undefined)
const primaryLabel = computed(() => retrying.value ? '重试本次提交' : conflict.value ? '请先核对云草稿'
  : checking.value || budget.value?.busy ? '正在核对…' : failedTransfers.value ? '处理上传失败的材料'
  : reminded.value ? '刷新材料清单' : action.value?.label)
const actionHint = computed(() => {
  if (conflict.value) return '本端内容已保留，请核对云草稿。'
  if (retrying.value || busy.value || invoiceScan.value) return ''
  if (checking.value || budget.value?.busy) return '正在核对材料清单与项目经费…'
  if (failedTransfers.value) return '有 ' + failedTransfers.value + ' 份材料未上传，请单独重试或取消。'
  if (reminded.value) return '已登记管理员待办。学校核定此档制度后，刷新清单即可继续。'
  return checkAmount(amount.value) || action.value?.hint
})
const draftChanges = computed(() => {
  const prior = previous.value, next = form.value
  if (!prior || !next) return []
  const rows: string[] = []
  if (prior.category !== next.category) rows.push('类别　' + categories[prior.category] + ' → ' + categories[next.category])
  if (prior.amountCents !== cents.value) rows.push('金额　¥' + formatAmount(prior.amountCents) + ' → ' + (cents.value ? '¥' + formatAmount(cents.value) : '待填'))
  if (prior.title !== next.title.trim()) rows.push('原标题　' + prior.title)
  if (prior.description !== next.description.trim()) rows.push('原事由　' + prior.description)
  for (const old of prior.attachments) {
    const current = next.attachments.find(f => f.id === old.id)
    if (!current) rows.push('移除　' + old.label + ' · ' + old.name)
    else if (old.code !== current.code) rows.push('改类　' + old.name + ' · ' + old.label + ' → ' +
      showMaterial(current.code))
  }
  for (const file of next.attachments) if (!prior.attachments.some(f => f.id === file.id)) rows.push('新增　' + file.name)
  return rows
})

async function canLeave() {
  if (busy.value || closing.value || (previews.value && !await previews.value.canLeave())) return false
  if (!active()) return true
  closing.value = true
  try {
    clearTimeout(timer)
    if (saving.value) await writer.idle()?.catch(() => {})
    if (dirty.value && !retrying.value && !conflict.value && !syncFailure.value) await sync()
    if (!dirty.value && !retrying.value && !unresolved.value && !saving.value && !failedTransfers.value) return true
    const leave = await ElMessageBox.confirm(retrying.value ? '提交结果尚未确认，建议先重试或前往我的申请核对。' :
      failedTransfers.value ? '还有材料未上传，关闭后需重新选择。未保存的修改也可能丢失。' :
      '有修改还未保存，关闭后可能丢失。' + (syncFailure.value || ''),
      '关闭报账草稿？', { type: 'warning', confirmButtonText: '关闭', cancelButtonText: '继续编辑' }).catch(() => false)
    return !!leave
  } finally { closing.value = false }
}
defineExpose({ canLeave })
async function close(done: () => void) { if (await canLeave()) { stop(); done() } }
function warn(event: BeforeUnloadEvent) {
  if (active() && (dirty.value || busy.value || saving.value || unresolved.value || retrying.value || failedTransfers.value)) { event.preventDefault(); event.returnValue = '' }
}
function problem(e: unknown) {
  if (e instanceof ApiError && e.disconnected) return '暂时无法连接，请检查网络后重试。'
  return e instanceof Error ? e.message : errorText(e)
}

async function load() {
  if (!active() || locked.value || saving.value || unresolved.value) return
  if (form.value) {
    busy.value = '准备重新载入'
    clearTimeout(timer)
    const yes = await ElMessageBox.confirm('将用最新草稿替换当前表单。未保存的修改和上传失败的材料将丢失。', '重新载入草稿？',
      { confirmButtonText: '重新载入', cancelButtonText: '保留本端内容' }).catch(() => false)
    busy.value = ''
    if (!yes || !active()) return
  }
  const ticket = reads.begin()
  busy.value = '正在读取草稿'
  failure.value = ''
  try {
    const target = props.target
    const get = <T,>(path: string) => {
      if (!active() || !reads.accepts(ticket)) throw new Error('请重新打开报账。')
      return request<T>(path, undefined, undefined, ticket.signal)
    }
    let id = saved.value?.id ?? ('id' in target ? target.id : undefined)
    if (!id && ('previousId' in target || 'repairId' in target)) {
      id = (await get<CloudDraft[]>('claim-drafts')).find(d => 'previousId' in target
        ? d.previousId === target.previousId : d.repairId === target.repairId && !d.previousId)?.id
    }
    const cloud = id ? await get<CloudDraft>('claim-drafts/' + id) : undefined
    if (id && (!cloud || cloud.id !== id || !Number.isSafeInteger(cloud.version) || cloud.version < 1))
      throw new Error('草稿信息有变化，请返回列表刷新。')
    const previousId = cloud?.previousId ?? ('previousId' in target ? target.previousId : undefined)
    const repairId = cloud?.repairId ?? ('repairId' in target ? target.repairId : undefined)
    let prior: Claim | undefined
    let source: RepairSource | undefined
    let base: DraftFields
    if (previousId) {
      prior = await get<Claim>('claims/' + previousId)
      if (prior.submitterId !== props.user.id || prior.id !== previousId) throw new Error('请确认本人退回单。')
      base = fromClaim(prior)
      source = prior.repair ?? undefined
    } else if (repairId) {
      const bill = await get<RepairDraft>('repairs/' + repairId + '/draft')
      if (bill.source.id !== repairId) throw new Error('工单编号已变更。')
      source = bill.source
      base = { ...bill, attachments: [] }
    } else {
      base = { ...('category' in target ? target : { category: 'procurement', amountCents: 0 }), title: '', description: '', attachments: [] }
    }
    const model = cloud ?? base
    const mismatch = checkSource(model, source)
    if (mismatch) throw new Error(mismatch)
    if (!active() || !reads.accepts(ticket)) return
    if (conflict.value && !cloud) throw new Error('原草稿已经变化，请关闭并在草稿列表或我的申请中核对。')
    writer.stop()
    writer = writerForDrawer()
    manualCodes.clear()
    inferred.value.clear()
    transfers.value = []
    batch = undefined
    syncFailure.value = ''
    previous.value = prior
    repair.value = source
    setForm(model, cloud)
    conflict.value = false
    await check()
  } catch (e) {
    if (reads.accepts(ticket)) failure.value = problem(e)
  } finally { if (reads.accepts(ticket)) busy.value = '' }
}
let derivedTitle = ''
function fillTitle() {
  const item = form.value
  if (!item || item.title !== derivedTitle || item.previousId || item.repairId || locked.value ||
      conflict.value || fill.touched('title') || auto.value?.patch.title !== undefined) return
  derivedTitle = suggestedTitle(item.description)
  item.title = derivedTitle
}

function setForm(item: DraftFields, cloud?: CloudDraft) {
  loaded.value++
  fill.reset()
  derivedTitle = ''
  reminder.value = ''
  saved.value = cloud
  form.value = { ...item, attachments: item.attachments.map(f => ({ ...f })) }
  // A returned claim released its hold. Only restore a choice explicitly saved for this supplement.
  project.value = item.previousId && !cloud ? '' : item.projectCode || ''
  confirmedProject.value = ''
  amount.value = item.amountCents ? (item.amountCents / 100).toFixed(2) : ''
  snapshot.value = userInput.value
  if (!cloud && 'category' in props.target && item.amountCents) snapshot.value = ''
}

function defaultCode() { return result.value?.requirements.length === 1 ? result.value.requirements[0].code : '' }
const scanTypes = [
  { code: 'invoice', label: '发票' }, { code: 'receipt', label: '签收单' }, { code: 'contract', label: '合同' },
]
const materialTypes = computed(() => result.value?.requirements ?? (form.value?.attachments.some(f => f.code === 'voucher')
  ? [...scanTypes, { code: 'voucher', label: '报账凭证' }] : scanTypes))
const requiresReclassification = (code: string) => code && !materialTypes.value.some(r => r.code === code)
const checklist = computed(() => result.value?.requirements.map(row => {
  const count = form.value?.attachments.filter(file => file.code === row.code).length ?? 0
  return { ...row, count, status: count < row.min ? '还缺 ' + (row.min - count) + ' 份' :
    count > row.max ? '多选 ' + (count - row.max) + ' 份' : count ? '已选 ' + count + ' 份' : '选交',
    warning: count < row.min || count > row.max }
}) ?? [])
const pending = computed(() => checklist.value.filter(r => r.warning))
function chooseType(file: Material) {
  manualCodes.add(file.id)
  inferred.value.delete(file.id)
}
function applyFields(patch: ScanPatch & Pick<SentenceFields, 'category'>) {
  // 金额改变时同步取消上一轮预检。旧金额的请求不能吞掉已核对的扫描结果。
  if (!form.value || locked.value || patch.amount && !toCents(patch.amount)) return
  if ((patch.category || patch.amount) && (repair.value || form.value.repairId)) return
  for (const key of ['title','description','amount'] as const) if (patch[key]) fill.touch(key)
  if (patch.title) form.value.title = patch.title
  if (patch.description) form.value.description = patch.description
  if (patch.category) form.value.category = patch.category
  if (patch.amount) amount.value = patch.amount
  if (patch.amount || patch.category) void check()
  if (invoiceScan.value) continueForm()
  ElMessage.success('已填入所选内容，请核对报账信息。')
}
function applyAuto(patch: ScanPatch) {
  if (!form.value) return
  if (patch.title !== undefined) form.value.title = patch.title
  if (patch.description !== undefined) form.value.description = patch.description
  if (patch.amount !== undefined) amount.value = patch.amount
}
function undoAuto() {
  if (!locked.value && !conflict.value) applyAuto(fill.undo(scanForm.value))
}
watch([amount, () => form.value?.category], () => {
  clearTimeout(precheckTimer)
  checks.cancel()
  checking.value = false
  result.value = undefined
  checkFailure.value = ''
  if (cents.value && !locked.value && active()) precheckTimer = setTimeout(() => void check(), 360)
}, { flush: 'sync' })

async function check() {
  clearTimeout(precheckTimer)
  if (!active() || !form.value || !cents.value) return
  const ticket = checks.begin()
  checking.value = true
  checkFailure.value = ''
  try {
    const rule = await precheck({ category: form.value.category, amountCents: cents.value })
    if (!active() || !checks.accepts(ticket)) return
    result.value = rule
  } catch (e) {
    if (checks.accepts(ticket)) { result.value = undefined; checkFailure.value = errorText(e) }
  } finally { if (checks.accepts(ticket)) checking.value = false }
}

watch(() => budget.value?.data, data => {
  if (!form.value || !active()) return
  const code = defaultProject(data, form.value, project.value)
  if (code) {
    const clean = !dirty.value && !saving.value
    project.value = code
    if (clean) snapshot.value = userInput.value
  }
})
watch(() => [previews.value?.report, result.value, previews.value?.opened, locked.value,
  form.value?.attachments.map(f => [f.id, f.code])], () => {
  if (!active() || !form.value || locked.value || previews.value?.opened || conflict.value) return
  const report = previews.value?.report
  if (!previous.value && !repair.value) applyAuto(fill.update(scanForm.value, form.value.attachments, report))
  for (const file of form.value.attachments) {
    if (manualCodes.has(file.id)) continue
    const guess = inferred.value.get(file.id)
    if (guess && requiresReclassification(guess) && guess === file.code) {
      const generic = guess !== 'contract' && materialTypes.value.some(r => r.code === 'voucher')
      file.code = generic ? 'voucher' : ''
      inferred.value.delete(file.id)
    }
    if (file.code) continue
    const type = inferredType(file, report, result.value) || defaultCode()
    if (type) { file.code = type; inferred.value.set(file.id, type) }
  }
})

function requestMaterial(code: string) {
  supplementCode.value = code
  supplementFile.value?.click()
}
async function upload(event: Event, replace?: number, code = '') {
  if (!active() || !form.value || locked.value || conflict.value || failedTransfers.value) return
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length) return
  if (code && (!result.value || unconfirmed.value || !pending.value.some(r => r.code === code && r.count < r.min))) {
    failure.value = '所需材料已变化，请按最新清单选择。'
    return
  }
  const list = form.value.attachments
  if (files.length + list.length - Number(replace !== undefined) > 8 || replace !== undefined && (!list[replace] || files.length !== 1)) {
    failure.value = '每笔最多 8 份材料，替换时请只选一份。'
    return
  }
  batch = materialUpload<File, Material>(files, replace === undefined ? undefined : list[replace].id, { code: code || defaultCode() })
  await transfer()
}
function skipUpload(index: number) {
  if (!active() || locked.value || !batch) return
  transfers.value = batch.discard(index)
  if (!failedTransfers.value) { batch = undefined; transfers.value = [] }
}
async function transfer(retry?: number) {
  if (!active() || !form.value || locked.value || conflict.value || !batch) return
  failure.value = ''
  busy.value = '正在上传材料'
  try {
    const next = await batch.run({
      retry, active, files: () => form.value!.attachments, limit: 8, message: problem,
      status: rows => { transfers.value = rows },
      send: (original, progress) => {
        const reason = checkUpload([original], 0)
        if (reason) throw new Error(reason)
        const body = new FormData()
        body.append('file', original)
        return request<Material>('attachments', body, 'POST', undefined, progress)
      },
    })
    if (!active() || !form.value) return
    if (next) {
      for (const file of next) if (!form.value.attachments.some(old => file.id === old.id)) fill.uploaded(file.id)
      form.value.attachments = next
    }
    if (!failedTransfers.value) { batch = undefined; transfers.value = [] }
  } catch (e) { failure.value = errorText(e) }
  finally {
    busy.value = ''
    if (active() && form.value && !previous.value && !repair.value)
      applyAuto(fill.update(scanForm.value, form.value.attachments))
    if (active() && dirty.value && !checking.value && !saving.value) void sync()
  }
}
async function download(file: Material) {
  try { await downloadAttachment(file.id, file.name) }
  catch (e) { ElMessage.error(errorText(e)) }
}

function original(row: CorrectionItem) {
  if (!active() || locked.value || previews.value?.opened) return
  const file = previous.value?.attachments.find(f => f.id === row.attachmentId)
  if (!file) return
  if (form.value?.attachments.some(f => f.id === file.id)) {
    if (previews.value?.locateCorrection(row)) return
    ElMessage.info('暂无可用的原文标注，正在下载上版原件。')
  }
  void download(file)
}
function replaceMaterial(id: number) {
  if (!active() || locked.value || conflict.value || !previous.value?.attachments.some(f => f.id === id)
    || !form.value?.attachments.some(f => f.id === id)) return
  top.value?.querySelector<HTMLInputElement>('[data-draft-replace="' + id + '"]')?.click()
}
function checkMaterials() {
  top.value?.querySelector('.materials')?.scrollIntoView({ block: 'start' })
}

function fields(): DraftFields {
  const item = form.value!
  const funds = budget.value?.data
  const baseline = saved.value ?? item
  const prior = project.value && baseline.projectCode === project.value
  const choice = funds && !changedBudget.value ? currentProject.value : prior ? {
    projectCode: baseline.projectCode, budgetYear: baseline.budgetYear, budgetVersion: baseline.budgetVersion,
  } : undefined
  return {
    title: item.title, description: item.description, category: item.category, amountCents: cents.value ?? 0,
    previousId: item.previousId, repairId: item.repairId, attachments: item.attachments,
    resubmissionNote: item.resubmissionNote,
    ruleVersion: result.value?.ruleVersion, ...choice,
  }
}

async function sync() {
  clearTimeout(timer)
  if (saving.value) {
    try { await writer.idle() } catch { return false }
  }
  if (!active() || !form.value || conflict.value || retrying.value || saving.value) return false
  const draft = fields()
  syncFailure.value = checkAmount(amount.value) || checkSource(draft, repair.value)
  if (syncFailure.value || (!saved.value && !canStart(draft) && draft.category === 'procurement' && !unresolved.value)) return false
  saving.value = true
  try {
    await writer.save(draft, userInput.value)
    return active()
  } catch (e) {
    if (active()) {
      conflict.value = e instanceof ApiError && [403, 404, 409].includes(e.status)
      syncFailure.value = conflict.value
        ? '草稿已变化或无权访问。已暂停保存并保留当前内容，请核对云草稿或查看我的申请。'
        : problem(e) + ' 修改仍在本页，请重试保存。'
    }
    return false
  } finally {
    unresolved.value = writer.uncertain()
    saving.value = false
  }
}

watch(userInput, () => {
  if (!conflict.value && !retrying.value) syncFailure.value = ''
  if (!conflict.value && !locked.value) failure.value = ''
}, { flush: 'sync' })
watch([userInput, dirty, locked, checking, saving, syncFailure, conflict, () => budget.value?.busy], () => {
  clearTimeout(timer)
  if (!active() || (!dirty.value && !unresolved.value) || locked.value || checking.value || saving.value ||
    syncFailure.value || conflict.value || budget.value?.busy) return
  timer = setTimeout(() => void sync(), 950)
})
function saveOnReturn() {
  if (document.visibilityState === 'hidden' && active() && dirty.value && !locked.value && !saving.value &&
    !syncFailure.value && !conflict.value && !budget.value?.busy) void sync()
}
function reconnect() {
  if (active() && !locked.value && !saving.value && !conflict.value && !checking.value && writer.uncertain()) void sync()
}
function cancelMerge() { resolution = undefined; differences.value = [] }
async function compareCloud() {
  const base = saved.value
  if (!active() || !base || !form.value || !conflict.value || locked.value || saving.value || previews.value?.opened) return
  if (checkAmount(amount.value)) { failure.value = '请先修正本端金额后再合并。'; return }
  if (failedTransfers.value) { failure.value = '请先取消失败的上传，合并后重新选择。'; checkMaterials(); return }
  busy.value = '正在核对云草稿'
  failure.value = ''
  try {
    const latest = await request<CloudDraft>('claim-drafts/' + base.id)
    if (!active()) return
    const merge = draftResolution(base, fields(), latest, {
      ...categories, ...Object.fromEntries(materialTypes.value.map(r => [r.code, r.label])),
    })
    resolution = { latest, merge, stamp: userInput.value }
    differences.value = merge.rows
    if (!choosing.value) await applyMerge()
    else {
      await nextTick()
      top.value?.querySelector('#draft-differences')?.scrollIntoView({ block: 'start' })
    }
  } catch (e) { if (active()) failure.value = problem(e) }
  finally { busy.value = '' }
}
async function applyMerge() {
  if (!active() || !resolution || incomplete.value || !conflict.value) return
  if (resolution.stamp !== userInput.value) {
    cancelMerge()
    failure.value = '本端表单又有变化，请重新核对云草稿。'
    return
  }
  const { latest, merge } = resolution
  const item = merge.resolve(differences.value)
  const mismatch = checkSource(item, repair.value)
  if (mismatch) { cancelMerge(); failure.value = mismatch; return }
  busy.value = '正在重新核对制度与经费'
  try {
    writer.stop()
    writer = writerForDrawer()
    manualCodes.clear()
    inferred.value.clear()
    cancelMerge()
    setForm(item, latest)
    if (!sameContent({ ...item, ruleVersion: latest.ruleVersion }, latest)) snapshot.value = ''
    syncFailure.value = failure.value = ''
    conflict.value = false
    // setForm replaces the keyed fieldset, so BudgetTrial reloads on mount.
    await check()
    if (active()) ElMessage.success('已合并，请核对经费、材料和金额。')
  } finally { busy.value = '' }
}
async function resolveConflict() {
  const draft = saved.value
  if (!draft) return
  // A changed budget or policy can also produce a 409. Keep the current
  // data editable only when the server confirms the exact same cloud draft.
  const cloud = await request<CloudDraft>('claim-drafts/' + draft.id).catch(() => undefined)
  if (!active()) return
  conflict.value = !cloud || cloud.id !== draft.id || cloud.version !== draft.version || !sameContent(cloud, draft)
  if (!conflict.value) await Promise.all([check(), budget.value?.refresh()])
}
async function remindAdmin() {
  if (!unconfirmed.value || reminded.value || !active() || locked.value || checking.value || conflict.value) return
  failure.value = ''
  busy.value = '正在保存草稿'
  try {
    if (!await sync() || !saved.value || !active()) return
    const { id, version } = saved.value
    busy.value = '正在登记管理员待办'
    const response = await request<{ state: 'sent' | 'already' | 'ready' | 'changed'; ruleVersion: number }>(
      'claim-drafts/' + id + '/policy-reminder', { version })
    if (!active()) return
    if (response.state === 'sent' || response.state === 'already') {
      reminder.value = reminderKey.value
      ElMessage.success(response.state === 'sent' ? '草稿已保存，已提醒管理员核定材料制度。' : '草稿已保存，管理员已有此项待办。')
    } else {
      ElMessage.info('材料制度已更新，请核对最新清单。')
      await check()
    }
  } catch (e) {
    if (!active()) return
    failure.value = problem(e)
    if (e instanceof ApiError && e.status === 409) await resolveConflict()
  } finally { busy.value = '' }
}
function focusField(selector: string) {
  const field = top.value?.querySelector<HTMLElement>(selector === '#draft-project' && changedBudget.value && currentProject.value
    ? '#draft-project-confirm' : selector)
  field?.scrollIntoView({ block: 'center' })
  field?.focus({ preventScroll: true })
}
async function advance() {
  if (!active() || !form.value || conflict.value || busy.value || closing.value || checking.value || budget.value?.busy) return
  if (retrying.value) return save(true)
  if (failedTransfers.value) { checkMaterials(); return }
  failure.value = ''
  const target = action.value
  if (!target) return
  switch (target.kind) {
    case 'focus': return focusField(target.selector)
    case 'refresh': return check()
    case 'budget': return budget.value?.refresh()
    case 'policy': return reminded.value ? check() : remindAdmin()
    case 'upload': return requestMaterial(target.code)
    case 'submit': return save(true)
  }
}
async function save(submit = false) {
  if (!active() || busy.value || closing.value || conflict.value || !form.value || checking.value || (!submit && retrying.value)) return
  if (submit && failedTransfers.value) { checkMaterials(); return }
  clearTimeout(timer)
  failure.value = checkAmount(amount.value)
  if (failure.value) return
  busy.value = '正在核对'
  let sending = false
  try {
    if (!retrying.value) {
      if (!submit) {
        if (await sync()) ElMessage.success('已保存，可以在其他设备继续填写')
        return
      }
      if (!result.value && cents.value) await check()
      if (!active()) return
      const draft = fields()
      const error = checkSource(draft, repair.value) || checkSubmission(draft, result.value, budget.value?.data)
      if (error) { failure.value = error; return }
      if (!await sync()) return
      if (!saved.value || !sameContent(saved.value, draft)) {
        failure.value = '草稿内容有变化，请核对后重试。'
        return
      }
      const alerts = previews.value?.alertCount ?? 0
      let edit: ConfirmationEdit | undefined
      const summary = ({ cancel }: { cancel: () => void }) => h(DraftConfirmation, { draft, project: budget.value?.project?.name,
        route: simulatedPath(result.value?.simulation),
        policy: result.value ? result.value.policyName+' · V'+result.value.ruleVersion+' · 已核对必需材料' : '',
        after: budget.value?.project ? budget.value.project.balance.availableCents-draft.amountCents : undefined,
        labels: draft.attachments.map(f => showMaterial(f.code)),
        reviewing: !!previews.value?.running || (!!draft.attachments.length && !previews.value?.report), alerts,
        onEdit: (target: ConfirmationEdit) => {
          if (!confirming.value || edit !== undefined || !active()) return
          edit = target
          cancel()
        },
        // The modal restores focus to its opener during the exit transition.
        // Wait for that transition so the editor keeps keyboard focus.
        onVnodeUnmounted: () => nextTick(() => {
          if (edit === undefined || !active() || locked.value || step.value !== 2 || !form.value) return
          const selector = confirmationAnchor(edit, form.value.attachments, !!repair.value)
          if (selector) focusField(selector)
        }),
      })
      confirming.value = true
      busy.value = '请确认报账内容'
      const yes = await ElMessageBox.confirm(summary, draft.previousId ? '第 3 步 · 确认补件重提' : '第 3 步 · 确认报账',
        { confirmButtonText: '确认提交', cancelButtonText: '返回核对', closeOnClickModal: false }).catch(() => false)
      confirming.value = false
      if (!yes || edit !== undefined || !active()) return
      if (!sameContent(saved.value, fields()) || (previews.value?.alertCount ?? 0) > alerts) {
        failure.value = '报账信息或风险提示有变化，请核对后重新确认。'
        return
      }
    }
    if (!active() || !saved.value || saving.value || unresolved.value) return
    busy.value = '正在提交'
    const { id, version } = saved.value
    sending = true
    const claim = await request<Claim>('claim-drafts/' + id + '/submit', { version })
    if (!active()) return
    stop()
    retrying.value = false
    busy.value = ''
    snapshot.value = userInput.value
    open.value = false
    emit('submitted', claim)
    ElMessage.success('已提交报账 ' + claim.claimNo + ' · 第 ' + claim.revision + ' 版')
  } catch (e) {
    if (!active()) return
    retrying.value = sending && e instanceof ApiError && e.disconnected
    failure.value = retrying.value ? '提交结果未确认，请重试本次提交或前往我的申请核对。' : problem(e)
    if (e instanceof ApiError && e.status === 409) await resolveConflict()
  } finally { confirming.value = false; busy.value = '' }
}
function stop() {
  batch = undefined
  transfers.value = []
  cancelMerge()
  clearTimeout(timer)
  clearTimeout(precheckTimer)
  checks.cancel()
  reads.cancel()
  writer.stop()
}
watch(() => props.user.id, user => {
  if (user === identity) return
  stop()
  stale.value = true
  form.value = saved.value = undefined
  open.value = false
}, { flush: 'sync' })
onMounted(() => {
  window.addEventListener('online', reconnect)
  window.addEventListener('beforeunload', warn)
  document.addEventListener('visibilitychange', saveOnReturn)
  void load()
})
onBeforeUnmount(() => {
  stop()
  window.removeEventListener('online', reconnect)
  window.removeEventListener('beforeunload', warn)
  document.removeEventListener('visibilitychange', saveOnReturn)
})
</script>

<template>
  <ElDrawer v-model="open" size="min(830px, 100%)" :title="previous ? '补件重提' : repair ? '维修报账' : '我要报账'"
    :close-on-click-modal="false" :before-close="close" :show-close="!busy" :close-on-press-escape="!busy"
    @closed="emit('closed')">
    <div v-if="form" ref="top" class="draft-editor">
      <ol id="draft-steps" :data-step="step" aria-label="报账步骤">
        <li v-for="(label,i) in steps" :key="label" :class="{ passed: i + 1 < step }" :aria-current="step === i + 1 ? 'step' : undefined">
          <span><Check v-if="i + 1 < step" :size="15" /><template v-else>{{ i + 1 }}</template></span>{{ label }}
        </li>
      </ol>
      <div class="bar">
        <span id="draft-version" role="status" :data-state="syncState"><Cloud :size="17" />{{ syncHint }}
        </span>
        <button v-if="saved && !conflict" id="draft-reload" class="text-link" :disabled="locked || saving || unresolved" @click="load">
          <RefreshCw :size="14" />重新载入</button>
      </div>
      <section v-if="choosing" id="draft-differences" class="rule" aria-label="跨端修改对照">
        <strong>两端都修改了 {{ differences.length }} 项，请逐项选择</strong>
        <p class="hint">其余修改自动合并。合并后仍需核对并确认提交。</p>
        <div v-for="row in differences" :key="row.key" class="compare-row">
          <p>{{ row.label }} · 修改前 {{ row.before }}</p>
          <button v-for="side in (['local','cloud'] as const)" :key="side" :aria-pressed="row.choice === side"
            @click="row.choice = side">{{ side === 'local' ? '本端' : '云端' }}　{{ row[side] }}</button>
        </div>
        <div class="bar">
          <button class="text-link" @click="cancelMerge">暂不合并</button>
          <ElButton type="primary" :disabled="incomplete || !!busy" @click="applyMerge">合并到草稿</ElButton>
        </div>
      </section>
      <div v-if="invoiceScan" class="scan-head">
        <img :src="helperImage" alt="" />
        <div><h3>众小合 · 选票智能填单</h3>
          <p>可一次选多张发票，每张单独一个文件。单张自动补空，多张核对后合并填入。</p>
          <label v-if="!saved && !dirty && drafts.length">继续草稿
            <select id="scan-choose" :disabled="locked" @change="chooseDraft">
              <option value="">新建报账单</option>
              <option v-for="d in drafts" :key="d.id" :value="d.id">{{ d.title || '未命名报账' }} · {{ localTime(d.updatedAt) }}</option>
            </select>
          </label>
          <p v-else-if="draftError && !saved" class="error">草稿列表读取失败，请关闭后刷新重试。</p>
          <b v-else-if="saved">{{ form.title || '继续填写草稿' }}</b>
        </div>
      </div>
      <div v-if="previous" class="prior">
        <CorrectionReplies :key="loaded" :previous="previous" :reason="reason" :files="form.attachments"
          :note="form.resubmissionNote" :disabled="locked || conflict || !!previews?.opened"
          @answer="form.resubmissionNote = $event" @locate="original" @replace="replaceMaterial" @materials="checkMaterials" />
        <AiAdvice v-if="open && !locked" :input="{ scene: 'supplement', claimId: previous.id, revision: previous.revision }" />
        <p v-if="previous.budget">原经费项目为 {{ previous.budget.year }} 年度 · {{ previous.budget.projectName }}，已释放占用。{{ project ? '请核对本次选择。' : '补件时请重新选择项目。' }}</p>
      </div>
      <div v-if="repair" class="source">
        来源工单 {{ repair.no }} · 金额与类别按工单填写，不可更改
        <RepairFiles :files="repair.files" />
      </div>
      <fieldset :key="loaded" :disabled="locked">
        <div v-if="auto" id="draft-auto-summary" role="status">
          <div class="bar">
            <strong><Check :size="16" /> 已按发票填入 {{ Object.keys(auto.patch).length }} 项</strong>
            <button id="draft-auto-undo" class="text-link" :disabled="conflict" @click="undoAuto">撤销自动填写</button>
          </div>
          <template v-if="invoiceScan">
            <p v-if="auto.patch.title || auto.patch.amount">{{ auto.patch.title }} <b v-if="auto.patch.amount">¥ {{ auto.patch.amount }}</b></p>
            <p v-if="auto.patch.description">{{ auto.patch.description }}</p>
          </template>
          <p v-else>请核实金额、用途和报账类型。手动修改的内容会保留。</p>
        </div>
        <div v-show="!invoiceScan">
          <div v-if="!conflict && !retrying" class="rule bar" role="status">
            <span>{{ actionHint || (action?.kind === 'submit' ? '可进入确认页，请再核对金额和材料。' : busy || '正在核对…') }}</span>
            <button v-if="failedTransfers || action?.kind !== 'submit'" class="text-link" type="button"
              :disabled="locked || checking || budget?.busy" @click="advance">{{ primaryLabel }}</button>
          </div>
        <details :open="!auto" class="sentence-box">
          <summary>用一句话填写</summary>
          <SentenceFill mode="claim" :disabled="locked || checking" :repair-locked="!!(repair || form.repairId)"
            :current="{ title: form.title, category: form.category, description: form.description, amount }" @apply="applyFields" />
        </details>
        <div class="form-grid">
          <label>报账类型
            <select id="draft-category" v-model="form.category" :disabled="!!repair">
              <option v-for="(name, key) in categories" :key="key" :value="key">{{ name }}</option>
            </select>
          </label>
          <label>金额（元）
            <input id="draft-amount" v-model="amount" @input="fill.touch('amount')" inputmode="decimal" :disabled="!!repair" placeholder="0.00" />
          </label>
          <p v-if="form.category==='travel'" class="wide hint warn">已提交差旅事前申请的，请回到「差旅与借款」从原单报销并抵扣借款，避免重复占用经费。</p>
          <label class="wide">报账事由
            <textarea id="draft-description" v-model="form.description" @input="fill.touch('description')" @blur="fillTitle" rows="2" maxlength="1000" placeholder="填写用途，例如教研活动办公用品采购"></textarea>
          </label>
          <label class="wide">报账标题
            <input id="draft-title" v-model="form.title" @input="fill.touch('title')" :placeholder="previous || repair ? '输入报账标题' : '根据事由生成，也可自行填写'" maxlength="100" />
          </label>
          <label v-if="previous" class="wide">补正说明{{ result?.formal ? '（重提必填）' : '' }}
            <textarea id="draft-resubmission-note" v-model="form.resubmissionNote" rows="2" maxlength="1000" placeholder="请逐项回应退回意见，说明补充了哪些材料、哪些内容有改动。"></textarea>
          </label>
        </div>
        <div v-if="suggestion" class="row-actions" id="draft-habit">
          <span class="hint">{{ suggestion.reason }}</span>
          <button type="button" class="text-link" @click="useSuggestion">{{ suggestion.label }}</button>
        </div>
        <BudgetTrial ref="budget" v-model="project" editing :amount="cents" :disabled="locked" />
        <p v-if="changedBudget" class="hint warn">
          经费计划已更新，请重新选择或确认本次经费。
          <button v-if="currentProject" id="draft-project-confirm" class="text-link" @click="confirmProject">
            确认使用 {{ currentProject.budgetYear }} 年度 {{ budget?.project?.name }}</button>
        </p>
        </div>
        <section class="materials" :class="{ scanning: invoiceScan }">
          <div class="bar">
            <h3>{{ invoiceScan ? '选取票据' : '报账材料' }} · {{ form.attachments.length }} / 8</h3>
            <button v-if="!invoiceScan" id="draft-precheck" class="text-link" :disabled="checking || !cents" @click="check">
              <RefreshCw :size="14" :class="{ spin: checking }" />{{ checking ? '正在核对' : '刷新清单' }}</button>
          </div>
          <div v-if="!invoiceScan && result" class="rule" :class="{ blocked: unconfirmed }">
            <strong v-if="unconfirmed" id="draft-policy-note">{{ categories[form.category] }} · ¥ {{ formatAmount(result.amountCents) }} 所属金额档待学校核定，以下清单仅供参考。</strong>
            <template v-else>
              <strong v-if="form.attachments.some(f => !f.code || requiresReclassification(f.code))">请先核对下方材料类型</strong>
              <strong v-else-if="!pending.length">所需材料份数已齐</strong>
              <div v-for="r in pending" :key="r.code" class="line">
                <span class="warn">{{ r.label }} · {{ r.status }}</span>
                <button v-if="r.count < r.min && form.attachments.length < 8 && !failedTransfers && !conflict" class="text-link" :data-draft-add="r.code"
                  @click="requestMaterial(r.code)"><Upload :size="14" />补充上传</button>
              </div>
            </template>
            <details>
              <summary>完整清单和制度说明</summary>
              <div v-for="r in checklist" :key="r.code" class="line">
                <span>{{ r.label }} · {{ quantityText(r) }}</span>
                <span :class="{ warn: r.warning }">{{ r.status }}</span>
              </div>
              <p v-for="notice in result.notices" :key="notice" class="hint">{{ notice }}</p>
            </details>
            <input ref="supplementFile" type="file" hidden accept=".pdf,.png,.jpg,.jpeg"
              @change="upload($event, undefined, supplementCode)" />
          </div>
          <p v-else-if="checkFailure" class="hint error">{{ checkFailure }}</p>
          <p v-else-if="!invoiceScan" class="hint">{{ cents ? '正在核对材料清单…' : '填写金额后，将自动列出所需材料。' }}</p>
          <AiAdvice v-if="open && !locked && !checking && !invoiceScan && cents && result"
            :input="guideInput(form.category, cents, form.attachments)" :stamp="result.ruleVersion" />
          <div v-for="(file,i) in form.attachments" :key="file.id" class="file">
            <RepairFiles v-if="/\.(jpe?g|png)$/i.test(file.name)" :files="[file]" photo-title="报账材料" />
            <button v-else class="document" :title="'下载 ' + file.name" @click="download(file)">
              <Download :size="16" /><span>{{ file.name }}</span><small>{{ Math.ceil(file.size / 1024) }} KB</small>
            </button>
            <select :data-draft-code="file.id" v-model="file.code" :aria-label="'材料类型 ' + file.name" @change="chooseType(file)">
              <option value="">待分类</option>
              <option v-if="requiresReclassification(file.code)" disabled :value="file.code">
                {{ showMaterial(file.code) }}{{ result ? '（请重选）' : '' }}</option>
              <option v-for="r in materialTypes" :key="r.code" :value="r.code">{{ r.label }}</option>
            </select>
            <label v-if="!failedTransfers && !conflict" class="pick" :class="{ disabled: locked }">替换
              <input type="file" :data-draft-replace="file.id" accept=".pdf,.png,.jpg,.jpeg" @change="upload($event, i)" />
            </label>
            <button class="icon-link" :aria-label="'移除' + file.name" title="移除材料" :data-draft-remove="file.id" @click="form.attachments.splice(i,1)">
              <X :size="16" /></button>
          </div>
          <div v-if="transfers.length" class="rule" role="status">
            <div v-for="row in transfers" :key="row.index" class="bar upload-row">
              <span>{{ row.name }} · {{ row.state }}<template v-if="row.percent != null"> {{ row.percent }}%{{ row.percent === 100 ? ' · 等待确认' : '' }}</template> {{ row.error }}</span>
              <template v-if="row.error">
                <button v-if="!conflict" class="text-link" :disabled="locked" @click="transfer(row.index)">重试上传</button>
                <button class="text-link" :disabled="locked" @click="skipUpload(row.index)">取消此份</button>
              </template>
            </div>
          </div>
          <label v-if="form.attachments.length < 8 && !failedTransfers && !conflict" class="pick add" :class="{ disabled: locked }">
            <Upload :size="18" />{{ invoiceScan ? '选择票据并识别' : '补充材料' }} <span>JPG、PNG、PDF · 单份 ≤ 5 MB</span>
            <input type="file" id="draft-file" multiple accept=".pdf,.png,.jpg,.jpeg" @change="upload($event)" />
          </label>
        </section>
        <div v-if="previous" class="rule">
          <strong>与第 {{ previous.revision }} 版对照</strong>
          <p v-for="(row, index) in draftChanges" :key="index" class="multiline">{{ row }}</p>
          <p v-if="!draftChanges.length">标题、类别、金额、事由和材料均与上一版相同。</p>
        </div>
        <MaterialPreviews v-if="form.attachments.length && !retrying && busy !== '正在提交' && open" ref="previews"
          :files="form.attachments" :amount="cents" :locked="locked"
          :scan-form="scanForm" @apply="applyFields"
          :accepts-contracts="!!result?.requirements.some(r => r.code === 'contract')" />
      </fieldset>
    </div>
    <p v-else-if="busy">{{ busy }}…</p>
    <template #footer>
      <p v-if="failure" class="issue error" role="alert">{{ failure }}</p>
      <p v-if="syncFailure && syncFailure !== failure" id="draft-sync-error" class="issue error" role="alert">{{ syncFailure }}</p>
      <p v-if="actionHint && !syncFailure && !failure" id="draft-action-hint" class="issue" :class="{ warn: unconfirmed }" role="status">{{ actionHint }}</p>
      <div class="controls">
        <span v-if="busy" role="status">{{ busy }}…</span>
        <ElButton v-if="!form || conflict && !choosing" id="draft-refresh-conflict" :disabled="locked || saving" @click="load">重新载入草稿</ElButton>
        <ElButton v-if="conflict && saved && !choosing" id="draft-merge" type="primary" :disabled="locked || saving || !!previews?.opened" @click="compareCloud">核对并合并</ElButton>
        <template v-if="form">
          <ElButton v-if="!invoiceScan && !retrying" id="draft-back" text :disabled="locked" @click="continueForm(true)">上一步</ElButton>
          <ElButton v-if="!conflict && !retrying && (saved || dirty || syncFailure)" id="draft-save" text :disabled="locked || checking || saving"
            @click="save()"><Cloud :size="16" />{{ syncFailure ? '重试保存' : '立即同步' }}</ElButton>
          <ElButton v-if="invoiceScan" id="scan-manual" type="primary" :disabled="locked" @click="continueForm()">
            {{ form.attachments.length ? '下一步 · 核对信息' : '直接手填' }}</ElButton>
          <ElButton v-else id="draft-submit" type="primary" :disabled="!!busy || checking || budget?.busy || conflict || closing" @click="advance">
            {{ primaryLabel }}</ElButton>
        </template>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped>
.draft-editor { color:#203e42; }
.compare-row { display:grid; gap:8px; grid-template-columns:repeat(2,minmax(0,1fr)); margin-block:12px; overflow-wrap:anywhere; }
.compare-row p { grid-column:1/-1; }
.compare-row button { text-align:left; border:1px solid var(--line); padding:10px; border-radius:8px; color:inherit; background:white; overflow-wrap:anywhere; }
.compare-row button[aria-pressed=true] { outline:2px solid var(--teal); color:var(--teal); }
.upload-row > span { flex:1; min-width:100px; overflow-wrap:anywhere; }
.upload-row button { min-height:36px; }
#draft-steps { display:flex; list-style:none; padding:0; gap:6px; margin:0 0 14px; }
#draft-steps li { display:flex; flex:1; align-items:center; justify-content:center; gap:8px; color:#5c7177; font-size:14px; background:#f1f5f5; border-radius:10px; min-height:46px; }
#draft-steps span { display:grid; place-items:center; width:22px; height:22px; border-radius:50%; border:1px solid currentColor; font-weight:600; }
#draft-steps .passed { background:#e8f7ef; color:#176647; }
#draft-steps [aria-current] { background:var(--teal); color:white; font-weight:600; }
#draft-version[data-state="saved"] { color:#166851; }
#draft-version:is([data-state="error"],[data-state="conflict"]) { color:#a13724; }
#draft-auto-summary { background:#eaf7f2; padding:12px 15px; margin-bottom:14px; border-radius:10px; overflow-wrap:anywhere; }
#draft-auto-summary strong { display:flex; align-items:center; gap:5px; color:#136752; }
#draft-auto-summary p { margin-top:4px; font-size:13px; line-height:1.5; }
#draft-auto-summary b { margin-left:6px; }
#draft-action-hint { font-size:14px; line-height:1.5; }
.draft-editor summary { padding:7px 0; font-size:13px; color:var(--teal); cursor:pointer; width:fit-content; }
.rule.blocked { background:#fff7e9; color:#844e04; }
.scan-head { margin-top:14px; display:flex; align-items:center; gap:18px; padding:18px; border-radius:14px; background:linear-gradient(110deg,#def4ea,#f2f8e9); }
.scan-head img { width:clamp(54px,10vw,92px); }
.scan-head div { min-width:0; overflow-wrap:anywhere; }
.scan-head p { margin:5px 0 10px; color:var(--muted); }
.scan-head label { grid-template-columns: auto minmax(0,1fr); align-items:center; }
.materials.scanning { margin-top:0; padding-top:0; border:0; }
.scanning .add { min-height:104px; font-weight:600; background:#ecfaf6; }
.bar,.bar > span,.controls,.document,.pick,.line { display:flex; align-items:center; gap:9px; }
.bar,.line { justify-content:space-between; }
.bar { flex-wrap:wrap; }
.bar > span { color:var(--muted); font-size:13px; flex-wrap:wrap; }
.bar b { color:#a4630b; font-weight:500; }
.prior,.source,.rule { padding:13px 16px; background:#edf7f4; border-radius:10px; margin-top:12px; }
.prior { color:#824f07; background:#fff6e6; }
.prior p { color:inherit; white-space:pre-wrap; overflow-wrap:anywhere; margin-top:4px; }
fieldset { min-width:0; border:0; margin-top:18px; }
.form-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; margin-top:16px; }
.wide { grid-column:1/-1; }
label { display:grid; gap:7px; font-weight:600; }
input:not([type=file]),select,textarea { min-width:0; width:100%; font:inherit; font-weight:400; color:inherit; padding:9px 11px; border:1px solid #d6e1df; background:white; border-radius:8px; }
input:disabled,select:disabled { color:var(--muted); background:#f6f8f7; }
input:not([type=file]):focus,select:focus,textarea:focus,.draft-editor :deep(#draft-project:focus) { outline:2px solid var(--teal); outline-offset:2px; }
textarea { resize:vertical; line-height:1.55; }
.materials { border-top:1px solid var(--line); margin-top:20px; padding-top:18px; }
.line,.rule { font-size:13px; }
.line { margin-top:7px; color:#3e665f; }
.file { display:grid; grid-template-columns:minmax(0,1fr) minmax(140px,26%) auto auto; align-items:center; gap:10px; margin-top:10px; }
.document { color:var(--teal); padding:12px; background:#f3f8f7; border-radius:8px; }
.document span { text-overflow:ellipsis; white-space:nowrap; overflow:hidden; }
.document small { margin-left:auto; white-space:nowrap; }
.pick { position:relative; cursor:pointer; color:var(--teal); min-height:38px; font-weight:500; }
.pick:focus-within { outline:2px solid var(--teal); }
.pick input { position:absolute; inset:0; width:100%; height:100%; cursor:pointer; opacity:0; }
.pick.disabled { pointer-events:none; opacity:.55; }
.add { justify-content:center; flex-wrap:wrap; border:1px dashed #9ac8bd; background:#f8fcfb; margin-top:14px; padding:15px; border-radius:10px; }
.add span,.controls span { font-size:13px; color:var(--muted); }
.issue { margin-bottom:10px; text-align:left; }
.controls { flex-wrap:wrap; justify-content:flex-end; }
.controls span { margin-right:auto; }
.controls .el-button { margin:0; min-height:38px; }
.controls #draft-submit { max-width:100%; white-space:normal; height:auto; line-height:1.4; overflow-wrap:anywhere; }
@media(max-width:600px){
  #draft-steps li { font-size:12px; gap:4px; }
  #draft-steps span { width:17px; height:17px; }
  .file { grid-template-columns:minmax(0,1fr) auto auto; gap:6px; }
  .file > :first-child { grid-column:1/-1; }
  .controls .el-button { padding-inline:10px; }
  .form-grid { gap:12px; }
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { Cloud, Download, Paperclip, RefreshCw, Upload, X } from '@lucide/vue'
import { ApiError, downloadAttachment, errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { categories, formatAmount, precheck, quantityText, toCents, type Precheck } from './reimbursement'
import { localTime, type Claim, type User } from './office'
import type { RepairSource } from './repairs'
import { checkAmount, checkSource, checkSubmission, checkUpload, createDraftRequest, fromClaim, selection, sameContent,
  type CloudDraft, type DraftFields, type Material, type RepairDraft, type StartDraft } from './claim-drafts'
import BudgetTrial from './BudgetTrial.vue'
import RepairFiles from './RepairFiles.vue'
import MaterialPreviews from './MaterialPreviews.vue'
import SentenceFill from './SentenceFill.vue'
import type { SentenceFields } from '../../miniapp/src/sentence-fill'
import helperImage from '../../miniapp/src/static/desk-he.png'
import type { ScanPatch } from '../../shared/scan-fill'

const props = defineProps<{ user: User; target: StartDraft | { id: number; scan?: boolean }; drafts: CloudDraft[]; draftError: string }>()
const emit = defineEmits<{ closed: []; submitted: [claim: Claim]; choose: [id: number] }>()
const invoiceScan = ref('scan' in props.target && !!props.target.scan)
const scannedFiles = new Set<number>()
const top = ref<HTMLElement>()
function continueForm() {
  invoiceScan.value = false
  top.value?.scrollIntoView({ block: 'start' })
}
function chooseDraft(event: Event) {
  const id = Number((event.target as HTMLSelectElement).value)
  if (!locked.value && !dirty.value && !saved.value && props.drafts.some(d => d.id === id)) emit('choose', id)
}
const open = ref(true)
const checks = createReadGuard()
const reads = createReadGuard()
const busy = ref('')
const failure = ref('')
const conflict = ref(false)
const checkFailure = ref('')
const checking = ref(false)
const result = ref<Precheck>()
const previous = ref<Claim>()
const repair = ref<RepairSource>()
const form = ref<DraftFields>()
const saved = ref<CloudDraft>()
const amount = ref('')
const cents = computed(() => toCents(amount.value))
const project = ref('')
const confirmedProject = ref('')
const budget = ref<InstanceType<typeof BudgetTrial>>()
const previews = ref<InstanceType<typeof MaterialPreviews>>()
const retrying = ref(false)
const locked = computed(() => !!busy.value || retrying.value)
const currentProject = computed(() => {
  const data = budget.value?.data
  return data ? selection(data, project.value) : undefined
})
const changedBudget = computed(() => {
  const options = budget.value?.data
  return !!(options && form.value?.projectCode && project.value === form.value.projectCode &&
    (!currentProject.value || ((form.value.budgetYear !== options.year || form.value.budgetVersion !== options.version)
      && confirmedProject.value !== JSON.stringify(currentProject.value))))
})
function confirmProject() { confirmedProject.value = JSON.stringify(currentProject.value) || '' }
const userInput = computed(() => JSON.stringify([form.value?.title, form.value?.category, form.value?.description,
  amount.value, project.value, confirmedProject.value, form.value?.attachments, form.value?.resubmissionNote]))
const dirty = computed(() => !!form.value && userInput.value !== snapshot.value)
const snapshot = ref('')
const makeSave = createDraftRequest()
const reason = computed(() => previous.value?.records.find(r => r.decision === 'rejected' && r.revision === previous.value?.revision)?.opinion)
const unconfirmed = computed(() => result.value?.formal && !result.value.confirmed)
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
      (result.value?.requirements.find(r => r.code === current.code)?.label || current.code || '待分类'))
  }
  for (const file of next.attachments) if (!prior.attachments.some(f => f.id === file.id)) rows.push('新增　' + file.name)
  return rows
})

async function canLeave() {
  if (busy.value || (previews.value && !await previews.value.canLeave())) return false
  if (!dirty.value && !retrying.value) return true
  return !!await ElMessageBox.confirm(retrying.value ? '提交结果尚未确认，建议先重试或前往我的申请核对。' : '你有未同步的修改，关闭后将丢失本次编辑。',
    '关闭报账草稿？', { type: 'warning', confirmButtonText: '关闭', cancelButtonText: '继续编辑' }).catch(() => false)
}
defineExpose({ canLeave })
async function close(done: () => void) { if (await canLeave()) done() }
function warn(event: BeforeUnloadEvent) {
  if (dirty.value || busy.value || retrying.value) { event.preventDefault(); event.returnValue = '' }
}
function problem(e: unknown) { return e instanceof Error ? e.message : errorText(e) }

async function load() {
  if (busy.value) return
  if (form.value && !(await ElMessageBox.confirm('将用云端最新内容替换当前表单。未同步的修改将丢失。', '重新载入云草稿？',
    { confirmButtonText: '重新载入', cancelButtonText: '保留本端内容' }).catch(() => false))) return
  const ticket = reads.begin()
  busy.value = '正在读取草稿'
  failure.value = ''
  try {
    const target = props.target
    const get = <T,>(path: string) => request<T>(path, undefined, undefined, ticket.signal)
    let id = saved.value?.id ?? ('id' in target ? target.id : undefined)
    if (!id && ('previousId' in target || 'repairId' in target)) {
      id = (await get<CloudDraft[]>('claim-drafts')).find(d => 'previousId' in target
        ? d.previousId === target.previousId : d.repairId === target.repairId && !d.previousId)?.id
    }
    const cloud = id ? await get<CloudDraft>('claim-drafts/' + id) : undefined
    if (cloud && cloud.id !== id) throw new Error('草稿编号异常，请返回列表刷新。')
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
    if (!reads.accepts(ticket)) return
    previous.value = prior
    repair.value = source
    setForm(model, cloud)
    conflict.value = false
    await check()
  } catch (e) {
    if (reads.accepts(ticket)) failure.value = problem(e)
  } finally { if (reads.accepts(ticket)) busy.value = '' }
}
function setForm(item: DraftFields, cloud?: CloudDraft) {
  saved.value = cloud
  form.value = { ...item, attachments: item.attachments.map(f => ({ ...f })) }
  // A returned claim released its hold. Only restore a choice explicitly saved for this supplement.
  project.value = item.previousId && !cloud ? '' : item.projectCode || ''
  confirmedProject.value = ''
  amount.value = item.amountCents ? (item.amountCents / 100).toFixed(2) : ''
  snapshot.value = userInput.value
}

function defaultCode() { return result.value?.requirements.length === 1 ? result.value.requirements[0].code : '' }
const scanTypes = [
  { code: 'invoice', label: '发票' }, { code: 'receipt', label: '签收单' }, { code: 'contract', label: '合同' },
]
const materialTypes = computed(() => result.value?.requirements ?? scanTypes)
const requiresReclassification = (code: string) => code && !materialTypes.value.some(r => r.code === code)
function applyFields(patch: ScanPatch & Pick<SentenceFields, 'category'>) {
  if (!form.value || locked.value || checking.value || patch.amount && !toCents(patch.amount)) return
  if ((patch.category || patch.amount) && (repair.value || form.value.repairId)) return
  if (patch.title) form.value.title = patch.title
  if (patch.description) form.value.description = patch.description
  if (patch.category) form.value.category = patch.category
  if (patch.amount) amount.value = patch.amount
  if (patch.amount || patch.category) void check()
  if (invoiceScan.value) continueForm()
  ElMessage.success('已填入所选内容，请核对表单并保存或提交。')
}
watch([amount, () => form.value?.category], () => {
  checks.cancel()
  checking.value = false
  result.value = undefined
  checkFailure.value = ''
}, { flush: 'sync' })

async function check() {
  if (!form.value || !cents.value) return
  const ticket = checks.begin()
  checking.value = true
  checkFailure.value = ''
  try {
    const rule = await precheck({ category: form.value.category, amountCents: cents.value })
    if (!checks.accepts(ticket)) return
    result.value = rule
    for (const file of form.value.attachments) if (!file.code) file.code = scannedCode(file.id)
  } catch (e) {
    if (checks.accepts(ticket)) { result.value = undefined; checkFailure.value = errorText(e) }
  } finally { if (checks.accepts(ticket)) checking.value = false }
}

function scannedCode(id: number) {
  return scannedFiles.has(id) && result.value?.requirements.some(r => r.code === 'invoice') ? 'invoice' : defaultCode()
}

async function upload(event: Event, replace?: number) {
  if (!form.value || locked.value) return
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length) return
  const list = form.value.attachments
  failure.value = checkUpload(files, list.length - Number(replace !== undefined))
  if (failure.value) return
  try {
    for (const [i, original] of files.entries()) {
      busy.value = '正在上传 ' + (i + 1) + ' / ' + files.length
      const body = new FormData()
      body.append('file', original)
      const file = await request<Material>('attachments', body)
      if (reads.released()) return
      if (replace !== undefined) list.splice(replace, 1, { ...file, code: list[replace].code })
      else {
        if (invoiceScan.value) scannedFiles.add(file.id)
        list.push({ ...file, code: scannedCode(file.id) })
      }
    }
  } catch (e) { failure.value = errorText(e) }
  finally { busy.value = '' }
}
async function download(file: Material) {
  try { await downloadAttachment(file.id, file.name) }
  catch (e) { ElMessage.error(errorText(e)) }
}

function fields(): DraftFields {
  const item = form.value!
  const funds = budget.value?.data
  const prior = project.value && item.projectCode === project.value
  const choice = funds && !changedBudget.value ? currentProject.value : prior ? {
    projectCode: item.projectCode, budgetYear: item.budgetYear, budgetVersion: item.budgetVersion,
  } : undefined
  return {
    title: item.title, description: item.description, category: item.category, amountCents: cents.value ?? 0,
    previousId: item.previousId, repairId: item.repairId, attachments: item.attachments,
    resubmissionNote: item.resubmissionNote,
    ruleVersion: result.value?.ruleVersion, ...choice,
  }
}

async function save(submit = false) {
  if (busy.value || !form.value || checking.value) return
  failure.value = checkAmount(amount.value)
  if (failure.value) return
  busy.value = '正在核对'
  let sending = false
  try {
    conflict.value = false
    if (!retrying.value) {
      if (submit && !result.value && cents.value) await check()
      const draft = fields()
      const error = checkSource(draft, repair.value) || (submit && checkSubmission(draft, result.value, budget.value?.data))
      if (error) { failure.value = error; return }
      if (submit) {
        const summary = '「' + draft.title.trim() + '」 · ¥ ' + formatAmount(draft.amountCents) +
          ' · ' + draft.attachments.length + ' 份材料。' +
          (draft.projectCode ? '将占用项目 ' + draft.projectCode + ' 的经费。' : '') +
          (draft.previousId ? '原单将保留，补件后将重新开始审批。' : '提交后进入部门审批。') +
          (previews.value?.running ? '部分材料仍在预审，提交后将继续审核。' : '') +
          (previews.value?.alertCount ? '预审有 ' + previews.value.alertCount + ' 项风险提示，请确认已核对。' : '')
        const yes = await ElMessageBox.confirm(summary, draft.previousId ? '确认补件重提' : '确认提交报账',
          { confirmButtonText: '确认提交', cancelButtonText: '返回核对' }).catch(() => false)
        if (!yes || reads.released()) return
      }
      const current = saved.value
      if (!submit || !current || !sameContent(current, draft)) {
        busy.value = '正在同步'
        const updated = await request<CloudDraft>(current ? 'claim-drafts/' + current.id : 'claim-drafts',
          makeSave(draft, current?.version))
        if (reads.released()) return
        setForm(updated, updated)
      }
      if (!submit) { ElMessage.success('云草稿已同步，可在其他设备继续填写'); return }
    }
    busy.value = '正在提交'
    const { id, version } = saved.value!
    sending = true
    const claim = await request<Claim>('claim-drafts/' + id + '/submit', { version })
    if (reads.released()) return
    retrying.value = false
    busy.value = ''
    snapshot.value = userInput.value
    open.value = false
    emit('submitted', claim)
    ElMessage.success('已提交报账 ' + claim.claimNo + ' · 第 ' + claim.revision + ' 版')
  } catch (e) {
    if (reads.released()) return
    retrying.value = sending && e instanceof ApiError && e.disconnected
    failure.value = retrying.value ? '提交结果未确认，请重试本次提交或前往我的申请核对。' : problem(e)
    conflict.value = e instanceof ApiError && e.status === 409
  } finally { busy.value = '' }
}
onMounted(() => { window.addEventListener('beforeunload', warn); void load() })
onBeforeUnmount(() => { checks.cancel(); reads.cancel(); window.removeEventListener('beforeunload', warn) })
</script>

<template>
  <ElDrawer v-model="open" size="min(880px, 100%)" :title="invoiceScan ? '发票扫描录入' : previous ? '补件重提' : saved ? '继续填写报账' : '新建报账'"
    :close-on-click-modal="false" :before-close="close" :show-close="!busy" :close-on-press-escape="!busy"
    @closed="emit('closed')">
    <div v-if="form" ref="top" class="draft-editor">
      <div class="bar">
        <span id="draft-version"><Cloud :size="17" />{{ saved ? 'V' + saved.version + ' · ' + localTime(saved.updatedAt) : '未保存' }}
          <b v-if="dirty">有未同步修改</b>
        </span>
        <button v-if="saved" id="draft-reload" class="text-link" :disabled="locked" @click="load">
          <RefreshCw :size="14" />重新载入</button>
      </div>
      <div v-if="invoiceScan" class="scan-head">
        <img :src="helperImage" alt="" />
        <div><h3>众小合 · 发票核对</h3>
          <p>上传发票，核对原件后选择要带入的字段。保存云草稿后可跨端续填。</p>
          <label v-if="!saved && !dirty && drafts.length">填入
            <select id="scan-choose" :disabled="locked" @change="chooseDraft">
              <option value="">新建报账单</option>
              <option v-for="d in drafts" :key="d.id" :value="d.id">{{ d.title || '未命名报账' }} · V{{ d.version }} · {{ localTime(d.updatedAt) }}</option>
            </select>
          </label>
          <p v-else-if="draftError && !saved" class="error">草稿列表读取失败，请关闭后刷新重试。</p>
          <b v-else>{{ form.title || (saved ? '继续填写云草稿' : '新建报账单') }}</b>
        </div>
      </div>
      <div v-if="previous" class="prior">
        <strong>{{ previous.claimNo }} · 第 {{ previous.revision }} 版退回意见</strong>
        <p id="draft-reason">{{ reason || '请核对原单材料。' }}</p>
        <p v-if="previous.budget">原经费项目为 {{ previous.budget.year }} 年度 · {{ previous.budget.projectCode }}，已释放占用。{{ project ? '请核对本次选择。' : '补件时请重新选择项目。' }}</p>
      </div>
      <div v-if="repair" class="source">
        来源工单 {{ repair.no }} · 报价 V{{ repair.quoteVersion }} · 金额与类别随工单锁定
        <RepairFiles :files="repair.files" />
      </div>
      <fieldset :disabled="locked">
        <div v-show="!invoiceScan">
        <SentenceFill :key="saved?.id || 0" mode="claim" :disabled="locked || checking" :repair-locked="!!(repair || form.repairId)"
          :current="{ title: form.title, category: form.category, description: form.description, amount }" @apply="applyFields" />
        <div class="form-grid">
          <label class="wide">报账标题
            <input id="draft-title" v-model="form.title" placeholder="简述此次经费用途" maxlength="100" />
          </label>
          <label>报账类型
            <select id="draft-category" v-model="form.category" :disabled="!!repair">
              <option v-for="(name, key) in categories" :key="key" :value="key">{{ name }}</option>
            </select>
          </label>
          <label>金额（元）
            <input id="draft-amount" v-model="amount" inputmode="decimal" :disabled="!!repair" placeholder="0.00" />
          </label>
          <label class="wide">报账事由
            <textarea id="draft-description" v-model="form.description" rows="3" maxlength="1000" placeholder="填写具体用途、时间及相关说明"></textarea>
          </label>
          <label v-if="previous" class="wide">补正说明{{ result?.formal ? '（重提必填）' : '' }}
            <textarea id="draft-resubmission-note" v-model="form.resubmissionNote" rows="2" maxlength="1000" placeholder="请逐项回应退回意见，说明补充了哪些材料、哪些内容有改动。"></textarea>
          </label>
        </div>
        <BudgetTrial ref="budget" v-model="project" editing :amount="cents" :disabled="locked" />
        <p v-if="changedBudget" class="hint warn">
          经费计划已更新。原项目 {{ form.projectCode }} · {{ form.budgetYear }} 年度，请重新选择或确认本次经费。
          <button v-if="currentProject" id="draft-project-confirm" class="text-link" @click="confirmProject">
            确认使用 {{ currentProject.budgetYear }} 年度 {{ currentProject.projectCode }}</button>
        </p>
        </div>
        <section class="materials" :class="{ scanning: invoiceScan }">
          <div class="bar">
            <h3>{{ invoiceScan ? '扫描发票' : '报账材料' }} · {{ form.attachments.length }} / 8</h3>
            <button id="draft-precheck" class="text-link" :disabled="checking || !cents" @click="check">
              <RefreshCw :size="14" :class="{ spin: checking }" />{{ checking ? '预检中' : '材料预检' }}</button>
          </div>
          <div v-if="!invoiceScan && result" class="rule">
            <strong>当前规则 V{{ result.ruleVersion }} · {{ result.policyName }}</strong>
            <div v-for="r in result.requirements" :key="r.code" class="line">
              <span>{{ r.label }} · {{ quantityText(r) }}</span>
              <span :class="{ warn: form.attachments.filter(f => f.code === r.code).length < r.min }">
                已选 {{ form.attachments.filter(f => f.code === r.code).length }} 份</span>
            </div>
            <p v-for="notice in result.notices" :key="notice" class="hint">{{ notice }}</p>
            <p v-if="form.attachments.some(f => requiresReclassification(f.code))" class="warn">
              有材料类型与当前清单不符。请按上方清单重选类型，改类后将重新预审。
            </p>
            <p v-if="unconfirmed" class="warn">本金额档尚未确认，可先保存云草稿。</p>
          </div>
          <p v-else-if="checkFailure" class="hint error">{{ checkFailure }}</p>
          <p v-else-if="!invoiceScan" class="hint">可先上传发票或合同扫描填单。确定金额后按「材料预检」清单核对材料类型。</p>
          <div v-for="(file,i) in form.attachments" :key="file.id" class="file">
            <RepairFiles v-if="/\.(jpe?g|png)$/i.test(file.name)" :files="[file]" photo-title="报账材料" />
            <button v-else class="document" :title="'下载 ' + file.name" @click="download(file)">
              <Download :size="16" /><span>{{ file.name }}</span><small>{{ Math.ceil(file.size / 1024) }} KB</small>
            </button>
            <select :data-draft-code="file.id" v-model="file.code" :aria-label="'材料类型 ' + file.name">
              <option value="">待分类</option>
              <option v-if="requiresReclassification(file.code)" disabled :value="file.code">
                {{ scanTypes.find(r => r.code === file.code)?.label || file.code }}{{ result ? '（请重选）' : '' }}</option>
              <option v-for="r in materialTypes" :key="r.code" :value="r.code">{{ r.label }}</option>
            </select>
            <label class="pick" :class="{ disabled: locked }">替换
              <input type="file" :data-draft-replace="file.id" accept=".pdf,.png,.jpg,.jpeg" @change="upload($event, i)" />
            </label>
            <button class="icon-link" :aria-label="'移除' + file.name" title="移除材料" :data-draft-remove="file.id" @click="form.attachments.splice(i,1)">
              <X :size="16" /></button>
          </div>
          <label v-if="form.attachments.length < 8" class="pick add" :class="{ disabled: locked }">
            <Upload :size="18" />{{ invoiceScan ? '选择发票并识别' : '上传材料 · 自动扫描填单' }} <span>JPG、PNG、PDF · 单份 ≤ 5 MB</span>
            <input type="file" id="draft-file" multiple accept=".pdf,.png,.jpg,.jpeg" @change="upload($event)" />
          </label>
          <p class="hint"><Paperclip :size="13" /> 保存云草稿后，其他设备才能看到本次修改。移除材料不改变历史原件。</p>
        </section>
        <div v-if="previous" class="rule">
          <strong>与第 {{ previous.revision }} 版对照</strong>
          <p v-for="(row, index) in draftChanges" :key="index" class="multiline">{{ row }}</p>
          <p v-if="!draftChanges.length">标题、类别、金额、事由和材料均与上一版相同。</p>
        </div>
        <MaterialPreviews v-if="form.attachments.length && !retrying && busy !== '正在提交' && open" ref="previews" :key="saved?.version"
          :files="form.attachments" :amount="cents" :locked="locked || checking"
          :scan-form="{ title: form.title, description: form.description, amount, repairId: form.repairId }" @apply="applyFields"
          :accepts-contracts="!!result?.requirements.some(r => r.code === 'contract')" />
      </fieldset>
    </div>
    <p v-else-if="busy">{{ busy }}…</p>
    <template #footer>
      <p v-if="failure" class="issue error" role="alert">{{ failure }}</p>
      <div class="controls">
        <span v-if="busy" role="status">{{ busy }}…</span>
        <ElButton v-if="!form || conflict" id="draft-refresh-conflict" :disabled="locked" @click="load">重新载入云草稿</ElButton>
        <template v-if="form">
          <ElButton v-if="!invoiceScan || form.attachments.length" id="draft-save" :disabled="locked || checking" @click="save()"><Cloud :size="16" />保存云草稿</ElButton>
          <ElButton v-if="invoiceScan" id="scan-manual" type="primary" :disabled="locked" @click="continueForm">继续填写报账单</ElButton>
          <ElButton v-else id="draft-submit" type="primary" :disabled="!!busy || checking || budget?.busy || unconfirmed" @click="save(true)">
            {{ retrying ? '重试本次提交' : previous ? '补件并重新提交' : '提交报账' }}</ElButton>
        </template>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped>
.draft-editor { color:#203e42; }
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
@media(max-width:600px){
  .file { grid-template-columns:minmax(0,1fr) auto auto; gap:6px; }
  .file > :first-child { grid-column:1/-1; }
  .controls .el-button { padding-inline:10px; }
  .form-grid { gap:12px; }
}
</style>

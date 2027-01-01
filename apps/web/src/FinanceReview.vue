<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ElButton, ElMessage } from 'element-plus'
import { Download, FileSpreadsheet, ScanText } from '@lucide/vue'
import { useFinanceReview, type Result } from './finance-review'
import AiAdvice from './AiAdvice.vue'
import { localTime, type Attachment, type Claim } from './office'
import VoucherDocument from './VoucherDocument.vue'
import PreviewSnapshots from './PreviewSnapshots.vue'
import { downloadReview, errorText } from './api'
import { fields, formatValue, priceLocation, type Field } from './voucher'
import { basisLabel, formatAmount } from './reimbursement'

const props = defineProps<{ claim: Claim; downloading: number; contractDownload?: boolean; assigned: boolean; saving: boolean }>()
const emit = defineEmits<{ download: [file: Attachment]; changed: [] }>()
const { result, failure, busy, running, load } = useFinanceReview(props.claim)
watch(result, (next, previous) => {
  if (next && previous && (next.editVersion !== previous.editVersion || next.sourceToken !== previous.sourceToken)) emit('changed')
})
const kinds = { invoice: '发票', receipt: '签收单', unknown: '类型待核对' }
const states = { not_run: '尚未识别', running: '识别中', failed: '识别失败，请人工复核', skipped: '未识别，请核对原件', ready: '已识别' }
const files = new Map(props.claim.attachments.map(file => [file.id, file]))
const documents = computed(() => result.value?.documents.map(doc => ({ doc, file: files.get(doc.id)! })) ?? [])
const issues = computed(() => [...(result.value?.issues ?? [])].sort((a, b) =>
  Number(b.level === 'warning') - Number(a.level === 'warning'))
  .map(issue => ({ ...issue, location: priceLocation(issue, result.value!) })))
const warnings = computed(() => issues.value.filter(item => item.level === 'warning').length)
const complete = computed(() => !running.value && (result.value?.status === 'warning' || result.value?.status === 'manual_review'))
const action = computed(() => {
  if (failure.value) return '重新读取'
  if (running.value) return '复核中'
  if (busy.value) return '读取中'
  if (result.value?.status === 'not_run') return '开始复核'
  return documents.value.some(({ doc }) => doc.state === 'failed') ? '重试识别' : '重新复核'
})
const amount = (value: number | null) => value === null ? '待核对' : formatAmount(value)
const selected = ref(0)
const details = ref<HTMLDetailsElement>()
const panels = new Map<number, InstanceType<typeof VoucherDocument>>()
const editing = ref(false)
const submitting = ref(false)
const exporting = ref(false)
const current = () => panels.get(selected.value)
watch(documents, entries => {
  if (!entries.some(item => item.doc.id === selected.value)) {
    selected.value = (entries.find(item => item.doc.state === 'ready') ?? entries[0])?.doc.id ?? 0
  }
})
function register(id: number, panel: unknown) {
  if (!panel) panels.delete(id)
  else panels.set(id, panel as InstanceType<typeof VoucherDocument>)
}
async function canLeave(deciding = false) {
  return !submitting.value && (await current()?.canLeave(deciding) ?? true)
}
function saved(next: Result) {
  result.value = next
}
async function select(id: number) {
  if (selected.value === id || !await canLeave()) return
  editing.value = false
  selected.value = id
}
async function run() {
  if (!await canLeave()) return
  editing.value = false
  await load(!failure.value)
}
async function locate({ id, key }: { id: number; key: string }) {
  await select(id)
  if (selected.value !== id || !details.value) return
  details.value.open = true
  await nextTick()
  current()?.locateLine(key)
}
async function report() {
  if (exporting.value || busy.value || submitting.value || editing.value) return
  exporting.value = true
  try { await downloadReview(props.claim.id, props.claim.claimNo, props.claim.revision) }
  catch (err) { ElMessage.error(errorText(err)) }
  finally { exporting.value = false }
}
function original() {
  if (!details.value || !selected.value) return false
  details.value.open=true
  const doc=details.value.querySelector('[data-attachment-id="'+selected.value+'"]')
  const target=doc?.querySelector('.review-pair') ?? doc
  target?.scrollIntoView({block:'start'})
  return !!target
}
defineExpose({ submitting, editing, canLeave, result, original })
onMounted(() => void load())
</script>

<template>
  <section id="finance-review" :data-status="failure ? 'error' : running ? 'running' : result?.status ?? 'loading'"
    aria-labelledby="review-heading">
    <div class="review-bar">
      <h3 id="review-heading"><ScanText :size="19" />智能财务复核</h3>
      <div class="review-bar controls">
        <ElButton v-if="complete" id="review-export" type="primary" plain :loading="exporting"
          :disabled="busy || editing || saving || submitting" @click="report">
          <FileSpreadsheet v-if="!exporting" :size="16" />导出审核报告
        </ElButton>
        <ElButton id="review-run" type="primary" plain :loading="busy"
          :disabled="busy || submitting || saving || exporting" @click="run">{{ action }}</ElButton>
      </div>
    </div>
    <PreviewSnapshots v-if="result && !failure" :claim="claim" />
    <p v-if="failure" role="alert" class="error">{{ failure }} 未能获取复核结果，请人工核对原件。</p>
    <p v-else-if="running" role="status">正在识别凭证并比对金额，完成后会自动更新。您可以继续查阅单据。</p>
    <p v-else-if="!result" role="status">正在读取复核记录…</p>
    <p v-else-if="result.status === 'not_run'" role="status">本版尚未复核。可识别发票和签收单，核对单价、金额及疑似重复报账。</p>
    <template v-else>
      <div class="review-bar" role="status">
        <span><b class="tag" :class="warnings ? 'rejected' : 'neutral'">高风险 {{ warnings }} 项</b>
          <b class="tag amber">待复核 {{ issues.length - warnings }} 项</b></span>
        <time v-if="result.updatedAt" :datetime="result.updatedAt">{{ localTime(result.updatedAt) }} 更新</time>
      </div>
      <dl class="totals">
        <div><dt>报账金额</dt><dd>¥ {{ amount(result.claimAmountCents) }}</dd></div>
        <div v-for="[label, cents] in [['发票合计', result.invoiceTotalCents], ['签收单合计', result.receiptTotalCents]] as const"
          :key="label">
          <dt>{{ label }}</dt>
          <dd :class="{ error: cents !== null && cents !== result.claimAmountCents }">{{ cents === null ? '待核对' : '¥ ' + amount(cents) }}</dd>
        </div>
      </dl>
      <p>发票和签收单分别与报账金额核对。{{ basisLabel(result.thresholdBasis) }}达到 <span class="limit">¥ {{ amount(result.thresholdCents) }}</span> 即预警。</p>
      <AiAdvice v-if="complete && !editing && !submitting && !saving && !busy"
        :input="{ scene: 'voucher', claimId: claim.id, revision: claim.revision }"
        :stamp="result.editVersion + '/' + result.sourceToken" />
    </template>
    <ul v-if="issues.length" class="review-issues" :class="{ long: issues.length > 8 }" aria-label="风险及待复核项">
      <li v-for="(issue, index) in issues" :key="index" class="review-issue" :class="issue.level" :data-code="issue.code">
        <strong>{{ issue.level === 'warning' ? '高风险' : '待复核' }}</strong> {{ issue.message }}
        <small v-if="issue.attachmentId">{{ files.get(issue.attachmentId)?.name }}<template v-if="issue.page"> · 第 {{ issue.page }} 页</template></small>
        <button v-if="complete && issue.location" class="action-link review-locate" :disabled="submitting || saving"
          @click="locate(issue.location)">定位明细原文</button>
      </li>
    </ul>
    <template v-if="complete && result">
      <details v-if="result.history?.length" id="review-history">
        <summary>修正记录（{{ result.history.length }}）</summary>
        <div class="changes">
          <section v-for="edit in result.history" :key="edit.version">
            <b>修正 {{ edit.version }} · {{ files.get(edit.attachmentId)?.name }} · {{ edit.actor }}</b>
            <small>　{{ localTime(edit.createdAt) }}</small>
            <p class="multiline">{{ edit.reason }}</p>
            <p v-for="(delta,i) in edit.changes" :key="i">
              <template v-if="delta.lineIndex !== null">第 {{ delta.lineIndex + 1 }} 项 · </template>
              {{ fields[delta.field as Field] }}　{{ formatValue(delta.field, delta.before) }} → <b>{{ formatValue(delta.field, delta.after) }}</b>
            </p>
          </section>
        </div>
      </details>
      <p v-if="!documents.length" class="warn">暂无可展示的凭证识别结果，请人工复核原件。</p>
      <details v-else ref="details" open class="review-documents">
        <summary>凭证明细与原文（{{ documents.length }}）</summary>
        <div v-if="documents.length > 1" class="voucher-tabs" aria-label="选择凭证">
          <button v-for="({doc,file}, i) in documents" :key="doc.id" class="voucher-tab" :data-id="doc.id"
            :aria-pressed="doc.id === selected" :disabled="submitting || saving" @click="select(doc.id)">
            {{ i + 1 }} · {{ doc.state === 'ready' ? kinds[doc.kind] : file.label }}
            <small v-if="doc.state === 'failed'" class="error">识别失败</small>
          </button>
        </div>
        <article v-for="{ doc, file } in documents" v-show="selected === doc.id" :key="doc.id" :data-attachment-id="doc.id" class="review-document">
          <div class="review-bar">
            <strong>{{ file.label }} · {{ file.name }}</strong>
            <button v-if="file.code !== 'contract' || contractDownload"
              class="action-link review-original" :disabled="!!downloading" :aria-label="'下载原件 ' + file.name"
              @click="emit('download', file)"><Download :size="14" />{{ downloading === doc.id ? '下载中' : '下载原件' }}</button>
          </div>
          <p v-if="file.code === 'contract'">请在「合同风险复核」核对该合同。</p>
          <p v-else-if="doc.state !== 'ready'" class="warn">{{ states[doc.state] }}</p>
          <template v-else>
            <p>{{ kinds[doc.kind] }} · {{ doc.pages }} 页<span v-if="doc.engine"> · {{ doc.engine }}</span>
              <span class="tag neutral">{{ doc.cached ? '复用缓存' : '本次识别' }}</span>
            </p>
            <VoucherDocument :ref="el => register(doc.id, el)" :doc="doc" :result="result" :claim="claim"
              :active="selected === doc.id" :assigned="assigned" :saving="saving || exporting"
              @state="(changing, pending) => { if (selected === doc.id) { editing = changing; submitting = pending } }"
              @saved="saved" @reload="load()" />
          </template>
        </article>
      </details>
      <p>置信度仅反映文字提取情况，票据真伪仍需人工核验。</p>
    </template>
    <p class="review-note">复核提示仅供参考，审批由您人工确认。</p>
  </section>
</template>

<style scoped>
#finance-review {
  margin-top: 18px; padding: 15px 16px; border: 1px solid #bddcd7; border-radius: 10px;
  background: linear-gradient(#f4fbfa, #fff 105px); font-size: 13px; color: #294b56;
}
#finance-review p { font-size: 13px; }
.review-bar, #review-heading, .review-original { display: flex; align-items: center; gap: 7px; }
#review-heading { margin: 0; color: #0c615f; }
.review-bar { justify-content: space-between; flex-wrap: wrap; margin-bottom: 8px; }
.review-bar .tag + .tag, p .tag { margin-left: 6px; }
.limit { white-space: nowrap; }
time, small { font-size: 12px; color: var(--muted); }
.totals { display: flex; flex-wrap: wrap; gap: 9px; margin: 12px 0 6px; }
.totals div { flex: 1 1 auto; }
dt { font-size: 12px; color: #536d79; }
dd { margin: 4px 0; font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
.review-issues { list-style: none; padding: 0; margin: 12px 0; }
.review-issues.long { max-height: 360px; overflow: auto; }
.review-issue { padding: 8px 10px; border-left: 3px solid #eeb459; background: #fff8eb; color: #754808; }
.review-issue + .review-issue { margin-top: 4px; }
.review-issue.warning { border-color: #cc5946; background: #fff1ed; color: #a7392d; }
.review-issue small { display: block; color: inherit; }
.review-documents > summary { font-weight: 600; font-size: 13px; }
.review-document { border-top: 1px solid var(--line); padding-top: 6px; margin-bottom: 8px; }
.review-document .review-bar { margin-bottom: 0; flex-wrap: nowrap; }
.review-original { flex-shrink: 0; }
.review-bar.controls { margin-bottom: 0; gap: 4px; }
.controls .el-button { margin-left: 0; }
.voucher-tabs { display: flex; flex-wrap: wrap; gap: 7px; }
.voucher-tab { padding: 8px; border-bottom: 2px solid transparent; }
.voucher-tab[aria-pressed=true] { color: var(--teal); font-weight: 600; border-color: currentColor; }
.changes { max-height: 315px; overflow: auto; }
.changes section { padding: 9px 12px; border-left: 2px solid var(--teal); background: #f6f9fa; margin-bottom: 6px; }
.changes p { margin: 3px 0; }
summary { color: #09736d; cursor: pointer; padding: 7px 0; font-size: 12px; }
summary:hover { text-decoration: underline; }
.review-note { color: #3d5e68; margin-top: 4px; }
@media (max-width: 550px) {
  #finance-review { padding: 12px; }
  #review-run { padding: 0 9px; font-size: 13px; }
}
</style>

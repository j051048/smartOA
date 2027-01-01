<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { ElButton, ElMessageBox } from 'element-plus'
import { Download, FileSearch, ScanLine } from '@lucide/vue'
import { canConfirmLowRisk } from '../../shared/approval-brief'
import ContractPage from './ContractPage.vue'
import AiAdvice from './AiAdvice.vue'
import { decisions, levels, newDraft, reviewBody, useContractReview, type ReviewDraft } from './contract-review'
import { localTime, type Attachment, type Claim } from './office'
import { formatAmount } from './reimbursement'

const props = defineProps<{ claim: Claim; own: boolean; finance: boolean; assigned: boolean; downloading: number; saving: boolean }>()
const emit = defineEmits<{ download: [file: Attachment]; changed: [] }>()
const { report, failure, operation, editable, canRun, load } = useContractReview(props.claim, props.finance, props.assigned)
watch(report, (next, previous) => {
  if (next && previous && next.documents.some((d, i) => {
    const old = previous.documents[i]
    return old?.state !== d.state || old.attempt !== d.attempt || !!old.review !== !!d.review
  })) emit('changed')
})
const files = new Map(props.claim.attachments.filter(f => f.code === 'contract').map(f => [f.id, f]))
const states = { not_run: '尚未识别', running: '识别中', ready: '已识别', failed: '识别失败' }
const activeId = ref<number>()
const activeMark = ref('')
const doc = computed(() => report.value?.documents.find(d => d.id === activeId.value) ?? report.value?.documents[0])
const file = computed(() => doc.value && files.get(doc.value.id))
const task = computed(() => doc.value && [doc.value.id, doc.value.taskId, doc.value.attempt].join('/'))
const analysis = computed(() => doc.value?.analysis)
const review = computed(() => doc.value?.review)
// Preview and summary responses omit individual reviews but still report overall completion.
const reviewed = computed(() => !!review.value || !!report.value?.complete)
const screeningLevels = computed(() => reviewed.value ? { ...levels, manual: '未判定' } : levels)
const summaryOnly = computed(() => report.value?.scope === 'summary')
const canOpen = computed(() => !!report.value && !summaryOnly.value)
const completed = computed(() => report.value?.scope === 'full' && report.value.complete)
const editing = computed(() => editable.value && !review.value && doc.value?.state !== 'not_run')
const submitting = computed(() => operation.value === 'submit')
const drafts = reactive(new Map<string, ReviewDraft>())
const draft = ref(newDraft())
const untouched = computed(() => draft.value.decisions.filter(entry => {
  const risk = analysis.value?.findings.find(f => f.code === entry.code)
  return risk && canConfirmLowRisk(risk,entry)
}))
function confirmLow() {
  if (!editing.value || props.saving || operation.value || doc.value?.state !== 'ready') return
  for (const row of untouched.value) row.decision = 'confirmed'
}
const valid = computed(() => doc.value && editing.value && !!reviewBody(doc.value, draft.value))
const viewer = ref<InstanceType<typeof ContractPage>>()
const heading = ref<HTMLElement>()
const risks = ref<HTMLElement>()
const counts = computed(() => Object.entries(screeningLevels.value).map(([level, label]) =>
  ({ level, label, count: analysis.value?.findings.filter(f => f.level === level).length ?? 0 })))

watch(task, key => {
  activeMark.value = ''
  if (!key) return
  if (!drafts.has(key)) drafts.set(key, reactive(newDraft()))
  draft.value = drafts.get(key)!
  nextTick(() => { if (risks.value) risks.value.scrollTop = 0 })
})
watch(analysis, value => { if (value) draft.value.manual = false })

function select(key: string) {
  activeMark.value = key
  if (!key) return
  const item = risks.value?.querySelector<HTMLElement>('[data-mark="' + key + '"]')
  item?.focus({ preventScroll: true })
  item?.closest('.contract-risk')?.scrollIntoView({ block: 'nearest' })
}
function locate(key: string, page: number) {
  activeMark.value = key
  viewer.value?.locate(page)
}
async function complete() {
  if (props.saving || operation.value || !valid.value || !doc.value) return
  const target = doc.value
  const ok = await ElMessageBox.confirm(
    '《' + file.value!.name + '》的复核结论提交后无法修改。报账审批仍需单独办理。',
    '完成这份合同的复核？', { confirmButtonText: '确认完成', cancelButtonText: '继续核对', type: 'warning' },
  ).catch(() => false)
  if (!ok || props.saving || !valid.value || target.id !== doc.value?.id
    || target.taskId !== doc.value.taskId || target.attempt !== doc.value.attempt || target.state !== doc.value.state) return
  await load(false, { doc: doc.value, draft: draft.value })
  if (review.value || failure.value) heading.value?.scrollIntoView({ block: 'start' })
}

const dirty = computed(() => report.value?.documents.some(d=>{
  const entry=drafts.get([d.id,d.taskId,d.attempt].join('/'))
  return !d.review && entry && (entry.manual||entry.summary.trim()||entry.decisions.some(x=>x.decision||x.note.trim()))
}))
defineExpose({ completed, canOpen, submitting, dirty, report, jump: () => heading.value?.scrollIntoView({ block: 'start' }) })
onMounted(() => void load())
</script>

<template>
  <section id="contract-review" ref="heading" :data-status="failure ? 'error' : report?.status ?? 'loading'"
    :data-scope="report?.scope" :data-complete="report?.complete" aria-labelledby="contract-heading">
    <div class="bar">
      <h3 id="contract-heading"><FileSearch :size="19" />合同风险复核
        <span class="tag" v-if="report?.complete">全部已复核</span>
        <span class="tag neutral" v-else>{{ files.size }} 份</span>
      </h3>
      <ElButton v-if="failure || canRun || operation === 'run'" id="contract-run" type="primary" plain
        :disabled="!!operation || saving" :loading="operation === 'run'" @click="load(!failure)">
        {{ failure ? '重新读取' : report?.status === 'not_run' ? '开始识别' : '重试识别' }}
      </ElButton>
    </div>
    <p v-if="failure" class="error" role="alert">{{ failure }}</p>
    <p v-else-if="!report" role="status">正在读取合同复核记录…</p>
    <template v-else-if="doc && file">
      <div v-if="files.size > 1" class="tabs" aria-label="选择合同">
        <button v-for="(entry, i) in report.documents" :key="entry.id" class="contract-select"
          :aria-pressed="entry.id === doc.id" :data-attachment-id="entry.id" :disabled="submitting" @click="activeId = entry.id">
          合同 {{ i + 1 }} · {{ entry.review || report.complete ? '已复核' : states[entry.state] }}
        </button>
      </div>
      <article class="contract-doc" :key="task" :data-attachment-id="doc.id" :data-state="doc.state">
        <div class="bar">
          <strong>{{ file.name }}</strong>
          <button v-if="canOpen" class="action-link" :disabled="!!downloading" @click="emit('download', file)">
            <Download :size="14" />{{ downloading === doc.id ? '下载中' : '下载合同原件' }}
          </button>
        </div>
        <p v-if="summaryOnly">仅展示风险结论。{{ report.complete ? '财务已完成复核。' : '财务尚未完成复核。' }}</p>
        <p v-if="doc.state === 'running'" role="status">合同识别中，每 3 秒自动更新。请核对原件。</p>
        <p v-else-if="doc.state === 'failed'" class="warn">{{ review?.manual || report.complete ? '未生成自动识别报告，财务已按原件复核。' : '识别失败，须人工核对。' }}{{ canOpen && !review?.manual && !report.complete ? doc.error : '' }}</p>
        <p v-else-if="doc.state === 'not_run'" class="warn">尚未识别，请由财务人员启动识别。</p>
        <div v-if="review" class="record" role="status">
          <strong>{{ review.manual ? '已按原件人工复核' : '已逐项复核' }}</strong>　{{ review.reviewer }} · {{ localTime(review.reviewedAt) }}
          <p class="multiline">{{ review.summary }}</p>
          <p v-if="review.manual && analysis" class="warn">下方识别结果在人工复核后生成，未纳入当时的逐项核对。</p>
        </div>
        <h4 v-if="analysis">系统初筛结果</h4>
        <template v-if="analysis && !summaryOnly">
          <dl>
            <div><dt>甲方{{ analysis.schoolRole === 'A' ? '（校方）' : '' }}</dt><dd>{{ analysis.partyA || '未识别' }}</dd></div>
            <div><dt>乙方{{ analysis.schoolRole === 'B' ? '（校方）' : '' }}</dt><dd>{{ analysis.partyB || '未识别' }}</dd></div>
            <div><dt>合同金额</dt><dd :class="{ error: analysis.amountCents !== claim.amountCents }">
              {{ analysis.amountCents === null ? '未识别' : '¥ ' + formatAmount(analysis.amountCents) }}
            </dd></div>
            <div><dt>本次报账</dt><dd>¥ {{ formatAmount(claim.amountCents) }}</dd></div>
          </dl>
          <p v-if="analysis.schoolRole === 'unknown' && !analysis.notices.some(n => n.includes('校方角色'))"
            class="warn">校方是甲方还是乙方尚不明确，请先核对签约主体。</p>
          <p v-for="(notice, i) in analysis.notices" :key="i" class="warn">{{ notice }}</p>
          <p v-if="!doc.pages" class="warn">没有可预览的页面，请下载原件核对。</p>
          <AiAdvice v-if="report.scope === 'full' && !own && doc.state === 'ready' && !submitting && !saving"
            :input="{ scene: 'contract', claimId: claim.id, revision: claim.revision, attachmentId: doc.id }"
            :pages="doc.pages" :stamp="task" @page="locate('', $event)" />
        </template>
        <template v-if="analysis">
          <div class="bar">
            <div class="totals">
              <span v-for="stat in counts" :key="stat.level" :class="['level', stat.level]">{{ stat.label }} {{ stat.count }}</span>
            </div>
            <button v-if="editing && untouched.length" id="confirm-low" class="action-link"
              :disabled="!!operation || saving" @click="confirmLow">已核对，确认其余 {{ untouched.length }} 项低风险</button>
            <small v-if="!summaryOnly">{{ doc.engine }}{{ doc.cached ? ' · 复用缓存' : '' }} · 第 {{ doc.attempt }} 次识别</small>
          </div>
          <div class="split" :class="{ paired: !summaryOnly && doc.pages > 0 }">
            <div ref="risks" class="risks" aria-label="六类合同风险">
              <section v-for="(risk, i) in analysis.findings" :key="risk.code" class="contract-risk"
                :data-code="risk.code" :class="[risk.level, { current: activeMark.startsWith(risk.code + '-') }]">
                <div class="bar">
                  <strong>{{ i + 1 }}. {{ risk.title }}</strong><span class="level" :class="risk.level">{{ screeningLevels[risk.level] }}</span>
                </div>
                <p>{{ risk.reason }}</p>
                <template v-if="!summaryOnly">
                  <p class="suggestion"><b>建议</b>　{{ risk.suggestion }}</p>
                  <p v-if="!risk.evidence.length" class="warn">无可靠定位，请人工查阅原件。</p>
                  <button v-for="(e, j) in risk.evidence" :key="j" class="contract-evidence"
                    :data-mark="risk.code + '-' + j" :aria-pressed="activeMark === risk.code + '-' + j"
                    @click="locate(risk.code + '-' + j, e.page)">
                    <span><ScanLine :size="14" />第 {{ e.page }} 页 · 第 {{ e.line }} 行 · 置信度 {{ (100 * e.confidence).toFixed(1) }}%</span>
                    {{ e.text }}
                  </button>
                  <fieldset v-if="editing" :disabled="submitting || saving">
                    <legend>{{ risk.title }}复核意见</legend>
                    <select class="contract-choice" v-model="draft.decisions[i].decision" :aria-label="risk.title + '处置'">
                      <option value="" disabled>选择处置</option>
                      <option v-for="(label, key) in decisions" :key="key" :value="key">{{ label }}</option>
                    </select>
                    <textarea class="contract-note" v-model="draft.decisions[i].note" rows="2" maxlength="300"
                      :aria-label="risk.title + '说明'" placeholder="处置说明，纠正或排除必填"></textarea>
                  </fieldset>
                  <p v-for="entry in review?.decisions.filter(d => d.code === risk.code && d.decision)" :key="entry.code"
                    class="record multiline"><b>财务{{ entry.decision && decisions[entry.decision] }}</b>　{{ entry.note }}</p>
                </template>
              </section>
            </div>
            <ContractPage v-if="!summaryOnly && doc.pages" ref="viewer" :claim-id="claim.id" :doc="doc" :reviewed="reviewed" :active="activeMark" @select="select" />
          </div>
        </template>
        <div v-if="editing" class="finish">
          <label v-if="!analysis" class="manual-check"><input id="contract-manual" type="checkbox" v-model="draft.manual"
            :disabled="submitting || saving" />我已核对原件，按原件人工复核</label>
          <label for="contract-summary"><b>复核结论</b>（必填）
            <span v-if="analysis">已选择 {{ draft.decisions.filter(d => d.decision).length }} / 6 项</span>
          </label>
          <textarea id="contract-summary" rows="2" v-model="draft.summary" maxlength="500" :disabled="submitting || saving"
            placeholder="请说明风险处置和核对结果，最多 500 字"></textarea>
          <div class="bar">
            <p>提交后不可修改。完成复核后仍需单独审批。</p>
            <ElButton id="contract-complete" type="primary" :loading="submitting"
              :disabled="!valid || !!operation || saving" @click="complete">完成合同复核</ElButton>
          </div>
        </div>
      </article>
    </template>
  </section>
</template>

<style scoped>
#contract-review {
  margin-top: 18px; padding: 15px 16px; border: 1px solid #bddcd7; border-radius: 10px;
  background: linear-gradient(#f4fbfa, #fff 105px); font-size: 13px; color: #294b56;
}
#contract-review p { font-size: 13px; }
#contract-heading, .bar, .totals, .tabs, .action-link, .contract-evidence span, .manual-check {
  display: flex; gap: 7px; align-items: center;
}
#contract-heading { margin: 0; color: #0c615f; }
h4 { margin: 14px 0 6px; font-size: 14px; }
.bar { justify-content: space-between; margin-block: 8px; flex-wrap: wrap; }
#contract-review > .bar { margin-top: 0; }
.tabs, .totals { flex-wrap: wrap; }
.tabs { border-bottom: 1px solid var(--line); }
.contract-select { padding: 9px 8px; border-bottom: 2px solid transparent; }
.contract-select[aria-pressed=true] { border-color: var(--teal); color: var(--teal); font-weight: bold; }
dl { display: grid; grid-template-columns: 1fr 1fr auto auto; gap: 10px 20px; margin: 8px 0; }
dt, small { color: var(--muted); font-size: 12px; }
dd { margin: 4px 0; font-weight: 600; font-size: 14px; font-variant-numeric: tabular-nums; }
.record { margin-top: 8px; background: #ecf8f5; padding: 10px; border-left: 3px solid var(--teal); }
#contract-review :deep(.high) { --ink: #bf3832; }
#contract-review :deep(.medium) { --ink: #af6803; }
#contract-review :deep(.low) { --ink: #2366a3; }
#contract-review :deep(.manual) { --ink: #566577; }
.level { color: var(--ink); background: color-mix(in srgb, var(--ink) 8%, white); padding: 4px 7px; border-radius: 5px; font-size: 12px; font-weight: 600; }
.split.paired { display: grid; grid-template-columns: minmax(0, 9fr) minmax(0, 11fr); gap: 14px; }
.paired .risks { max-height: min(calc(68dvh + 88px), 908px); overflow: auto; padding-right: 6px; }
.contract-risk { padding: 8px 11px; border-left: 3px solid var(--ink); background: #f6f9fa; }
.contract-risk + .contract-risk { margin-top: 8px; }
.contract-risk.current { background: #eef7f6; }
.contract-risk .bar { margin-block: 0 4px; }
.contract-risk p:not(.warn) { color: #415761; }
.suggestion b { color: #0b6964; }
.contract-evidence {
  width: 100%; padding: 8px 10px; text-align: left; line-height: 1.6; background: white;
  border: 1px solid var(--line); border-radius: 6px; margin-top: 6px;
}
.contract-evidence span { color: var(--teal); font-size: 12px; }
.contract-evidence:is([aria-pressed=true], :hover) { border-color: var(--teal); }
fieldset { display: flex; align-items: start; gap: 6px; margin-top: 8px; }
legend { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
textarea, select { border: 1px solid #cadade; border-radius: 6px; padding: 7px; background: white; min-width: 0; }
textarea { resize: vertical; width: 100%; line-height: 1.5; }
select { flex: none; height: 36px; }
.finish { border-top: 1px solid var(--line); margin-top: 14px; padding-top: 12px; }
.manual-check { margin-bottom: 10px; color: var(--teal); cursor: pointer; }
.manual-check input { accent-color: var(--teal); }
.finish label span { color: var(--teal); margin-left: 12px; }
#contract-summary { display: block; margin-block: 7px; }
@media (max-width: 840px) {
  #contract-review { padding: 11px; }
  dl { grid-template-columns: 1fr 1fr; }
  .split.paired { display: flex; flex-direction: column-reverse; }
  .paired .risks { max-height: none; padding: 0; }
  .paired :deep(.viewer) { width: 100%; }
  fieldset { flex-wrap: wrap; }
}
</style>

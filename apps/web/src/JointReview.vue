<script setup lang="ts">
import AiAdvice from './AiAdvice.vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { ChevronDown, ClipboardCheck, RefreshCw, ScanLine, X } from '@lucide/vue'
import AnnotatedPage from './AnnotatedPage.vue'
import { levels } from './contract-review'
import { localTime, type Claim } from './office'
import { formatAmount } from './reimbursement'
import { percent } from './risk-center'
import {
  countLabel, fields, groups, jointPendingMessage, marksFor, shortage, shown, useJointReview, type Field, type Group, type JointDoc,
} from './joint-review'

const props = defineProps<{ claim: Claim; assigned: boolean; saving: boolean; editing: boolean }>()
const { result, failure, error, operation, submitting, draft, note, stale, body, load } = useJointReview(props.claim)
const expanded = ref(false)
const group = ref<Group | ''>('')
const viewer = ref<InstanceType<typeof AnnotatedPage>>()
const sources = ref<HTMLElement>()
const docId = ref<number>()
const key = ref('')
const files = new Map(props.claim.attachments.map(f => [f.id, f]))
const documents = computed(() => result.value?.documents ?? [])
const ready = computed(() => result.value?.status === 'ready')
const risks = computed(() => result.value?.findings ?? [])
const counts = computed(() => (Object.keys(groups) as Group[]).map(id => ({
  id, name: groups[id], count: risks.value.filter(f => f.group === id).length,
})))
const problems = computed(() => risks.value.filter(f => !group.value || f.group === group.value))
const warnings = computed(() => risks.value.filter(f => f.level === 'high').length)
const retry = computed(() => result.value?.status === 'not_run' || documents.value.some(d => d.state === 'failed' || d.state === 'not_run'))
const status = computed(() => {
  if (!result.value) return failure.value ? '读取失败' : '读取中'
  if (!ready.value) return result.value.status === 'running' ? '核验中'
    : result.value.differentEngineCount ? '识别引擎版本已变化'
    : props.claim.archiveNo ? '当前版本暂无核验结果' : '尚未核验'
  if (result.value.confirmed) return '已记录意见'
  if (result.value.history.length) return '结果有更新'
  return result.value.canConfirm ? '待人工复核' : '只读'
})
const active = computed(() => documents.value.find(d => d.id === docId.value))
const marks = computed(() => active.value ? marksFor(active.value, risks.value) : [])
const selected = computed(() => marks.value.find(m => m.key === key.value))
const related = computed(() => risks.value.filter(f => f.attachments.includes(docId.value!)
  && (!selected.value || f.field === selected.value.e.field)))
const empty = computed(() => !documents.value.some(d => d.state === 'ready'))
const disabled = computed(() => !!operation.value || props.saving || props.editing)
const editable = computed(() => props.assigned && result.value?.canConfirm && ready.value)

function closePage() { docId.value = undefined; key.value = '' }
watch(() => result.value?.token, () => { closePage(); group.value = '' })
function select(value: string) {
  key.value = value
  if (value) sources.value?.querySelector<HTMLElement>('[data-joint-source="' + value + '"]')?.focus({ preventScroll: true })
}
async function locate(id: number, field: Field | null = null, mark?: string) {
  const doc = documents.value.find(d => d.id === id)
  if (!doc || doc.pages < 1 || doc.state !== 'ready') return
  docId.value = id
  key.value = mark ?? marks.value.find(m => m.e.field === field)?.key ?? ''
  await nextTick()
  viewer.value?.locate(selected.value?.e.page ?? 1)
}
function fieldRisk(doc: JointDoc, field: Field) {
  const level = risks.value.filter(f => f.field === field && f.attachments.includes(doc.id))
  return level.some(f => f.level === 'high') ? 'high' : level.length ? 'medium' : ''
}
function toggle() {
  expanded.value = !expanded.value
  if (!expanded.value) closePage()
}
async function run() {
  if (disabled.value || !retry.value) return
  if (!props.claim.archiveNo) return load('run')
  const token = result.value?.token
  const ok = await ElMessageBox.confirm('将用当前识别引擎核验材料，可能产生新的风险跟进事项。归档时的审核记录仍保留在电子档案中。',
    '对已归档材料重新核验？', { confirmButtonText: '重新核验', cancelButtonText: '取消', type: 'warning' }).catch(() => false)
  if (ok && !disabled.value && retry.value) await load('run', token)
}
async function canLeave(deciding = false) {
  if (submitting.value) return false
  if (!note.value.trim()) return true
  return !!await ElMessageBox.confirm(
    deciding ? '联合审核意见尚未保存，审批后无法再提交这段意见。' : '离开后将丢失尚未保存的联合审核意见。',
    '放弃联合审核草稿？', { confirmButtonText: '放弃草稿', cancelButtonText: '继续核对', type: 'warning' },
  ).catch(() => false)
}
async function confirm() {
  const target = body.value
  if (!target || !editable.value || disabled.value) return
  const ok = await ElMessageBox.confirm('将保留当前核验结果对应的财务意见。合同复核与审批仍须单独办理。',
    '保存本次联合审核意见？', { confirmButtonText: '确认保存', cancelButtonText: '继续核对' }).catch(() => false)
  if (ok && editable.value && !disabled.value && target === body.value && await load('confirm'))
    ElMessage.success('联合审核意见已保存。')
}
defineExpose({ expand: () => { expanded.value = true }, submitting, canLeave, reload: () => load() })
onMounted(() => void load())
</script>

<template>
  <section id="joint-review" :data-status="failure ? 'error' : result?.status ?? 'loading'"
    :data-confirmed="result?.confirmed" aria-labelledby="joint-heading">
    <div class="bar">
      <h3 id="joint-heading"><ClipboardCheck :size="19" />材料联合审核
        <span class="tag" :class="{ neutral: !result?.confirmed }">{{ status }}</span>
        <small v-if="ready && risks.length">{{ warnings }} 项高风险 · {{ risks.length - warnings }} 项其他提示</small>
        <small v-else-if="ready">暂无自动提示，仍需人工核对</small>
      </h3>
      <div class="buttons">
        <ElButton v-if="retry && result?.status !== 'running'" id="joint-run" type="primary" plain
          :loading="operation === 'run'" :disabled="disabled" @click="run">
          {{ claim.archiveNo || result?.differentEngineCount ? '重新核验' : result?.status === 'not_run' ? '开始核验' : '重试识别' }}
        </ElButton>
        <button v-if="result || failure" id="joint-refresh" class="action-link" :disabled="!!operation || saving" @click="load()">
          <RefreshCw :size="14" />{{ failure ? '重新读取' : '刷新' }}
        </button>
        <button v-if="result" id="joint-toggle" :aria-expanded="expanded" class="action-link" @click="toggle">
          {{ expanded ? '收起' : '展开核对' }}<ChevronDown :size="16" :class="{ up: expanded }" />
        </button>
      </div>
    </div>
    <p v-if="failure" class="error" role="alert">{{ failure }}</p>
    <p v-if="!expanded && note.trim()" class="warn">联合审核意见尚未保存。</p>
    <template v-if="expanded && result">
      <div class="bar context">
        <span>材料规则 V{{ result.ruleVersion }} · {{ result.policyName }} · 已提交 {{ documents.length }} 份</span>
        <b>报账金额　¥ {{ formatAmount(result.claimAmountCents) }}</b>
      </div>
      <div id="joint-requirements">
        <div v-for="r in result.requirements" :key="r.code" :data-code="r.code"
          :class="{ shortage: shortage(r, result) }">
          <b>{{ r.label }}</b><span>{{ countLabel(r, result) }}</span>
          <small>{{ r.min ? '应交 ' + r.min + (r.min === r.max ? '' : ' 至 ' + r.max) : '选交，最多 ' + r.max }} 份 · 已交 {{ r.submitted }} · 有效 {{ ready ? r.verified : '待核' }}</small>
        </div>
      </div>
      <p v-if="!ready" class="warn" role="status">
        {{ jointPendingMessage(result, !!claim.archiveNo) }}
      </p>
      <template v-else>
        <AiAdvice v-if="!saving && !editing && !operation && !stale"
          :input="{ scene: 'supplement', claimId: claim.id, revision: claim.revision }" :stamp="result.token" />
        <div class="groups" aria-label="按核验项筛选">
          <button class="joint-group" data-group="" :aria-pressed="!group" @click="group = ''">全部提示 {{ risks.length }}</button>
          <button v-for="item in counts" :key="item.id" class="joint-group" :data-group="item.id" :aria-pressed="group === item.id"
            @click="group = group === item.id ? '' : item.id">{{ item.name }} {{ item.count }}</button>
        </div>
        <ul v-if="problems.length" class="findings">
          <li v-for="(f, index) in problems" :key="index" class="joint-finding" :class="f.level" :data-code="f.code" :data-group="f.group">
            <strong>{{ levels[f.level] }} · {{ groups[f.group] }}</strong>　{{ f.message }}
            <div v-if="f.attachments.length" class="links">
              <button v-for="id in f.attachments" :key="id" class="action-link" :data-id="id"
                :disabled="!documents.some(d => d.id === id && d.state === 'ready' && d.pages)"
                @click="locate(id, f.field)"><ScanLine :size="14" />{{ files.get(id)?.name }}</button>
            </div>
          </li>
        </ul>
        <p v-else>{{ group ? groups[group] : '本次核验' }}暂无自动提示，请对照原件确认。</p>

        <h4>材料对照 <small>点击字段核对原文。缺失或不适用的值显示为「—」，不按零计算。</small></h4>
        <div class="matrix">
          <table aria-label="材料金额日期与交易主体对照">
            <thead><tr><th>提交材料</th><th v-for="(label, field) in fields" :key="field">{{ label }}</th></tr></thead>
            <tbody>
              <template v-for="doc in documents" :key="doc.id">
                <tr class="joint-document" :data-id="doc.id" :class="{ active: doc.id === docId }">
                  <td><strong>{{ doc.label }}</strong>
                    <button class="action-link" :disabled="doc.state !== 'ready' || !doc.pages" @click="locate(doc.id)">{{ doc.name }}</button>
                  </td>
                  <td v-for="(label, field) in fields" :key="field" :data-label="label" :class="fieldRisk(doc, field)">
                    <button :data-field="field" :aria-label="doc.name + ' ' + label + ' ' + shown(doc, field)"
                      :disabled="!doc.evidence.some(e => e.field === field)" @click="locate(doc.id, field)">
                      <ScanLine v-if="doc.evidence.some(e => e.field === field)" :size="13" />{{ shown(doc, field) }}
                    </button>
                    <small v-if="doc.corrected.includes(field)">财务已修正</small>
                    <small v-if="field === 'kind' && doc.code === 'contract'">{{ doc.contractReviewed ? '已复核' : '待合同复核' }}</small>
                  </td>
                </tr>
                <tr v-if="doc.notices.length || doc.duplicateOf" class="notice-row"><td colspan="6">
                  <span v-if="doc.duplicateOf">与 {{ files.get(doc.duplicateOf)?.name }} 为相同原件。 </span>
                  {{ doc.notices.join('　') }}
                </td></tr>
              </template>
            </tbody>
          </table>
        </div>
        <p v-if="empty" class="warn">暂无可定位的材料，请下载原件核对。</p>
        <p v-if="result.editVersion" class="muted">已纳入第 {{ result.editVersion }} 次票据修正。原文与修正值可能不同，详见智能财务复核的修正记录。</p>
        <div v-if="active" class="source-view">
          <div ref="sources">
            <div class="bar"><strong>{{ active.name }}</strong>
              <button class="action-link" @click="closePage()"><X :size="14" />关闭原文</button>
            </div>
            <div class="links">
              <button v-for="m in marks" :key="m.key" :data-joint-source="m.key" :aria-pressed="key === m.key"
                class="action-link" @click="locate(active.id, m.e.field, m.key)">{{ fields[m.e.field] }} · 第 {{ m.e.page }} 页</button>
            </div>
            <template v-if="selected">
              <h4>{{ fields[selected.e.field] }}　{{ shown(active, selected.e.field) }}</h4>
              <small v-if="active.corrected.includes(selected.e.field)">该字段已有人工修正，以下为初始识别原文。</small>
              <blockquote>{{ selected.e.text }}</blockquote>
              <small>第 {{ selected.e.page }} 页 · 第 {{ selected.e.line }} 行 · 置信度 {{ percent(selected.e.confidence) }}</small>
            </template>
            <p v-else>请对照原件人工核实。只有能对应原文的字段才显示定位框。</p>
            <p v-for="(finding, index) in related" :key="index" :class="finding.level === 'high' ? 'error' : 'warn'">{{ finding.message }}</p>
          </div>
          <AnnotatedPage ref="viewer" :key="active.id" joint :claim-id="claim.id" :file-id="active.id"
            :pages="active.pages" :items="marks" :active="key" @select="select" />
        </div>

        <details v-if="result.history.length" id="joint-history" :open="result.confirmed">
          <summary>联合审核意见（{{ result.history.length }}）</summary>
          <div v-for="item in result.history" :key="item.id" class="history-item">
            <b>{{ item.actor }}</b>　<small>{{ localTime(item.createdAt) }} · {{ item.token === result.token ? '当前结果' : '历史结果，已失效' }}</small>
            <p class="multiline">{{ item.note }}</p>
          </div>
        </details>
        <div v-if="editable || note.trim()" class="opinion">
          <div class="bar">
            <label for="joint-note">联合审核意见</label>
            <button v-if="note.trim()" class="action-link" :disabled="submitting" @click="draft('')">清空草稿</button>
          </div>
          <textarea id="joint-note" :value="note" rows="2" maxlength="500" :disabled="submitting || !editable || saving"
            placeholder="请说明差异原因和人工核实情况，最多 500 字" @input="draft(($event.target as HTMLTextAreaElement).value)"></textarea>
          <p v-if="stale" class="warn">核验结果已更新。请先核实新结果，再清空并重新填写意见。</p>
          <p v-if="editing" class="warn">票据仍在编辑，请先保存或取消票据修正。</p>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <div class="bar">
            <small>保存意见仅记录本次人工核验。后续修正票据或处理合同后请重新核对。</small>
            <ElButton v-if="editable" id="joint-confirm" type="primary" :loading="operation === 'confirm'"
              :disabled="disabled || !body" @click="confirm">保存联合审核意见</ElButton>
          </div>
        </div>
      </template>
      <p class="muted">自动提示仅供参考。请结合材料规则、分期付款安排等情况核对，审批须另行办理。</p>
    </template>
  </section>
</template>

<style scoped>
#joint-review {
  margin-top: 18px; padding: 12px 16px; border: 1px solid #bddcd7; border-radius: 10px;
  color: #294b56; font-size: 13px; background: linear-gradient(#f2faf9, white 105px); font-variant-numeric: tabular-nums;
}
#joint-review p { font-size: 13px; }
#joint-heading, .buttons, .bar, .links, .groups { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
#joint-heading { color: #0c615f; margin: 0; }
#joint-review h4 { margin: 16px 0 8px; font-size: 14px; }
.bar { justify-content: space-between; }
small, .muted { font-size: 12px; color: var(--muted); font-weight: 400; }
.muted, .context { margin-top: 10px; }
.action-link { display: inline-flex; gap: 4px; align-items: center; padding: 5px 3px; text-align: left; max-width: 100%; }
.action-link:disabled { color: var(--muted); text-decoration: none; }
.up { transform: rotate(180deg); }
#joint-requirements { margin: 10px 0; display: grid; gap: 6px; grid-template-columns: repeat(auto-fit,minmax(min(195px,100%),1fr)); }
#joint-requirements div { padding: 10px; background: #f0f6f7; border-radius: 6px; display: flex; flex-wrap: wrap; gap: 5px; justify-content: space-between; }
#joint-requirements small { width: 100%; }
#joint-requirements .shortage, .high { background: #fff0ed; color: #ac2f20; }
.groups { gap: 2px 12px; border-bottom: 1px solid var(--line); }
.joint-group { padding: 10px 3px; border-bottom: 2px solid transparent; }
.joint-group[aria-pressed=true] { border-color: var(--teal); color: var(--teal); font-weight: bold; }
.findings { list-style: none; margin: 8px 0; padding: 0; max-height: 286px; overflow-y: auto; }
.joint-finding { margin: 4px 0; border-left: 3px solid; padding: 8px 10px; }
.manual, .medium { background: #fff8ec; color: #88520a; }
.links .action-link { font-size: 12px; padding: 3px 5px; }
.matrix { overflow: auto; border: 1px solid var(--line); border-radius: 6px; }
table { width: 100%; min-width: 750px; border-collapse: collapse; text-align: left; table-layout: fixed; }
th { background: #f0f6f7; }
th, td { padding: 8px 9px; border-bottom: 1px solid var(--line); }
th:first-child { width: 20%; }
th:nth-child(2) { width: 14%; }
th:nth-child(4) { width: 15%; }
td button { text-align: left; overflow-wrap: anywhere; }
td [data-field]:enabled { font-weight: bold; }
td [data-field]:disabled { opacity: 1; }
td [data-field]:enabled:hover { color: var(--teal); text-decoration: underline; }
td [data-field] svg { vertical-align: -2px; margin-right: 3px; }
td strong, td small { display: block; }
tr.active { background: #ebf8f6; }
tr.active td:first-child { box-shadow: inset 3px 0 0 var(--teal); }
.notice-row { font-size: 12px; color: #88520a; }
.source-view { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 5fr); margin: 16px 0; gap: 14px; }
.source-view .links { margin: 8px 0; }
.source-view [aria-pressed=true] { background: #e2f4ef; border-radius: 4px; }
.source-view p { margin-top: 10px; }
blockquote, .history-item { padding: 10px; margin: 8px 0; background: #f3f7f8; line-height: 1.7; white-space: pre-wrap; }
#joint-history { margin: 14px 0; }
summary { cursor: pointer; font-weight: bold; color: var(--teal); }
.opinion { margin-top: 14px; border-top: 1px solid var(--line); padding-top: 10px; }
label { font-weight: bold; }
textarea { width: 100%; height: 78px; padding: 9px; resize: vertical; margin: 8px 0; border: 1px solid #b8ccd2; border-radius: 6px; }
@media (max-width: 840px) {
  #joint-review { padding: 12px; }
  .source-view { grid-template-columns: minmax(0, 1fr); }
  .source-view .links { gap: 7px 2px; }
  .groups { gap: 0 6px; }
  .joint-group { font-size: 12px; }
  table, tbody, tr, td { display: block; min-width: 0; }
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  td { padding: 7px 9px; }
  .joint-document td:first-child { background: #f0f6f7; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  td[data-label] { display: grid; grid-template-columns: 78px 1fr; align-items: center; }
  td[data-label]::before { content: attr(data-label); color: #48656e; }
  td[data-label] small { grid-column: 2; }
  td [data-field] { min-width: 0; padding-block: 3px; }
}
</style>

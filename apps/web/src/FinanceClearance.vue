<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { ClipboardCheck, RefreshCw } from '@lucide/vue'
import { request, errorText } from './api'
import { type Attachment, type Claim, localTime } from './office'
import { formatAmount } from './reimbursement'

const props = defineProps<{claim: Claim; saving: boolean}>()
const emit = defineEmits<{ changed: []; download: [file: Attachment] }>()
const levels = { receipt: '逐份核对', block: '需退回或排除', explain: '须说明', info: '提示' }
const decisions = { verified: '已核实', manual: '已按原件核验', explained: '差异已查明',
  dismissed: '已按原件排除误报', escalated: '已移交后续处理', followed: '已跟进' }
type Item = { key: string; token: string; title: string; attachmentId: number | null; level: keyof typeof levels; messages: string[] }
type Policy = { riskVersion: number; thresholdCents: number; thresholdBasis: string }
type Entry = Policy & { item: Item; actor: string; decision: keyof typeof decisions; createdAt: string; note: string; late: boolean }
type Report = Policy & { formal: boolean; waiting: boolean; canReview: boolean; late: boolean; outstanding: number; items: Item[]; history: Entry[] }

const report = ref<Report>()
const failure = ref('')
const saving = ref(false)
const section = ref<HTMLElement>()
const expanded = ref(false)
const url = 'claims/' + props.claim.id + '/clearance'
const docs = new Map(props.claim.attachments.map(f => [f.id, f]))
const edits = reactive<Record<string, {decision: string; note: string}>>({})
const blocked = computed(() => !!report.value?.formal && report.value.canReview && report.value.outstanding > 0)
const done = (t: Item) => report.value?.history.find(e => e.item.token === t.token)
const threshold = (row: Policy) => (row.thresholdBasis === 'line_amount' ? '行合计' : '单价') + ' ≥ ¥' + formatAmount(row.thresholdCents)
const dirty = () => Object.values(edits).some(e => e.note.trim() || e.decision)
let timer: ReturnType<typeof setTimeout> | undefined
let requestId = 0
async function reload() {
  clearTimeout(timer)
  const n = ++requestId
  try {
    const data = await request<Report>(url)
    if (requestId !== n) return
    if (!report.value) expanded.value = data.formal && (data.canReview || data.late)
    const stale = Object.entries(edits).filter(([k]) => !data.items.some(i => i.token === k))
    if (stale.some(([, e]) => e.note || e.decision)) ElMessage.warning('核验依据已变更，请核对最新结果后再填写。')
    for (const [k] of stale) delete edits[k]
    for (const item of data.items) edits[item.token] ??= { decision: '', note: '' }
    report.value = data
    failure.value = ''
    if (data.waiting) timer = setTimeout(() => { if (!saving.value) void reload() }, 3500)
  } catch (err) { if (requestId === n) failure.value = errorText(err) }
}
async function save(item: Item) {
  const edit = edits[item.token]
  if (!edit?.decision || !edit.note.trim() || saving.value || props.saving) return
  saving.value = true
  requestId++
  clearTimeout(timer)
  try {
    await request(url, { key: item.key, token: item.token, decision: edit.decision, note: edit.note.trim() })
    delete edits[item.token]
    emit('changed')
    ElMessage.success('已保存核对意见')
  } catch (err) { ElMessage.error(errorText(err)) }
  finally { await reload(); saving.value = false }
}
function jump() {
  expanded.value = true
  section.value?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}
async function canLeave() {
  if (!dirty()) return true
  return ElMessageBox.confirm('有尚未保存的核对意见，继续将放弃填写的内容。', '确认离开', {
    confirmButtonText: '放弃修改', cancelButtonText: '继续填写',
  }).then(() => true).catch(() => false)
}
onMounted(reload)
onBeforeUnmount(() => { requestId++; clearTimeout(timer) })
defineExpose({ reload, submitting: saving, blocked, jump, canLeave })
</script>
<template>
  <section ref="section" class="clearance" data-clearance>
    <header>
      <h3><ClipboardCheck :size="17" /> 签收单与财务风险处置</h3>
      <span v-if="report" :class="blocked ? 'flag' : ''">{{ report.late ? '延迟识别待跟进' : report.canReview ? '待核对 ' + report.outstanding + ' 项' : '复核记录' }}</span>
      <button class="action-link" :disabled="saving" @click="reload"><RefreshCw :size="13"/> 刷新</button>
      <button class="action-link" :aria-expanded="expanded" @click="expanded = !expanded">{{ expanded ? '收起' : '展开核对' }}</button>
    </header>
    <p v-if="failure" class="error" role="alert">{{ failure }}</p>
    <template v-if="report && expanded">
      <p class="meta">材料 V{{ claim.ruleVersion }} · 风控 V{{ report.riskVersion }} · {{ threshold(report) }}　
        {{ report.formal ? '正式制度' : '试点制度，核对记录可选' }}</p>
      <p v-if="report.waiting" class="flag">部分识别仍在进行，可按原件核验。结果更新后请重新核对变化项。</p>
      <p v-if="report.late" class="flag">识别结果在二审后更新，请原复核人核实并记录后续措施。</p>
      <article v-for="item in report.items" :key="item.token" :data-check="item.key">
        <header><b>{{ item.title }}</b>
          <small :class="done(item) ? 'ok' : item.level">{{ done(item) ? '已记录' : levels[item.level] }}</small>
          <button v-if="item.attachmentId && docs.has(item.attachmentId)" class="action-link" @click="emit('download', docs.get(item.attachmentId)!)">下载原件</button>
        </header>
        <ul><li v-for="line in item.messages" :key="line">{{ line }}</li></ul>
        <p v-if="done(item)" class="record">{{ done(item)?.actor }} · {{ decisions[done(item)!.decision] }} · {{ localTime(done(item)!.createdAt) }}　{{ done(item)?.note }}</p>
        <div v-else-if="report.canReview && item.level !== 'info' && edits[item.token]" class="fields">
          <select v-model="edits[item.token].decision" :disabled="saving" :aria-label="item.title + '处理方式'">
            <option value="">选择处理方式</option>
            <template v-if="item.level === 'block'">
              <option value="dismissed">{{ item.key.startsWith('edition-') ? '原件版本正确，排除误识别' : '核实原件并非合同' }}</option>
              <option v-if="report.late && claim.state !== 'in_review'" value="escalated">{{ decisions.escalated }}</option>
            </template>
            <option v-else-if="item.key === 'followup'" value="followed">{{ decisions.followed }}</option>
            <template v-else>
              <option value="verified">{{ decisions.verified }}</option><option value="manual">{{ decisions.manual }}</option>
              <option value="explained">{{ decisions.explained }}</option>
            </template>
          </select>
          <textarea v-model="edits[item.token].note" rows="2" maxlength="500" :disabled="saving"
            :aria-label="item.title + '核对说明'" placeholder="填写核对依据和处理意见（必填）"></textarea>
          <ElButton type="primary" plain :disabled="saving || props.saving || !edits[item.token].decision || !edits[item.token].note.trim()
            || (item.key === 'followup' && report.outstanding > 1)" @click="save(item)">保存意见</ElButton>
        </div>
      </article>
      <p v-if="!report.items.length">本次未发现需要补充核对的项目。</p>
      <details v-if="report.history.length"><summary>全部核对记录（{{ report.history.length }}）</summary>
        <article v-for="row in report.history" :key="row.item.token">
          <b>{{ row.item.title }} · {{ decisions[row.decision] }}</b>
          <p class="meta">{{ row.actor }} · {{ localTime(row.createdAt) }} · 风控 V{{ row.riskVersion }} · {{ threshold(row) }}{{ row.late ? ' · 二审后跟进' : '' }}</p>
          <p>{{ row.note }}</p><ul><li v-for="line in row.item.messages" :key="line">{{ line }}</li></ul>
        </article>
      </details>
    </template>
  </section>
</template>
<style scoped>
.clearance{margin:18px 0;padding:16px;border:1px solid #c3ded8;border-radius:10px;background:#f6fbfa;line-height:1.65;color:#193c3a;font-size:14px;overflow-wrap:anywhere}
header,h3,.fields{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
h3,header b{margin:0 auto 0 0;font-size:15px}
article{padding:13px 15px;margin:11px 0;background:white;border:1px solid #dde9e7;border-radius:7px}
ul{margin:8px 0;padding-left:19px;color:#455e62}
p{margin:7px 0}.meta{font-size:13px;color:#526c71}.flag,.block{color:#a3341e}.explain{color:#995106}
small{padding:1px 8px;background:#eff5f7;border-radius:4px}.ok,.record{background:#e1f4ec;color:#006957;padding:5px 9px;border-radius:5px}
.fields select,.fields textarea{padding:7px 10px;border:1px solid #bfcecd;border-radius:5px;color:inherit;font:inherit;background:white}
textarea{flex:1;min-width:min(220px,100%)}summary{cursor:pointer;color:#007567}
</style>

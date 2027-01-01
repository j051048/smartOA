<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { ScanLine } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { contractBanner, voucherBanner, lineAlert } from '../../shared/approval-brief'
import AnnotatedPage, { type Mark } from './AnnotatedPage.vue'
import PreviewHistory from './PreviewHistory.vue'
import { levels } from './contract-review'
import { correction, previewLayout, warningLocation, type Preview, type Report } from './material-previews'
import { formatAmount } from './reimbursement'
import { visibleHeader } from './voucher'
import VoucherLines from './VoucherLines.vue'
import { lineEdited, lineFields } from '../../shared/voucher-lines'
import { isDigitalInvoice, type ScanSource } from '../../shared/scan-fill'
import type { CorrectionItem } from '../../shared/correction-items'

const props = defineProps<{ item: Preview; report: Report; amount: number; risk?: string; source?: ScanSource; priority?: boolean; requirement?: CorrectionItem }>()
const emit = defineEmits<{ dismiss: [reload: boolean] }>()
// Keep the original snapshot and base version intact while another upload finishes.
const { item, report } = props
const model = previewLayout(item, report, props.amount)
const contract = item.contract
const banner = contract ? contractBanner(contract.findings) : item.voucher ? {
  text:voucherBanner(item.voucher.lines,report), tone:item.voucher.lines.some(l => lineAlert(l,report)) ? 'high' : 'manual',
} : undefined
const values = ref(Object.fromEntries((model?.header ?? []).map(f => [f.key, f.value])))
const lines = ref(item.voucher && model ? lineFields(item.voucher) : [])
const reason = ref('')
const saving = ref(false)
const stale = ref(false)
const error = ref('')
const edited = computed(() => lines.value.some(lineEdited) || !!model?.header.some(f => f.value !== values.value[f.key].trim()))
const dirty = computed(() => !!reason.value.trim() || edited.value)
const confirmOnly = computed(() => model && !dirty.value)
const digital = computed(() => item.voucher?.kind === 'invoice' && isDigitalInvoice(values.value.number, values.value.invoiceCode))
const marks: Mark[] = contract ? contract.findings.flatMap(finding => finding.evidence.map((e, i) =>
  ({ key: finding.code + '-' + i, e, finding }))) : model?.marks ?? []
const linked = marks.find(m => m.e.page === props.requirement?.page && m.e.line === props.requirement.line)
const active = ref(props.requirement ? linked?.key ?? '' :
  props.source ? marks.find(m => m.e.page === props.source?.page && m.e.text === props.source.text)?.key ?? ''
  : props.risk ? marks.find(m => m.finding.code === props.risk)?.key ?? '' :
  warningLocation(item, report) || marks.find(m => m.finding.level === 'high')?.key
  || marks.find(m => m.finding.level === 'medium')?.key || marks[0]?.key || '')
const riskCode = ref(props.risk)
const mark = computed(() => marks.find(m => m.key === active.value))
const viewer = ref<InstanceType<typeof AnnotatedPage>>()
const list = ref<HTMLElement>()
const issues = report.issues.filter(i => i.attachmentId === item.id)
function locate(key: string) {
  const choices = marks.filter(m => m.key === key || m.finding.code === key)
  const entry = choices[(choices.findIndex(m => m.key === active.value) + 1) % choices.length]
  if (!entry) return
  active.value = entry.key
  riskCode.value = undefined
  viewer.value?.locate(entry.e.page)
}
async function select(key: string) {
  active.value = key
  riskCode.value = undefined
  if (!key) return
  await nextTick()
  const row = list.value?.querySelector<HTMLElement>('.focused')
  row?.scrollIntoView({ block: 'nearest' })
}
function focusRisk() {
  if (props.requirement?.page) viewer.value?.locate(props.requirement.page)
  if (props.source?.page) viewer.value?.locate(props.source.page)
  if (props.risk) list.value?.querySelector<HTMLElement>('.focused')?.scrollIntoView({ block: 'nearest' })
}
function warn(event: BeforeUnloadEvent) {
  if (dirty.value || saving.value) { event.preventDefault(); event.returnValue = '' }
}
onMounted(() => window.addEventListener('beforeunload', warn))
let disposed = false
onScopeDispose(() => { disposed = true; window.removeEventListener('beforeunload', warn) })
async function canLeave() {
  if (saving.value) return false
  if (!dirty.value) return true
  return !!await ElMessageBox.confirm('关闭后将丢弃尚未保存的核对内容。', '放弃本次修正？',
    { confirmButtonText: '放弃修改', cancelButtonText: '继续核对' }).catch(() => false)
}
defineExpose({ canLeave })
async function close() { if (await canLeave()) emit('dismiss', stale.value) }
async function save() {
  if (saving.value || stale.value) return
  error.value = ''
  saving.value = true
  try {
    const body = correction(item, model, values.value, confirmOnly.value ? '已对照原件核对，未修改票据字段。' : reason.value, lines.value)
    const result = await request<{ ok: boolean }>('material-previews/' + item.taskId + '/corrections', body)
    if (!result.ok) throw new ApiError('保存结果未确认，请刷新。')
    if (disposed) return
    ElMessage.success('核对内容已保存，正在更新预审结果。')
    emit('dismiss', true)
  } catch (e) {
    error.value = errorText(e)
    stale.value = e instanceof ApiError && (e.status === 409 || e.disconnected)
  } finally { saving.value = false }
}
</script>

<template>
  <ElDrawer :model-value="true" append-to-body size="min(1210px, 100%)" title="预审核对"
    :show-close="false" :before-close="close" :close-on-click-modal="false" @opened="focusRisk">
    <div id="preview-detail">
      <div class="bar">
        <strong>{{ item.name }}</strong>
        <span>预审 V{{ item.version }} · 提交时由财务独立复核</span>
      </div>
      <div class="pair">
        <AnnotatedPage ref="viewer" :preview-task="item.taskId" :file-id="item.id" :pages="item.pages"
          :banner="banner" :items="marks" :active="active" :voucher="!contract" @select="select" />
        <section ref="list" class="values">
          <p v-if="requirement" id="preview-requirement" class="note">
            补正 {{ requirement.index }} · {{ requirement.text }}
            <template v-if="requirement.page"><br />第 {{ requirement.page }} 页第 {{ requirement.line }} 行
              {{ linked ? ' · ' + linked.e.text : ' · 未找到对应标注，请核对此页原文' }}
            </template>
          </p>
          <p v-if="source" class="note">{{ priority ? '优先核对依据' : '扫描填单依据' }} · {{ source.page ? '第 ' + source.page + ' 页' : '请核对原件' }}
            <template v-if="source.text"><br />{{ source.text }}</template></p>
          <p v-for="(issue,i) in issues" :key="i" :class="issue.level === 'warning' ? 'warn' : 'note'">{{ issue.message }}</p>
          <template v-if="contract">
            <h3>合同原文与风险</h3>
            <p>甲方　{{ contract.partyA || '待核对' }}<br />乙方　{{ contract.partyB || '待核对' }}<br />
              合同金额　{{ contract.amountCents == null ? '待核对' : '¥ ' + formatAmount(contract.amountCents) }}</p>
            <p v-for="(notice, i) in contract.notices" :key="i" class="warn">{{ notice }}</p>
            <article v-for="risk in contract.findings" :key="risk.code" :class="{ focused: (riskCode ?? mark?.finding.code) === risk.code }">
              <b :class="risk.level">{{ levels[risk.level] }}</b>　<strong>{{ risk.title }}</strong>
              <p>{{ risk.reason }}</p>
              <p class="advice">{{ risk.suggestion }}</p>
              <button v-for="(entry, i) in risk.evidence" :key="i" class="locate" :data-preview-locate="risk.code + '-' + i"
                :aria-pressed="active === risk.code + '-' + i" @click="locate(risk.code + '-' + i)">
                <ScanLine :size="15" />第 {{ entry.page }} 页 · 第 {{ entry.line }} 行　{{ entry.text }}
              </button>
            </article>
            <p class="note">条款需要修改时，请更正合同原件后替换上传。核对说明不会改写合同。</p>
          </template>
          <template v-else-if="model">
            <h3>{{ digital ? '数电发票' : item.voucher?.kind === 'invoice' ? '发票' : '签收单' }}字段核对</h3>
            <p v-if="digital">20 位发票号码已包含完整编号，无需另填发票代码。</p>
            <p v-else>点击定位标记可对照原件，金额以元填写。</p>
            <fieldset :disabled="saving || stale">
              <div v-for="f in visibleHeader(model.header, values)" :key="f.key" :class="{ wide: ['buyer','seller'].includes(f.field),
                focused: mark?.finding.code === f.field }">
                <button v-if="marks.some(m => m.finding.code === f.field)" class="locate" :data-preview-locate="f.field"
                  @click="locate(f.field)"><ScanLine :size="15" />{{ f.label }}</button>
                <span v-else>{{ f.label }}</span><small v-if="f.unit">（{{ f.unit }}）</small>
                <small v-if="f.field === 'invoiceCode'"> 仅旧版票面有代码时填写</small>
                <input v-model="values[f.key]" :data-preview-field="f.key" :aria-label="f.label"
                  :placeholder="f.field === 'date' ? 'YYYY-MM-DD' : '待核对'" maxlength="120" :class="{ modified: f.value !== values[f.key] }" />
                <small v-if="f.original">原识别　{{ f.original }}</small>
              </div>
            </fieldset>
            <VoucherLines v-if="item.voucher" prefix="preview" :doc="item.voucher" :fields="lines"
              :header="values" :model="model" :active="active" :disabled="saving || stale"
              @update="lines = $event" @locate="locate" />
            <p v-if="mark" class="note">第 {{ mark.e.page }} 页 · 第 {{ mark.e.line }} 行　{{ mark.e.text }}</p>
          </template>
          <p v-else class="note">未识别出票据类型。请核对原件及分类，可补充说明或换件重审。</p>
          <div v-if="item.history.length" id="preview-history">
            <h3>已保存的核对内容</h3>
            <PreviewHistory :history="item.history" />
          </div>
        </section>
      </div>
    </div>
    <template #footer>
      <div class="notes">
        <label for="preview-reason">核对说明 <small>{{ edited ? '已修改字段，请填写修正依据' : model ? '没有改动时可直接确认' : '需要补充说明时填写' }}</small></label>
        <textarea id="preview-reason" v-model="reason" rows="2" :disabled="saving || stale" maxlength="500"
          placeholder="填写修正依据或需要财务关注的情况，最多 500 字" />
        <p v-if="error" role="alert" class="error">{{ error }} <span v-if="stale">请保留必要内容，再关闭并刷新。</span></p>
        <div class="bar">
          <small>修正单独保存。新增或替换的附件仍需保存云草稿。</small>
          <div>
            <ElButton id="preview-close" :disabled="saving" @click="close">{{ stale ? '关闭并刷新' : '返回草稿' }}</ElButton>
            <ElButton id="preview-save" type="primary" :loading="saving" :disabled="stale || (!confirmOnly && !reason.trim())" @click="save">
              {{ confirmOnly ? '已核对，无需修改' : edited ? '保存并重新核算' : '保存说明' }}</ElButton>
          </div>
        </div>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped>
#preview-detail, .notes { font-size: 14px; color: #213f42; text-align: left; overflow-wrap: anywhere; }
.bar { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.bar span, small, .advice { color: var(--muted); font-size: 13px; }
.pair { display: grid; grid-template-columns: minmax(0, 11fr) minmax(0, 10fr); gap: 16px; margin-top: 12px; }
.values { max-height: min(calc(68dvh + 80px), 910px); padding: 0 8px 0 0; overflow: auto; }
h3 { font-size: 16px; margin: 6px 0; }
p { margin: 5px 0; line-height: 1.55; }
.note, article, .warn { background: #f3f8f8; padding: 10px 13px; border-radius: 7px; margin-bottom: 10px; }
.warn { color: #87470b; background: #fff5e5; }
.high { color: #a52d2d; }
.medium { color: #924b04; }
.low { color: var(--teal); }
.locate { display: inline; color: var(--teal); text-align: left; font-size: 13px; padding: 3px 0; }
article .locate { display: block; }
.locate svg { display: inline-block; vertical-align: middle; margin-right: 4px; }
.locate:hover, .locate[aria-pressed=true] { text-decoration: underline; }
fieldset { border: 0; padding: 8px; margin: 8px 0; min-width: 0; font-size: 13px; display: grid; gap: 12px; grid-template-columns: repeat(2, minmax(0,1fr)); }
fieldset + fieldset { border-top: 1px solid var(--line); }
.wide { grid-column: 1/-1; }
.focused { background: #e2f5f0; border-radius: 6px; }
input, textarea { display: block; width: 100%; font: inherit; margin-top: 4px; border-radius: 6px; padding: 8px; border: 1px solid #c9d9d7; }
.modified { border-color: #c57919; background: #fff7e9; }
textarea { resize: vertical; margin-bottom: 8px; }
.notes .bar > div { display: flex; flex-wrap: wrap; gap: 8px; }
.notes .el-button { margin-left: 0; }
@media(max-width: 840px) {
  .pair { display: flex; flex-direction: column; }
  .values { max-height: none; padding: 0; }
  .pair :deep(.page-scroll) { max-height: 34dvh; }
}
</style>

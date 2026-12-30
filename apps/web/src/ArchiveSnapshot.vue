<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElButton } from 'element-plus'
import { Download, FileArchive } from '@lucide/vue'
import { approvedRecords, frozenPages, readFrozenPage, type ArchiveEvidence, type Part } from './archive-evidence'
import { approvalPath, formatAmount, basisLabel } from './reimbursement'
import { localTime } from './office'
import { decisions } from './finance-clearance'
import { signLabel } from '../../shared/claim-flow'
import { itemStates } from './payments'
import ArchivedReviews from './ArchivedReviews.vue'
import AnnotatedPage from './AnnotatedPage.vue'
import { ApiError } from './api'

const props = defineProps<{ data: ArchiveEvidence; busy: boolean }>()
defineEmits<{ pack: []; original: [part: Part] }>()
const open = ref(false)
const reviews = computed(()=>props.data.reviews)
const images = computed(()=>props.data.state==='sealed' ? frozenPages(props.data) : null)
const records = computed(()=>props.data.state==='sealed' ? approvedRecords(props.data.claim) : [])
const originals = computed(()=>props.data.parts.filter(p=>p.kind==='original'))
const selectedId = ref(0)
const selectedMark = ref('')
const file = computed(()=>reviews.value?.marks.find(f=>f.id===selectedId.value))
const marks = computed(()=>(file.value?.marks ?? []).map(({e,finding},i)=>({
  e,key:String(i),finding:{...finding,code:'archived'},
})))
function select(id:number) {
  selectedId.value=selectedId.value===id ? 0 : id
  selectedMark.value=''
}
watch(()=>props.data,()=>select(0))
async function readPage(page:number,signal:AbortSignal) {
  if(props.data.state!=='sealed' || !file.value) throw new ApiError('请重新校验档案。')
  return readFrozenPage(props.data,file.value.id,page,signal)
}
function toggle(event:Event) { open.value=(event.target as HTMLDetailsElement).open }
</script>

<template>
  <div id="archive-verification">
    <div id="archive-integrity" :data-state="data.state" role="status">
      <template v-if="data.state==='sealed'">
        <div class="summary">
          <b>完整性校验通过</b>
          <span>{{ originals.length }} 份原件 · {{ images?.pages.length }} 张标注底图</span>
          <ElButton id="archive-package" :disabled="busy" @click="$emit('pack')">
            <FileArchive :size="16"/>下载整单档案 ZIP
          </ElButton>
        </div>
        <div class="digest">SHA-256　<code id="archive-fingerprint">{{ data.sha256 }}</code></div>
        校验范围为归档快照。审核意见、待处理风险及后续付款请分别核对。
      </template>
      <template v-else-if="data.state==='legacy'">
        <b>历史单据未保存归档快照</b>
        <div>审批单和标注凭证依据现存资料生成，可能与归档时不同。无法校验或下载冻结档案。</div>
      </template>
      <template v-else>
        <b>完整性校验未通过</b>
        <div>档案缺失或内容与清单不符，已停用重印和档案下载。请联系管理员核查并从可靠备份恢复。</div>
      </template>
    </div>
    <template v-if="data.state==='sealed' && reviews">
      <div class="versions">
        <div><b>归档快照</b>　{{ data.school }} · {{ localTime(data.claim.archivedAt!) }}</div>
        <div>{{ reviews.policy.name }} V{{ reviews.policy.version }}</div>
        <div>风险规则 V{{ reviews.risk.version }}　{{ basisLabel(reviews.risk.thresholdBasis) }} ≥ ¥{{ formatAmount(reviews.risk.thresholdCents) }}</div>
        <div>{{ reviews.flow.ruleName }}<span v-if="reviews.flow.ruleVersion"> V{{ reviews.flow.ruleVersion }}</span>
          <span v-if="reviews.flow.requiredVersion">　·　必经岗位 V{{ reviews.flow.requiredVersion }}</span>
        </div>
      </div>
      <details id="archive-signatures">
        <summary>本版审批记录 · {{ records.length }} 人次</summary>
        <div>{{ data.claim.claimNo }} · {{ data.claim.unitName }} · {{ data.claim.submitterName }} · ¥{{ formatAmount(data.claim.amountCents) }}</div>
        <div v-for="(r,i) in records" :key="i" class="entry">
          <b>{{ signLabel(approvalPath[r.stage-1],r.kind) }} · {{ r.actorName }} · 同意</b>　{{ localTime(r.decidedAt) }}
          <div v-if="r.opinion && r.opinion!=='同意'">{{ r.opinion }}</div>
        </div>
      </details>
      <div v-if="images?.missing.length" class="notice">归档时以下材料或页面没有可用的标注底图，导出 PDF 时会略过。请查阅原件。
        <div>{{ images.missing.join('、') }}</div>
      </div>
      <details id="archive-originals">
        <summary>冻结原件与高亮标注 · {{ originals.length }} 份</summary>
        <div v-for="part in originals" :key="part.no">
          <div class="original">
            <div>
              <b>{{ part.name }}</b>
              <div class="digest">SHA-256　<code>{{ part.sha256 }}</code></div>
            </div>
            <ElButton v-if="images?.pages.some(p=>p.file.id===part.attachmentId)" :aria-expanded="selectedId===part.attachmentId"
              @click="select(part.attachmentId)">{{ selectedId===part.attachmentId ? '收起标注' : '查看标注' }}</ElButton>
            <ElButton :disabled="busy" :aria-label="'下载冻结原件 '+part.name" @click="$emit('original',part)">
              <Download :size="15"/>原件
            </ElButton>
          </div>
          <AnnotatedPage v-if="file && file.id===part.attachmentId" :key="file.id" id="archive-page"
            :banner="{text:'归档快照 · '+file.name,tone:'low'}" :file-id="file.id" :active="selectedMark" :items="marks"
            :read-frozen-page="readPage" :voucher="file.voucher" :pages="file.pages" @select="selectedMark=$event"/>
        </div>
      </details>
      <details id="archive-reviews" @toggle="toggle">
        <summary>归档审核与人工复核 · 共 {{ originals.length }} 份材料</summary>
        <ArchivedReviews v-if="open" :claim="data.claim" :reviews="reviews"/>
      </details>
    </template>
    <section v-if="data.state==='sealed'" id="archive-payments">
      <b>归档后关联记录</b>　<span>截至本次查询，重新校验可更新</span>
      <details v-if="data.followups">
        <summary>归档后跟进 · {{ data.followups }} 条</summary>
        <div v-for="(row,index) in data.followupDetails" :key="index" class="entry">
          <b>{{ row.title }} · {{ decisions[row.decision] || row.decision }}</b>　{{ row.actor }} · {{ row.createdAt }}
          <div>{{ row.note }}</div>
        </div>
      </details>
      <div v-if="!data.payments.length">暂无付款批次及会计凭证</div>
      <div v-for="p in data.payments" :key="p.itemId" class="entry">
        <div><b>{{ p.batchNo }} · {{ itemStates[p.state] }}</b>　¥{{ formatAmount(p.amountCents) }}</div>
        <div v-if="p.paidOn || p.hasReceipt">{{ p.paidOn }}　{{ p.hasReceipt ? '已关联银行回单' : '未关联银行回单' }}</div>
        <div v-if="p.reverseOn" class="notice">冲正日期 {{ p.reverseOn }}　{{ p.reverseReason }}</div>
        <div v-for="v in p.vouchers" :key="v.voucherNo" :class="{notice:v.direction===-1}">
          {{ v.direction===-1 ? '红冲凭证' : '会计凭证' }} {{ v.voucherNo }}　{{ v.entryDate }}　{{ v.direction===-1 ? '−' : '' }}¥{{ formatAmount(Math.abs(v.amountCents)) }}
        </div>
        <details>
          <summary>付款与凭证明细</summary>
          <div>出纳 {{ p.cashier }}　审批人 {{ p.approver || '—' }}</div>
          <div v-if="p.bankRef">付款流水 {{ p.bankRef }}</div>
          <div v-if="p.reverseRef">冲正流水 {{ p.reverseRef }}</div>
          <div v-if="p.hasReceipt">{{ p.receiptName }}<div class="digest">SHA-256　<code>{{ p.receiptSha256 }}</code></div></div>
          <div v-for="v in p.vouchers" :key="v.voucherNo" class="entry">
            <b>{{ v.voucherNo }}</b><span v-if="v.originalNo">　原凭证 {{ v.originalNo }}</span>
            <div>借方 {{ v.debitCode }} · 贷方 {{ v.creditCode }} · {{ v.actorName }}</div>
            <div>{{ v.summary }}</div>
          </div>
        </details>
      </div>
    </section>
  </div>
</template>

<style scoped>
#archive-verification {margin-top:12px;font-size:13px;line-height:1.7;color:#415962}
#archive-integrity {border-radius:8px;padding:11px 13px;color:#8a520a;background:#fff7e8}
#archive-integrity[data-state=sealed] {background:#edf7f4;color:#1a655a}
#archive-integrity[data-state=damaged] {background:#fff0ef;color:#953131}
.summary {display:flex;flex-wrap:wrap;gap:5px 12px;align-items:center}
.summary b {font-size:14px}
.summary .el-button {margin-left:auto}
.digest {margin:4px 0;color:#536967;font-size:12px;overflow-wrap:anywhere}
.versions {margin:12px 0}
.notice {color:#915609;padding:5px 0}
details,#archive-payments {border-top:1px solid #e0eae8}
summary {padding:11px 0;font-weight:600;color:#12665a;cursor:pointer}
.original {display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:5px 0}
.original>div {flex:1 1 220px;min-width:0}
.original .el-button {margin-left:0}
#archive-page {position:relative;margin:8px 0 18px}
#archive-payments {padding-top:10px}
#archive-payments span {color:#5a717b}
.entry {padding:7px 0}
.entry+.entry {border-top:1px dashed #d6e0de}
.entry details {border-top:0}
.entry summary {padding:5px 0}
</style>

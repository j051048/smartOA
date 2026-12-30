<script setup lang="ts">
import { computed } from 'vue'
import { clearanceStatus, type FrozenReviews } from './archive-evidence'
import { decisions } from './finance-clearance'
import { groups, kinds, states } from './joint-review'
import { decisions as contractDecisions, levels } from './contract-review'
import { fields, type Field, formatValue } from './voucher'
import { localTime, type Claim } from './office'
import { approvalPath, formatAmount, quantityText } from './reimbursement'

const props = defineProps<{ claim: Claim; reviews: FrozenReviews }>()
const files = computed(()=>new Map(props.claim.attachments.map(a=>[a.id,a.name])))
const vouchers = computed(()=>props.reviews.review.documents.filter(doc=>
  doc.kind!=='unknown' || !props.reviews.contracts.documents.some(contract=>contract.id===doc.id)
).map(doc=>({
  doc, source:props.reviews.originals.find(f=>f.id===doc.id)?.voucher,
})))
const amount = (n:number|null)=>n==null ? '未识别' : '¥'+formatAmount(n)
const stageNames = (ids:number[])=>ids.map(i=>approvalPath[i-1]).join('、')
const docStates = {...states, skipped:'未识别，请核对原件'}
</script>

<template>
  <div class="archived-reviews">
    <div class="section">
      <b>财务处置与签收核验 <span class="source">{{ reviews.clearance.formal ? '正式制度' : '试点制度，核对记录可选' }}</span></b>
      <div v-if="reviews.clearance.waiting" class="warning">归档时仍有材料等待识别。</div>
      <div v-if="!reviews.clearance.history.length" class="source">本版没有人工处置记录</div>
      <div v-for="(row,i) in reviews.clearance.history" :key="i" class="entry">
        <b>{{ row.item.title }} · {{ decisions[row.decision] }}</b>
        <div>{{ row.actor }} · {{ localTime(row.createdAt) }} · 风险规则 V{{ row.riskVersion }}</div>
        <div>{{ row.note }}</div>
      </div>
      <details v-for="item in reviews.clearance.items" :key="item.key">
        <summary>{{ item.title }} · {{ item.messages.length }} 条
          <span :class="item.level==='info' ? 'source' : !reviews.clearedKeys.includes(item.key) && reviews.clearance.formal ? 'warning' : ''">
            {{ clearanceStatus(item,reviews) }}
          </span>
        </summary>
        <ul><li v-for="(message,i) in item.messages" :key="i">{{ message }}</li></ul>
      </details>
    </div>
    <div v-for="doc in reviews.contracts.documents" :key="doc.id" class="section">
      <b>合同复核 · {{ files.get(doc.id) }} <span class="source">{{ states[doc.state] }}</span></b>
      <div v-if="doc.review">{{ doc.review.reviewer }} · {{ localTime(doc.review.reviewedAt) }} · {{ doc.review.summary }}</div>
      <div v-else class="source">未记录人工复核结论</div>
      <details v-if="doc.analysis?.findings.length">
        <summary>合同风险及逐项复核 · {{ doc.analysis.findings.length }} 项</summary>
        <div v-for="finding in doc.analysis.findings" :key="finding.code" class="entry">
          <b>{{ finding.title }} · {{ levels[finding.level] }}</b>　{{ finding.reason }}
          <div v-for="choice in doc.review?.decisions.filter(c=>c.code===finding.code && c.decision)" :key="choice.code">
            {{ choice.decision && contractDecisions[choice.decision] }}　{{ choice.note }}
          </div>
        </div>
      </details>
    </div>
    <div class="section">
      <b>材料联合审核 <span class="source">{{ reviews.joint.status==='ready' ? '已完成核验' : states[reviews.joint.status] }}</span></b>
      <div v-for="note in reviews.joint.history" :key="note.id" class="entry">
        {{ reviews.confirmedNoteIds.includes(note.id) ? '本次确认' : '历史意见' }} · {{ note.actor }} · {{ localTime(note.createdAt) }}
        <div>{{ note.note }}</div>
      </div>
      <details v-if="reviews.joint.findings.length">
        <summary>联合核验提示 · {{ reviews.joint.findings.length }} 条</summary>
        <ul><li v-for="(issue,i) in reviews.joint.findings" :key="i">{{ groups[issue.group] }} · {{ issue.message }}</li></ul>
      </details>
    </div>
    <div class="section">
      <b>票据识别与修正</b>
      <div>发票 {{ amount(reviews.review.invoiceTotalCents) }}　签收 {{ amount(reviews.review.receiptTotalCents) }}</div>
      <details v-if="reviews.review.issues.length">
        <summary>票据核验提示 · {{ reviews.review.issues.length }} 条</summary>
        <ul><li v-for="(issue,i) in reviews.review.issues" :key="i">{{ issue.message }}</li></ul>
      </details>
      <details v-for="{doc:d,source} in vouchers" :key="d.id">
        <summary>{{ files.get(d.id) }} · {{ kinds[d.kind] }} · {{ docStates[d.state] }}</summary>
        <template v-if="d.state==='ready'">
          <div>{{ d.number || '编号未识别' }} · {{ d.date || '日期未识别' }} · {{ amount(d.totalCents) }}</div>
          <div v-if="d.buyer || d.seller">{{ d.buyer || '购买方未识别' }} 购自 {{ d.seller || '销售方未识别' }}</div>
          <details v-if="d.lines.length">
            <summary>归档明细 · {{ d.lines.length }} 行</summary>
            <div v-for="(line,i) in d.lines" :key="i">{{ i+1 }}. {{ line.name }} · 数量 {{ line.quantity ?? '—' }} · 单价 {{ line.unitPrice ?? '—' }} · 行金额 {{ amount(line.amountCents) }}</div>
          </details>
        </template>
        <details v-if="source?.result">
          <summary>原始 OCR · 人工修正前</summary>
          <div>{{ source.engineVersion }} · {{ source.result.number || '编号未识别' }} · {{ source.result.date || '日期未识别' }} · {{ amount(source.result.totalCents) }}</div>
          <div v-if="source.result.buyer || source.result.seller">{{ source.result.buyer || '购买方未识别' }} 购自 {{ source.result.seller || '销售方未识别' }}</div>
          <div v-for="(e,i) in source.result.evidence" :key="i" class="source">第 {{ e.page }} 页 · {{ e.field }} · {{ e.text }}</div>
          <div v-for="(line,i) in source.result.lines" :key="i" class="source">第 {{ line.page }} 页 · 明细 {{ i+1 }} · {{ line.evidence }}</div>
        </details>
      </details>
      <div v-for="edit in reviews.review.history" :key="edit.version" class="entry">
        <b>{{ files.get(edit.attachmentId) }} · 修正 V{{ edit.version }}</b>
        <div>{{ edit.actor }} · {{ localTime(edit.createdAt) }} · {{ edit.reason }}</div>
        <div v-for="(delta,i) in edit.changes" :key="i">
          <span v-if="delta.lineIndex!=null">第 {{ delta.lineIndex+1 }} 行 </span>
          {{ fields[delta.field as Field] || delta.field }}　{{ formatValue(delta.field,delta.before) }} → {{ formatValue(delta.field,delta.after) }}
        </div>
      </div>
    </div>
    <details class="section">
      <summary>审批岗位与材料要求</summary>
      <div>审批顺序　{{ stageNames(reviews.flow.stages) }}</div>
      <div v-if="reviews.flow.requiredStages.length">必经岗位　{{ stageNames(reviews.flow.requiredStages) }}</div>
      <div v-if="reviews.flow.coStages.length">会签岗位　{{ stageNames(reviews.flow.coStages) }}</div>
      <div v-for="req in reviews.band.requirements" :key="req.code">{{ req.label }} · {{ quantityText(req) }}</div>
    </details>
  </div>
</template>

<style scoped>
.archived-reviews {padding-left:12px;border-left:2px solid #cae6de}
.section {padding:8px 0}
.section+.section {border-top:1px dashed #dce8e7}
.section>b {display:block;color:#183f48;margin-bottom:4px;font-size:14px}
.section>b span,summary span {font-size:13px;margin-left:10px;font-weight:400}
.entry {padding:6px 0}
.entry+.entry {border-top:1px dashed #dce8e7}
.warning {color:#975800}
.source {color:#566d74}
summary {cursor:pointer;color:#12665a;padding:4px 0}
ul {margin:0 0 8px;padding-left:22px}
li+li {margin-top:3px}
details details {padding-left:14px}
</style>

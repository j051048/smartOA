<script setup lang="ts">
import { computed } from 'vue'
import { ElButton, ElMessage } from 'element-plus'
import { downloadAttachment, downloadBankReceipt, errorText } from './api'
import type { Sealed } from './archive-evidence'
import { localTime } from './office'
import { formatAmount } from './reimbursement'
import { itemStates } from './payments'
import { decisions } from './finance-clearance'
import { travelStates } from '../../shared/travel'
import { moneyLabel, yuan } from './travel'

const props=defineProps<{ data:Sealed; print?:boolean }>()
const trip=computed(()=>props.data.travel)
const purchase=computed(()=>props.data.purchase)
const labels={...moneyLabel,offset:'抵扣借款'}
async function download(file:{id:number;name:string},bank=false) {
  try { await (bank?downloadBankReceipt:downloadAttachment)(file.id,file.name) }
  catch(err){ ElMessage.error(errorText(err)) }
}
</script>

<template>
  <section :id="print ? undefined : 'archive-payments'" class="settlement">
    <b>归档后关联记录</b>　<span>截至 {{ data.asOf }}</span>
    <details :open="print" v-if="data.followups">
      <summary>归档后跟进 · {{ data.followups }} 条</summary>
      <div v-for="(row,index) in data.followupDetails" :key="index" class="entry">
        <b>{{ row.title }} · {{ decisions[row.decision] || row.decision }}</b>　{{ row.actor }} · {{ row.createdAt }}
        <div>{{ row.note }}</div>
      </div>
    </details>
    <div v-if="trip" class="entry">
      <b>差旅结算 · {{ trip.no }} · {{ travelStates[trip.state] }}</b>
      <div>预借 {{ yuan(trip.advanceCents) }}　抵扣 {{ yuan(trip.offsetCents) }}　应补付 {{ yuan(trip.supplementCents) }}　应归还 {{ yuan(trip.refundCents) }}</div>
      <div>已确认净付 {{ yuan(trip.netPaidCents) }}</div>
      <details :open="print">
        <summary>收付记录与借款冲销凭证</summary>
        <div v-if="!trip.proof">流水及回单仅原业务授权人员可见。</div>
        <div v-for="m in trip.money" :key="m.kind" class="entry">
          <b>{{ labels[m.kind] }} {{ yuan(m.amountCents) }}</b> · {{ m.state==='confirmed'?'已确认':'待确认' }} · {{ m.date }} · {{ m.actor }}
          <div v-if="m.file">
            流水 {{ m.reference }}　
            <span v-if="print">{{ m.file.name }}</span>
            <ElButton v-else link type="primary" @click="download(m.file)">{{ m.file.name }}</ElButton>
            <div class="digest">SHA-256　{{ m.file.sha256 }}</div>
          </div>
        </div>
        <div v-for="v in trip.entries" :key="v.no" class="entry">
          <b>{{ labels[v.kind] }} · {{ v.no }}</b>　{{ yuan(v.amountCents) }} · {{ v.date }} · {{ v.actor }}
          <div>借方 {{ v.debit }} · 贷方 {{ v.credit }}</div>
        </div>
      </details>
    </div>
    <div v-if="purchase" class="entry">
      <b>采购核销 · {{ purchase.no }}</b>
      <div>蓝票 {{ purchase.invoiceNo }} · 原额 {{ yuan(purchase.grossCents) }} · 原票余额 {{ yuan(purchase.remainingBlueCents) }}</div>
      <details :open="print">
        <summary>批次分摊 · 红冲及换票 {{ purchase.credits.length }} 笔</summary>
        <div v-for="a in purchase.allocations" :key="a.batchNo">{{ a.batchNo }}　分摊 {{ yuan(a.amountCents) }}　核销 {{ yuan(a.appliedCents) }}</div>
        <div v-if="!purchase.proof">红票、换票及审核意见仅原业务授权人员可见。</div>
        <div v-for="c in purchase.credits" :key="c.id" class="entry">
          <b>{{ c.exchange?'等额换票':'红字冲销' }} {{ yuan(c.amountCents) }}</b> · {{ c.reviewer }} · {{ localTime(c.reviewedAt) }}
          <div v-if="c.opinion">{{ c.opinion }}</div>
          <div v-for="a in c.parts" :key="a.batchNo">{{ a.batchNo }}　{{ yuan(a.amountCents) }}</div>
          <template v-for="(file,i) in [c.red,c.replacement]" :key="i">
            <div v-if="file">
              {{ i?'换开蓝票':'红字发票' }} {{ i?c.replacementNo:c.redNo }}　
              <span v-if="print">{{ file.name }}</span>
              <ElButton v-else link type="primary" @click="download(file)">{{ file.name }}</ElButton>
              <div class="digest">SHA-256　{{ file.sha256 }}</div>
            </div>
          </template>
        </div>
      </details>
    </div>
    <div v-if="!data.payments.length && !trip">暂无付款批次及会计凭证</div>
    <div v-for="p in data.payments" :key="p.itemId" class="entry">
      <div><b>{{ p.batchNo }} · {{ itemStates[p.state] }}</b>　¥{{ formatAmount(p.amountCents) }}</div>
      <div v-if="p.paidOn || p.hasReceipt">{{ p.paidOn }}　{{ p.hasReceipt ? '已关联银行回单' : '未关联银行回单' }}</div>
      <div v-if="p.reverseOn" class="notice">冲正日期 {{ p.reverseOn }}　{{ p.reverseReason }}</div>
      <div v-for="v in p.vouchers" :key="v.voucherNo" :class="{notice:v.direction===-1}">
        {{ v.direction===-1 ? '红冲凭证' : '会计凭证' }} {{ v.voucherNo }}　{{ v.entryDate }}　{{ v.direction===-1 ? '−' : '' }}¥{{ formatAmount(Math.abs(v.amountCents)) }}
      </div>
      <details :open="print">
        <summary>付款与凭证明细</summary>
        <div>出纳 {{ p.cashier }}　审批人 {{ p.approver || '—' }}</div>
        <div v-if="p.bankRef">付款流水 {{ p.bankRef }}</div>
        <div v-if="p.reverseRef">冲正流水 {{ p.reverseRef }}</div>
        <div v-if="p.hasReceipt"><span v-if="print">{{ p.receiptName }}</span>
          <ElButton v-else link type="primary" @click="download({id:p.itemId,name:p.receiptName},true)">{{ p.receiptName }}</ElButton><div class="digest">SHA-256　<code>{{ p.receiptSha256 }}</code></div></div>
        <div v-for="v in p.vouchers" :key="v.voucherNo" class="entry">
          <b>{{ v.voucherNo }}</b><span v-if="v.originalNo">　原凭证 {{ v.originalNo }}</span>
          <div>借方 {{ v.debitCode }} · 贷方 {{ v.creditCode }} · {{ v.actorName }}</div>
          <div>{{ v.summary }}</div>
        </div>
        <div v-for="(e,i) in p.events" :key="'event'+i" class="entry">
          {{ localTime(e.createdAt) }} · {{ e.actorName }} · {{ e.action }}　{{ e.note }}
        </div>
      </details>
    </div>
  </section>
</template>

<style scoped>
.settlement {border-top:1px solid #e0eae8;padding-top:10px}
.settlement span {color:#5a717b}
.entry {padding:7px 0}
.entry+.entry {border-top:1px dashed #d6e0de}
.entry .entry {break-inside:avoid}
summary {padding:5px 0;font-weight:600;color:#12665a;cursor:pointer}
.notice {color:#915609;padding:5px 0}
.digest {margin:4px 0;color:#536967;font-size:12px;overflow-wrap:anywhere}
.settlement :deep(.el-button) {max-width:100%;white-space:normal;text-align:left;height:auto}
.settlement :deep(.el-button span) {min-width:0;overflow-wrap:anywhere}
@media print {summary{display:block} .digest{font-size:8pt}}
</style>

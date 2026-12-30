<script setup lang="ts">
import type { PurchaseCredit, PurchaseDetail } from '../../shared/purchases'
import { creditStates, allocated } from './purchases'
import { formatAmount } from './reimbursement'
import { localTime } from './office'
import PurchaseReview from './PurchaseReview.vue'
defineProps<{credit:PurchaseCredit;detail:PurchaseDetail}>()
</script>

<template>
  <div class="credit" :data-credit-id="credit.id">
    <div class="inline"><b>红票 {{credit.invoiceNo}}</b><span class="tag">{{creditStates[credit.state]}}</span><strong>−¥ {{formatAmount(credit.amountCents)}}</strong></div>
    <p>{{localTime(credit.createdAt)}} · {{allocated(detail,credit.allocations)}}</p>
    <p v-if="credit.note">申请说明　{{credit.note}}</p>
    <p v-if="credit.opinion">财务意见　{{credit.opinion}}</p>
    <PurchaseReview v-if="credit.file" :file="credit.file" :review="credit.review"/>
    <p v-if="credit.replacementNo">换开蓝票 {{credit.replacementNo}} · ¥ {{formatAmount(credit.amountCents)}}</p>
    <PurchaseReview v-if="credit.replacementFile" :file="credit.replacementFile" :review="credit.replacementReview"/>
    <slot/>
  </div>
</template>
<style scoped>
.credit { background:#fff6f0; padding:14px; border-radius:12px; font-size:14px; margin-top:10px; }
.credit strong { color:#9e4328; margin-left:auto; }
.inline { display:flex; align-items:center; flex-wrap:wrap; gap:10px; }
p { margin-top:6px; font-size:13px; line-height:1.65; }
</style>

<script setup lang="ts">
import { computed,ref } from 'vue'
import { periodReviews } from '../../shared/activity'
import type { Workbench } from './desk'
import { formatAmount } from './reimbursement'
import ActivityTrend from './ActivityTrend.vue'
import DeskNumber from './DeskNumber.vue'

const props=defineProps<{data:Workbench; finance:boolean; leader:boolean}>()
defineEmits<{review:[]; inspect:[id:number]}>()
// Match the actual stage for people who hold several roles. A click only opens the fresh review.
const queue=computed(()=>{
  const pending=props.data.pending.filter(row=>row.canDecide)
  const finance=pending.filter(row=>row.stage===2)
  const leadership=pending.filter(row=>row.stage>=3)
  const first=finance.reduce((oldest,r)=>oldest.createdAt<=r.createdAt?oldest:r,finance[0])
  const highest=leadership.reduce((largest,r)=>largest.amountCents>=r.amountCents?largest:r,leadership[0])
  return {first,highest,units:props.data.claimTotals?.units ?? new Set(leadership.map(row=>row.unitName)).size}
})
const period=ref<'week'|'month'>('week')
const stats=computed(()=>periodReviews(props.data.today,props.data.reviewDays??[],period.value))
const amount=computed(()=>props.data.claimTotals?.amountCents ?? props.data.pending.reduce((sum,r)=>sum+r.amountCents,0))
const title=computed(()=>props.finance && props.leader?'财务与领导审批':props.finance?'财务复核':props.leader?'领导审批':'部门审批')
</script>
<template>
  <section class="review-strip panel" aria-label="我的报账审批" id="review-overview">
    <header><h2>{{title}}</h2>
      <div><button :aria-pressed="period==='week'" @click="period='week'">本周</button>
      <button :aria-pressed="period==='month'" @click="period='month'">本月</button></div>
      <button class="action-link" @click="$emit('review')">集中办理 →</button>
    </header>
    <div class="figures">
      <div>当前待审<strong><DeskNumber :value="data.claimTotals?.pending ?? data.pending.length" /> 笔</strong></div>
      <div>待审金额（元）<strong>{{formatAmount(amount)}}</strong></div>
      <div>本人已办<strong><DeskNumber :value="stats.count" /> 次</strong></div>
      <div>其中退回<strong>{{stats.rejected}} 次</strong></div>
      <div>提交至办理平均用时<strong>{{stats.elapsed}}</strong></div>
    </div>
    <div class="priorities" v-if="queue.first || queue.highest">
      <button type="button" v-if="finance && queue.first" @click="$emit('inspect',queue.first.id)">
        <span>最早提交的待复核单</span><b>{{queue.first.title}}</b> ¥ {{formatAmount(queue.first.amountCents)}} ↗
      </button>
      <button type="button" v-if="leader && queue.highest" @click="$emit('inspect',queue.highest.id)">
        <span>涉及 {{queue.units}} 个部门 · 最高单笔</span><b>{{queue.highest.unitName}} · {{queue.highest.title}}</b> ¥ {{formatAmount(queue.highest.amountCents)}} ↗
      </button>
    </div>
    <details><summary>查看办理趋势</summary>
      <ActivityTrend title="报账审批记录" :labels="['已办','同意','退回']" :points="stats.points"
        note="按北京时间统计本人每次签署。用时从本版报账提交算起，包含前序环节等待时间。" />
    </details>
  </section>
</template>
<style scoped>
.priorities{margin-top:8px}
.priorities button{display:flex;gap:7px 14px;text-align:left;flex-wrap:wrap;align-items:center;border-radius:8px;background:#f2f8f6;width:100%;line-height:1.6;overflow-wrap:anywhere}
.priorities button+button{margin-top:6px}
.priorities span{color:#415f59}
.priorities b{margin-right:auto;font-weight:600}
.priorities button:hover b{text-decoration:underline}
.review-strip{min-width:0;padding:16px 20px}
header,.figures{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
header h2{font-size:16px;margin:0 auto 0 0}
header div{display:flex;gap:3px}
button,summary{color:var(--teal);font-size:13px;cursor:pointer;padding:6px 9px}
button[aria-pressed=true]{background:#e2f4ed;border-radius:7px;font-weight:600}
.figures{margin:10px 0 4px;color:#47615c;font-size:13px}
.figures>div{flex:1 1 130px}
.figures strong{display:block;margin-top:3px;color:#1b3236;font-size:19px;overflow-wrap:anywhere}
summary{width:fit-content;padding-left:0}
@media(max-width:600px){.review-strip{padding:12px}.figures strong{font-size:17px}}
</style>

<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Download, RefreshCw } from '@lucide/vue'
import { travelDays, travelStates, type TravelDetail } from '../../shared/travel'
import { downloadAttachment, downloadTravelEntries, errorText } from './api'
import { localTime } from './office'
import { yuan, moneyLabel } from './travel'

const props=defineProps<{item:TravelDetail;editing:boolean;today:string}>()
defineEmits<{refresh:[];claim:[id:number]}>()
const downloading=ref(false)
async function get(file?:{id:number;name:string}){
  if(downloading.value)return
  downloading.value=true
  try{
    if(file)await downloadAttachment(file.id,file.name)
    else if(props.item.canExport)await downloadTravelEntries(props.item.id)
  }catch(e){ElMessage.error(errorText(e))}
  finally{downloading.value=false}
}
</script>

<template>
  <section id="travel-detail" class="brief">
    <div class="inline">
      <strong>{{item.no}}</strong><span class="tag" :class="{amber:item.todo}">{{travelStates[item.state]}}</span>
      <button v-if="!editing" id="travel-reload" class="text-link" @click="$emit('refresh')"><RefreshCw :size="14"/>刷新</button>
    </div>
    <h2>{{item.origin}} → {{item.destination}}</h2>
    <p>{{item.person}} · {{item.unit}}　{{item.start}} 至 {{item.end}} · {{travelDays(item.start,item.end)}} 天</p>
    <p>{{item.reason}}</p>
    <p>{{item.budgetYear}} 年 · {{item.projectName}}（{{item.projectCode}}）</p>
    <div class="figures">
      <div>申请费用<b>{{yuan(item.amountCents)}}</b></div>
      <div>预算预占<b>{{yuan(item.heldCents)}}</b></div>
      <div>{{item.paidCents?'已付借款':'申请借款'}}<b>{{yuan(item.paidCents||item.advanceCents)}}</b></div>
    </div>
    <div class="figures" v-if="item.claimCents||item.refundCents">
      <div>报销金额<b>{{yuan(item.claimCents)}}</b></div>
      <div>借款抵扣<b>{{yuan(item.offsetCents)}}</b></div>
      <div v-if="item.returnedCents">已确认归还<b>{{yuan(item.returnedCents)}}</b></div>
      <div v-else-if="item.refundCents">需归还<b>{{yuan(item.refundCents)}}</b></div>
      <div v-else-if="item.archiveNo">补付金额<b>{{yuan(item.supplementCents)}}</b></div>
      <div v-else>差额<b>待终审</b></div>
    </div>
    <p v-if="item.warning" class="warn">申请时预算使用率已达到预警线。</p>
    <p v-if="item.mine&&item.state==='active'&&item.end>today" class="hint">到 {{item.end}} 返程后可从这里提交报销。</p>
    <button v-if="!editing&&item.claimId" class="text-link" @click="$emit('claim',item.claimId)">
      查看报账 {{item.claimNo}} {{item.archiveNo?' · '+item.archiveNo:''}} →
    </button>
  </section>
  <template v-if="!editing">
    <section class="box">
      <h3>适用标准 · 第 {{item.policy.version}} 版</h3>
      <p>住宿 {{yuan(item.policy.lodgingCents)}} / 晚　伙食 {{yuan(item.policy.mealCents)}} / 天　市内交通 {{yuan(item.policy.localCents)}} / 天</p>
      <p>最长 {{item.policy.maxDays}} 天 · 预借款比例上限 {{item.policy.advancePercent}}%</p>
      <p v-if="item.policy.note">{{item.policy.note}}</p>
      <p>部门负责人 {{item.head}} · 财务 {{item.finance}}<template v-if="item.advanceCents"> · 校领导 {{item.leader}}</template><template v-if="item.cashier"> · 出纳 {{item.cashier}}</template></p>
    </section>
    <section class="box" v-if="item.expense">
      <h3>实际行程与费用</h3>
      <div class="record" v-for="(l,i) in item.expense.legs" :key="i">
        <strong>{{l.from}} → {{l.to}}</strong><b>{{yuan(l.amountCents)}}</b><p>{{l.date}} · {{l.mode}}</p>
      </div>
      <p>住宿 {{yuan(item.expense.lodgingCents)}}　伙食 {{yuan(item.expense.mealCents)}}　市内交通 {{yuan(item.expense.localCents)}}</p>
    </section>
    <section class="box" id="travel-money" v-if="item.money.length">
      <h3>往来与银行回单</h3>
      <div class="record" v-for="(m,i) in item.money" :key="i">
        <strong>{{moneyLabel[m.kind]}} · {{m.confirmed?'已确认':'未确认'}}</strong>
        <b>{{yuan(m.amountCents)}}</b>
        <p>{{m.date}} · {{m.actor}} <template v-if="m.reference"> · {{m.reference}}</template></p>
        <button v-if="m.file" class="text-link" :disabled="downloading" @click="get(m.file)"><Download :size="15"/>{{m.file.name}}</button>
      </div>
    </section>
    <section class="box" id="travel-entries" v-if="item.entries.length">
      <div class="inline"><h3>会计凭证</h3>
        <button class="text-link" id="travel-export" v-if="item.canExport" :disabled="downloading" @click="get()">
          <Download :size="15"/>导出凭证
        </button>
      </div>
      <div class="record" v-for="e in item.entries" :key="e.no">
        <strong>{{e.summary}}</strong><b>{{yuan(e.amountCents)}}</b>
        <p>{{e.date}} · {{e.no}}</p><p>借 · {{e.debit}}　贷 · {{e.credit}}</p>
      </div>
    </section>
    <section class="box">
      <h3>办理记录</h3>
      <div class="record" v-for="(h,i) in item.history" :key="i">
        <strong>{{h.action}} · {{h.actor}}</strong><small>{{localTime(h.createdAt)}}</small><p>{{h.note}}</p>
      </div>
    </section>
  </template>
</template>

<style scoped>
.brief,.box{border:1px solid var(--line);padding:17px;border-radius:12px;display:grid;gap:10px;min-width:0}
.brief{background:linear-gradient(115deg,#eaf8f4,#f6fafc);border-color:#cfe9e2}
h2{font-size:20px;color:#16433e}
p{font-size:13px;line-height:1.55;color:#536c6f;white-space:pre-wrap}
.record{display:grid;grid-template-columns:minmax(0,1fr) auto;border-top:1px solid var(--line);padding-top:10px;gap:6px;font-size:13px}
.record p,.record button{grid-column:1/-1;text-align:left}
.record b{color:var(--teal);font-size:15px}
</style>

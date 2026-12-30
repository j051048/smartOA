<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ArrowRight, Boxes, RefreshCw, Search } from '@lucide/vue'
import type { StockBoard, StockMovement } from '../../shared/purchases'
import { createReadGuard } from './scoped-read'
import { errorText, request } from './api'
import { formatAmount } from './reimbursement'
import { stockMatches, quantityText as qty } from './purchases'
import StockHistory from './StockHistory.vue'

defineEmits<{open:[purchaseId:number,stockId:number,action?:'issue'|'count']}>()
const data=shallowRef<StockBoard>()
const busy=ref(false), failure=ref(''), query=ref(''), filter=ref(''), page=ref(1)
const guard=createReadGuard()
const movements=computed(()=>{
  const rows=new Map<number,StockMovement[]>()
  for(const m of data.value?.movements??[]){
    if(!rows.has(m.stockId))rows.set(m.stockId,[])
    rows.get(m.stockId)!.push(m)
  }
  return rows
})
const filtered=computed(()=>(data.value?.stocks??[]).filter(s=>{
  if(filter.value==='available'&&s.balanceMilli===0 || filter.value==='empty'&&s.balanceMilli>0 || filter.value==='mine'&&!s.canManage)return false
  const records=movements.value.get(s.id)??[]
  if(filter.value==='adjusted'&&!records.some(m=>m.action==='count'&&m.deltaMilli!==0))return false
  return stockMatches(s,query.value) || records.some(m=>(m.recipient+' '+m.actor).includes(query.value.trim()))
}))
const summary=computed(()=>{
  const stocks=filtered.value
  return { batches:new Set(stocks.map(s=>s.batchId)).size, available:stocks.filter(s=>s.balanceMilli>0).length,
    total:stocks.reduce((sum,s)=>sum+s.amountCents,0) }
})
const pages=computed(()=>Math.max(1,Math.ceil(filtered.value.length/12)))
const shown=computed(()=>filtered.value.slice((page.value-1)*12,page.value*12))
watch([filter,query],()=>page.value=1)
watch(pages,n=>page.value=Math.min(page.value,n))

async function refresh(silent=false){
  const ticket=guard.begin()
  busy.value=!silent
  failure.value=''
  try {
    const rows=await request<StockBoard>('purchases/stock',undefined,undefined,ticket.signal)
    if(guard.accepts(ticket))data.value=rows
  }catch(error){
    if(guard.accepts(ticket)){
      data.value=undefined
      failure.value=errorText(error)
    }
  }finally{if(guard.accepts(ticket))busy.value=false}
}
onMounted(()=>{void refresh()})
onScopeDispose(guard.cancel)
defineExpose({refresh})
</script>

<template>
  <div class="filters">
    <label class="search-box"><Search :size="16"/><input id="stock-search" v-model="query" type="search" maxlength="100"
      aria-label="检索库存" placeholder="品名、批号、供应商、采购单号或领用人"/></label>
    <select id="stock-filter" v-model="filter" aria-label="筛选库存">
      <option value="">全部物资</option><option value="mine">我可管理</option><option value="available">有库存</option>
      <option value="empty">零库存</option><option value="adjusted">发生过盘盈盘亏</option>
    </select>
    <button id="stock-refresh" class="text-link" :disabled="busy" @click="refresh()"><RefreshCw :size="15" :class="{spin:busy}"/>刷新</button>
  </div>
  <p v-if="failure" class="error result-placeholder" role="alert">{{failure}}</p>
  <p v-else-if="busy" class="result-placeholder">正在读取库存…</p>
  <div v-else-if="!filtered.length" class="empty">
    <span class="tool"><Boxes :size="24"/></span>
    <h3>{{data?.stocks.length?'没有匹配的物资':'暂无入库记录'}}</h3>
    <p>{{data?.stocks.length?'请调整搜索或筛选条件。':'批次验收后，由验收人员在采购详情中登记入库。'}}</p>
  </div>
  <template v-else>
    <div class="metrics">
      <div>入库批次<strong>{{summary.batches}}</strong></div>
      <div>物资明细<strong>{{filtered.length}}</strong></div>
      <div>有结存的明细<strong>{{summary.available}}</strong></div>
      <div>入库金额（元）<strong>{{formatAmount(summary.total)}}</strong></div>
    </div>
    <article class="ledger" v-for="s in shown" :key="s.id">
      <div>
        <button :data-stock-id="s.id" class="name" @click="$emit('open',s.purchaseId,s.id)">{{s.name}} {{s.spec}}</button>
        <small>{{s.batchNo}} · {{s.purchaseNo}}</small>
      </div>
      <div>{{s.hall||s.unitName}}<small>{{s.supplier}}</small></div>
      <div>入库 {{qty(s.quantityMilli)}} {{s.unit}}<small>¥ {{formatAmount(s.amountCents)}}</small></div>
      <div>领用 {{qty(s.issuedMilli)}} {{s.unit}}<small>盘点调整 {{s.adjustmentMilli>0?'+':''}}{{qty(s.adjustmentMilli)}} {{s.unit}}</small></div>
      <div class="balance" :class="{zero:!s.balanceMilli}"><small>当前库存</small><b>{{qty(s.balanceMilli)}} {{s.unit}}</b></div>
      <div class="manage">
        <button v-if="s.canManage" class="text-link" :id="'stock-count-'+s.id" @click="$emit('open',s.purchaseId,s.id,'count')">盘点</button>
        <button v-if="s.canManage" class="text-link" :id="'stock-issue-'+s.id" :disabled="s.balanceMilli===0" @click="$emit('open',s.purchaseId,s.id,'issue')">领用</button>
        <button v-else class="text-link" @click="$emit('open',s.purchaseId,s.id)">采购详情</button>
      </div>
      <StockHistory class="timeline" :movements="movements.get(s.id)??[]" :unit="s.unit"/>
    </article>
    <div v-if="pages>1" class="pager">
      <button class="icon-link" aria-label="上一页" :disabled="page===1" @click="page--"><ArrowLeft/></button>
      {{page}} / {{pages}}
      <button class="icon-link" aria-label="下一页" :disabled="page===pages" @click="page++"><ArrowRight/></button>
    </div>
  </template>
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.search-box { flex:1; max-width:420px; }
.metrics,.ledger { display:grid; font-variant-numeric:tabular-nums; gap:12px; padding:16px 24px; font-size:13px; overflow-wrap:anywhere; }
.metrics { background:#eff8f5; color:#46685f; margin:0 24px 16px; border-radius:12px; grid-template-columns:repeat(4,minmax(0,1fr)); }
.metrics strong { display:block; margin-top:5px; color:#154e42; font-size:19px; }
.ledger { align-items:center; border-top:1px solid var(--line); grid-template-columns:minmax(0,1.65fr) repeat(3,minmax(0,1fr)) minmax(0,.9fr) auto; }
.name { text-align:left; font-size:15px; font-weight:600; color:var(--teal); }
.name:hover { text-decoration:underline; }
.manage,.pager { display:flex; align-items:center; gap:14px; justify-content:flex-end; }
.manage button:disabled { opacity:.45; }
.pager { padding:10px 24px; }
.balance { color:var(--teal); font-size:15px; }
.balance small { margin:0 0 4px 0; }
.balance.zero { color:#935714; }
.timeline { grid-column:1/-1; margin:0; }
@media(max-width:950px) {
  .ledger,.metrics { grid-template-columns:repeat(2,minmax(0,1fr)); padding:14px; }
  .metrics { margin-inline:14px; }
  .search-box { flex-basis:100%; }
}
</style>

<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, ChevronRight, ClipboardCheck, Plus, RefreshCw, Search, ShoppingBasket, Soup, Boxes } from '@lucide/vue'
import type { PurchaseBoard } from '../../shared/purchases'
import { errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { localTime, type User } from './office'
import { formatAmount } from './reimbursement'
import { matches, purchaseStates } from './purchases'
import PurchaseDrawer from './PurchaseDrawer.vue'
import InventoryLedger from './InventoryLedger.vue'
import he from '../../miniapp/src/static/desk-he.png'

const props=defineProps<{user:User;mine:boolean;focusId?:number}>()
const emit=defineEmits<{opened:[];changed:[];claim:[id:number]}>()
const drawer=ref<InstanceType<typeof PurchaseDrawer>>()
const ledger=ref<InstanceType<typeof InventoryLedger>>()
const board=shallowRef<PurchaseBoard>()
const guard=createReadGuard()
const busy=ref(false),failure=ref('')
const query=ref(''),state=ref(''),page=ref(1)
const scope=ref<'all'|'todo'|'food'|'stock'>('all')
const hall=ref(0)
const all=computed(()=>(board.value?.rows ?? []).filter(r=>!props.mine||r.mine))
const tabs=computed(()=>[
  {key:'all',label:props.mine?'我的采购':'全部采购',icon:ShoppingBasket,count:all.value.length},
  {key:'todo',label:'待我办理',icon:ClipboardCheck,count:all.value.filter(r=>r.todo).length},
  {key:'food',label:'食堂批次对账',icon:Soup,count:all.value.filter(r=>r.hallId).length},
] as const)
const filtered=computed(()=>all.value.filter(r=>(scope.value==='food'?!!r.hallId&&(!hall.value||r.hallId===hall.value):scope.value==='all'||r.todo)
  && (!state.value||r.state===state.value) && matches(r,query.value)))
const pages=computed(()=>Math.max(1,Math.ceil(filtered.value.length/12)))
const rows=computed(()=>filtered.value.slice((page.value-1)*12,page.value*12))
watch([scope,hall,query,state],()=>{page.value=1})
watch(pages,n=>{page.value=Math.min(page.value,n)})
async function read(silent=false) {
  const ticket=guard.begin()
  busy.value=!silent
  failure.value=''
  try {
    const next=await request<PurchaseBoard>('purchases',undefined,undefined,ticket.signal)
    if (guard.accepts(ticket)) board.value=next
  } catch(e) {
    if (guard.accepts(ticket)) { board.value=undefined; failure.value=errorText(e) }
  } finally { if (guard.accepts(ticket)) busy.value=false }
}
function changed() { emit('changed'); void read(true); ledger.value?.refresh() }
function focus(id?:number) {
  if(id && drawer.value){ void drawer.value.show(id); emit('opened') }
}
function sync(){ if(!drawer.value?.open) { void read(true); ledger.value?.refresh(true) } }
watch(()=>props.focusId,focus)
onMounted(()=>{ void read(); focus(props.focusId) })
onScopeDispose(guard.cancel)
defineExpose({sync,canLeave:()=>drawer.value?.canLeave()??true})
</script>

<template>
  <header v-if="!mine" class="purchase-intro">
    <img v-if="scope==='food'" :src="he" alt="众小合" width="68" height="68" />
    <span v-else class="intro-icon"><component :is="scope==='stock'?Boxes:ShoppingBasket" :size="27"/></span>
    <div v-if="scope==='stock'">
      <h1>物资库存台账</h1>
      <p>按采购批次追踪物资。新批次从采购详情登记入库，已入库物资可直接办理领用和盘点。</p>
    </div>
    <div v-else>
      <h1>{{ scope==='food'?'食堂批次对账':'采购与对账' }}</h1>
      <p>{{ scope==='food'?'按食堂登记到货、核对签收批次与发票。报账归档后查看核销结果。':'按批验收入库，支持合票、分次开票和红字冲销。核对通过后可转报账。' }}</p>
    </div>
  </header>
  <section class="panel data-panel">
    <div class="panel-title">
      <div class="case-tabs">
        <button v-for="tab in tabs" :key="tab.key" :id="'purchase-tab-'+tab.key" :aria-pressed="scope===tab.key"
          @click="scope=tab.key; state=''; hall=0">
          <component :is="tab.icon" :size="16"/>{{tab.label}}<span>{{tab.count}}</span>
        </button>
        <button v-if="!mine" id="purchase-tab-stock" :aria-pressed="scope==='stock'" @click="scope='stock'">
          <Boxes :size="16"/>库存台账
        </button>
      </div>
      <ElButton v-if="board?.canApply" id="purchase-create" type="primary" @click="drawer?.show(undefined,hall)">
        <Plus :size="17"/>新建采购申请
      </ElButton>
    </div>
    <InventoryLedger v-if="scope==='stock'" ref="ledger" @open="(id,row,action)=>drawer?.showStock(id,row,action)"/>
    <template v-else>
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input id="purchase-search" v-model="query" type="search"
        maxlength="100" aria-label="搜索采购" placeholder="单号、供应商、部门或经费项目" /></label>
      <select v-if="scope==='food'" id="purchase-filter-hall" v-model="hall" aria-label="食堂">
        <option :value="0">全部食堂</option>
        <option v-for="h in board?.halls" :key="h.id" :value="h.id">{{ h.name }}</option>
      </select>
      <select id="purchase-status" v-model="state" aria-label="采购状态">
        <option value="">全部状态</option>
        <option v-for="(label,k) in purchaseStates" :key="k" :value="k">{{label}}</option>
      </select>
      <button id="purchase-refresh" class="text-link" :disabled="busy" @click="read();emit('changed')">
        <RefreshCw :size="15" :class="{spin:busy}"/>刷新
      </button>
    </div>
    <p v-if="failure" class="error result-placeholder" role="alert">{{failure}}</p>
    <p v-else-if="busy" class="result-placeholder">正在读取采购记录…</p>
    <div v-else-if="!rows.length" class="empty">
      <span class="tool"><ShoppingBasket :size="26"/></span>
      <h3>{{ all.length?'没有符合条件的采购申请':'暂无采购申请' }}</h3>
      <p>{{ all.length?'可调整搜索词或切换到全部采购。':board?.canApply?'新建申请并选择本年度经费项目，食材采购请指定食堂。':'需要你办理的采购单会显示在这里。' }}</p>
    </div>
    <div v-else>
      <button v-for="r in rows" :key="r.id" class="case-row" :data-purchase-id="r.id" @click="drawer?.show(r.id)">
        <span class="tool" :class="{food:!!r.hallId}"><component :is="r.hallId?Soup:ShoppingBasket" :size="19"/></span>
        <span class="summary"><strong>{{ r.title }}</strong><small>{{r.no}} · {{r.hall||'普通采购'}}</small></span>
        <span class="names">{{r.supplier}}<small>{{r.unit}} · {{r.person}}</small></span>
        <span class="price">¥ {{ formatAmount(r.amountCents) }}
          <small>{{ scope==='food'?'已验收 '+formatAmount(r.acceptedCents):r.projectName }}</small>
        </span>
        <span class="state">
          <span class="tag" :class="{amber:r.todo,rejected:r.state==='rejected',neutral:!r.todo && r.state!=='closed'}">
            {{r.task||purchaseStates[r.state]}}
          </span>
          <small>{{ r.spentCents?'已核销 ¥ '+formatAmount(r.spentCents):localTime(r.createdAt) }}</small>
        </span>
        <ChevronRight class="next" :size="17"/>
      </button>
      <div class="table-footer">
        <span>共 {{ filtered.length }} 笔</span>
        <div class="row-actions">
          <button class="icon-link" :disabled="page===1" aria-label="上一页" @click="page--"><ArrowLeft/></button>
          {{page}} / {{pages}}
          <button class="icon-link" :disabled="page===pages" aria-label="下一页" @click="page++"><ArrowRight/></button>
        </div>
      </div>
    </div>
    </template>
  </section>
  <PurchaseDrawer :board="board" ref="drawer" :user="user" @claim="emit('claim',$event)" @changed="changed"/>
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.purchase-intro { background:linear-gradient(112deg,#e0f6ef,#f3faee); border-radius:18px; display:flex; align-items:center; gap:18px; margin-bottom:18px; padding:22px 26px; color:#0d493e; }
.intro-icon { display:grid; place-items:center; background:white; border-radius:16px; min-width:58px; height:58px; color:var(--teal); }
.purchase-intro h1 { font-size:23px; }
.purchase-intro p { color:#426661; margin-top:7px; font-size:14px; line-height:1.6; }
.food { background:#dbf4e8; color:var(--teal); }
.price { max-width:168px; }
.filters .search-box { flex:1; max-width:400px; }
@media(min-width:811px){ .case-row { grid-template-columns:auto 1.5fr 1fr 1fr 1fr auto; } }
@media(max-width:810px){ .purchase-intro { padding:16px; gap:10px; } .intro-icon { display:none; } .filters .search-box { flex-basis:100%; } }
</style>

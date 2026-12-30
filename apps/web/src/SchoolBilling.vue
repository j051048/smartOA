<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ArrowRight, Download, Plus, ReceiptText, RefreshCw, SlidersHorizontal } from '@lucide/vue'
import { ElButton, ElMessage } from 'element-plus'
import { createReadGuard } from './scoped-read'
import { errorText, request } from './api'
import { localTime } from './office'
import { agentLabels, commercialPath, points, poolStatus, saveCsv, statementCsv, tabs, type Action, type BillingTab, type Board } from './school-billing'
import BillingEditor from './BillingEditor.vue'
import BillingUsage from './BillingUsage.vue'
import LicensePanel from './LicensePanel.vue'
import MonthlyStatement from './MonthlyStatement.vue'

const props=defineProps<{ initialTab?:BillingTab }>()
const emit=defineEmits<{changed:[]}>()
const tab=ref<BillingTab>(props.initialTab??'overview')
const board=shallowRef<Board>()
const month=ref(''), failure=ref(''),loading=ref(false)
const editor=ref<InstanceType<typeof BillingEditor>>()
const license=ref<InstanceType<typeof LicensePanel>>()
const frozen=ref<InstanceType<typeof MonthlyStatement>>()
const editing=ref<Action>()
const guard=createReadGuard()
const pool=computed(()=>board.value && poolStatus(board.value))
const current=computed(()=>board.value?.month===board.value?.currentMonth)
const totals=computed(()=>board.value?.totals)
const statement=computed(()=>{
  const b=board.value,t=b?.totals
  if(!b || !t)return []
  return [
    ['基础额度',b.base],[b.licensed?'充值追加':'模拟追加',b.extra],['已结算合计',t.settled],
    ['处理中预留',t.reserved],['预计可用',t.available],[b.licensed?'超额':'模拟超额',t.overage],
  ] as const
})

async function canLeave() { return await (editor.value?.canLeave() ?? license.value?.canLeave() ?? frozen.value?.canLeave() ?? true) }
async function changeTab(key:BillingTab) { if(!editing.value && key!==tab.value && await canLeave())tab.value=key }
async function refresh(value:string){ if(await canLeave())await load(value) }
function imported(){ void load(board.value?.currentMonth); emit('changed') }
// Keep the local receipt available until the administrator downloads it.
async function delivered(){
  const ticket=guard.begin()
  emit('changed')
  try{
    const next=await request<Board>(commercialPath,undefined,undefined,ticket.signal)
    if(guard.accepts(ticket)&&board.value?.month===next.month)board.value=next
  }catch(e){if(guard.accepts(ticket))ElMessage.warning(errorText(e)+' 请保存回执后刷新账单。')}
}
watch(()=>props.initialTab,key=>changeTab(key??'overview'))

async function load(selected='') {
  if(editing.value)return
  const ticket=guard.begin()
  failure.value=''
  loading.value=true
  board.value=undefined
  try {
    const path=commercialPath+(selected?'?month='+encodeURIComponent(selected):'')
    const b=await request<Board>(path,undefined,undefined,ticket.signal)
    if(!guard.accepts(ticket))return
    board.value=b
    month.value=b.month
  }catch(e){
    if(guard.accepts(ticket))failure.value=errorText(e)
  }finally{
    if(guard.accepts(ticket))loading.value=false
  }
}
async function selectMonth() {
  if(month.value && month.value>='2020-01' &&
    month.value<=(board.value?.currentMonth??'') && await canLeave())void load(month.value)
  else month.value=board.value?.month??''
}
function saved(b:Board){
  board.value=b
  editing.value=undefined
  failure.value=''
  emit('changed')
}
defineExpose({canLeave})
void load()
onScopeDispose(guard.cancel)
</script>

<template>
  <div class="billing" id="school-billing">
    <header class="panel top">
      <div class="row">
        <h1><ReceiptText :size="21"/>AI 用量与账单</h1>
        <span v-if="board" class="tag">{{ board.licensed?'正式授权':board.managed && !board.enabled?'未授权':'仅试算 · 不收费' }}</span>
        <div class="controls">
          <input type="month" v-model="month" id="billing-month" aria-label="账单月份" min="2020-01"
            :max="board?.currentMonth" :disabled="loading || !!editing || !board" @change="selectMonth"/>
          <button v-if="!current || failure" class="text-link" :disabled="loading" @click="refresh('')">回到本月</button>
          <button id="billing-refresh" class="text-link" :disabled="loading || !!editing" @click="refresh(month)">
            <RefreshCw :size="15" :class="{spin:loading}"/>刷新
          </button>
        </div>
      </div>
      <div class="tabs">
        <button v-for="(label,key) in tabs" :key="key" :id="'billing-'+key" :aria-pressed="tab===key"
          :disabled="!!editing" @click="changeTab(key)">{{ key==='overview' && !current?'月度概览':key==='orders'&&board?.managed?'额度记录':label }}</button>
      </div>
    </header>
    <p v-if="failure" role="alert" class="error">{{ failure }}</p>
    <p v-else-if="loading" role="status">正在读取学校账单…</p>
    <template v-if="board && pool && totals">
      <LicensePanel v-if="tab==='license'" ref="license" :month="board.month" @refresh="imported" @delivered="delivered"/>
      <section v-else-if="!board.enabled && board.managed" class="panel highlight">
        <div class="row"><h2>{{ board.month }} · 未配置套餐</h2><button class="text-link" @click="changeTab('license')">查看授权与充值</button></div>
        <p>请核对授权月份和套餐记录。首个授权月起，未续期将暂停付费服务，常规办公不受影响。</p>
      </section>
      <section v-else-if="!board.enabled" class="panel highlight">
        <div class="row">
          <h2>{{ board.month }} · 未启用试算</h2>
          <ElButton v-if="current" type="primary" id="billing-plan" @click="editing='plan'">设置本月试算</ElButton>
        </div>
        <p v-if="current">设置学校共享额度和模拟单价后，按实际业务结果试算。本月此前的调用不补记，下月需重新设置。</p>
        <p v-else>本月没有试算账本。历史月份只供查阅，不能补设额度。</p>
        <p>试算不会扣减学校经费，不改变个人积分和审批规则，也不会开启模型调用。</p>
      </section>
      <template v-else-if="tab==='overview' || tab==='orders'">
        <section class="panel highlight">
          <div class="row">
            <h2>学校共享积分 <small>V{{ board.version }}</small>
              <span class="tag amber" v-if="pool.alert">{{ pool.alert }}</span>
            </h2>
            <button class="text-link" v-if="board.managed && current" @click="changeTab('license')">查看授权与充值 <ArrowRight :size="14"/></button>
            <button class="text-link" v-else-if="tab==='overview' && current" id="billing-plan" @click="editing='plan'">
              <SlidersHorizontal :size="15"/>调整试算
            </button>
            <ElButton v-else-if="current" type="primary" id="billing-add" @click="editing='add'">
              <Plus :size="16"/>模拟追加
            </ElButton>
            <span class="tag" v-else>历史月份</span>
          </div>
          <div class="numbers">
            <div>总额度<b>{{ points(pool.total) }}</b></div>
            <div>已结算<b id="billing-settled">{{ points(totals.settled) }}</b></div>
            <div>处理中预留<b id="billing-reserved">{{ points(totals.reserved) }}</b></div>
            <div>预计可用<b id="billing-available" class="good">{{ points(totals.available) }}</b></div>
          </div>
          <div class="progress" role="progressbar" :aria-valuenow="pool.percent" aria-label="已结算及处理中预留占额度比例">
            <i :class="{warn:pool.alert}" :style="{width:pool.percent+'%'}"></i>
          </div>
          <div class="row">
            <p>基础 {{ points(board.base) }} 分 · 追加 {{ points(board.extra) }} 分 · 已占用 {{ pool.percent }}%</p>
            <p>{{board.licensed?'超额':'模拟超额'}} <strong id="billing-overage">{{ points(totals.overage) }}</strong> 分（含预留）</p>
          </div>
          <p v-if="board.licensed">学校余额不足时将暂停需要积分的服务。个人额度独立检查，常规办公不受影响。</p>
          <p v-else>仅模拟本月用量，超额不产生应收。个人积分规则继续生效。</p>
        </section>
      </template>
      <div v-if="tab==='overview' && (board.enabled || !board.managed)" class="split">
        <section class="panel block">
          <div class="row"><h2>消耗来源</h2><button class="action-link" @click="changeTab('usage')">查看明细 <ArrowRight :size="14"/></button></div>
          <div class="item"><span>按次 · 智能体</span><b>{{ points(totals.agentPoints) }} 分</b></div>
          <div class="item"><span>按 Token · 模型增强</span><b>{{ points(totals.modelPoints) }} 分</b></div>
          <div class="item"><span>输入 / 输出 Token</span><b>{{ points(totals.inputTokens) }} / {{ points(totals.outputTokens) }}</b></div>
          <p>同一请求号只结算一次。失败释放预留积分，自动预审不消耗学校积分。</p>
        </section>
        <section class="panel block">
          <div class="row"><h2>{{ board.licensed?'套餐单价':'模拟单价' }}</h2><button class="action-link" @click="changeTab('orders')">变更记录 <ArrowRight :size="14"/></button></div>
          <template v-if="board.enabled">
            <div class="item" v-for="(label,key) in agentLabels" :key="key"><span>{{ label }}</span><b>{{ points(board[key]) }} 分 / 次</b></div>
            <div class="item"><span>模型输入 / 输出</span><b>{{ points(board.inputPrice) }} / {{ points(board.outputPrice) }} 分 / 百万 Token</b></div>
          </template>
          <p v-else>启用后按服务类型设置每次积分和模型输入、输出单价。历史记录保留原价。</p>
        </section>
      </div>
      <BillingUsage v-else-if="tab==='usage' && board.enabled" :month="board.month" :licensed="board.licensed"/>
      <section v-else-if="tab==='orders' && board.enabled" class="panel block">
        <div class="row"><h2>额度与价格变更</h2><small>最近 50 条 · 仅当月生效</small></div>
        <details v-for="entry in board.history" :key="entry.version">
          <summary><b>V{{ entry.version }}　{{ entry.action==='add'?(board.licensed?'充值追加':'模拟追加'):'基础额度' }} {{ points(entry.amount) }} 分</b>
            <small>{{ entry.actor }} · {{ localTime(entry.createdAt) }}</small></summary>
          <p>原因　{{ entry.reason }}</p>
          <p v-if="entry.action==='plan'">模型每百万 Token 输入 {{ points(entry.inputPrice) }} 分，输出 {{ points(entry.outputPrice) }} 分。</p>
          <p v-if="entry.action==='plan'"><span v-for="(label,key) in agentLabels" :key="key">{{ label }} {{ entry[key] }} 分 / 次　</span></p>
        </details>
      </section>
      <section v-else-if="tab==='statement' && board.enabled" class="panel block">
        <div class="row">
          <h2>{{ board.month }} · {{board.licensed?'实时账目':'试算对账单'}}</h2>
          <button class="text-link" id="billing-export" @click="saveCsv('月度对账-'+board.month,statementCsv(board),board.licensed)"><Download :size="15"/>导出对账 CSV</button>
        </div>
        <p>按北京时间自然月统计，按业务受理时的单价结算。当前结果仅供核对，不作为收款凭据。</p>
        <div class="item" v-for="[label,value] in statement" :key="label"><span>{{ label }}</span><b>{{ points(value) }} 分</b></div>
        <div class="row">
          <p>共 {{ totals.calls }} 次 · 成功 {{ totals.success }} 次 · 处理中 {{ totals.running }} 次 · 已释放 {{ totals.released }} 次</p>
          <button class="action-link" @click="changeTab('usage')">核对明细 <ArrowRight :size="14"/></button>
        </div>
      </section>
      <MonthlyStatement v-if="tab==='statement' && board.enabled" ref="frozen" :board="board"/>
      <BillingEditor v-if="editing && !board.managed" ref="editor" :board="board" :action="editing" @saved="saved" @closed="editing=undefined"/>
    </template>
  </div>
</template>

<style scoped>
.billing{display:grid;gap:16px;grid-template-columns:minmax(0,1fr);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.top{padding:16px 22px 0}
.row,.tabs,.controls,.item,h1,.action-link{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.row,.item{justify-content:space-between}
h1{font-size:18px;color:#164844;letter-spacing:0}
h2{font-size:16px;flex-wrap:wrap}
small,p{font-size:13px;color:var(--muted);font-weight:400}
.controls{margin-left:auto}
.controls input{padding:6px 10px;border-radius:8px;color:#254840;border:1px solid #d6e1e5;min-width:0;width:156px}
.tabs{gap:0 24px}
.tabs button{padding:16px 2px 13px;border-bottom:3px solid transparent}
.tabs button[aria-pressed=true]{color:var(--teal);border-color:currentColor;font-weight:650}
.highlight,.block{padding:20px 24px}
.highlight{background:linear-gradient(110deg,#e0f4ec,#fbfffd);color:#184940}
.highlight p{color:#48675e;margin-top:8px}
.highlight .row:first-child{margin-bottom:12px}
.numbers{display:grid;gap:14px;grid-template-columns:repeat(4,minmax(0,1fr));margin:18px 0;color:#48675e;font-size:13px}
.numbers b{display:block;font-size:clamp(19px,1.65vw,25px);line-height:1.45;color:#163e37;margin-top:5px}
.numbers .good{color:var(--teal)}
.progress{height:8px;border-radius:8px;overflow:hidden;background:#cde5df}
.progress i{display:block;height:100%;background:#128575}
.progress .warn{background:#d18b38}
.amber{background:#fff2da;color:#904b11}
.split{display:grid;gap:16px;grid-template-columns:repeat(2,minmax(0,1fr))}
.block .row{min-height:34px}
.block p{margin:12px 0}
.item,details{border-top:1px solid var(--line);padding:12px 0}
.item{font-size:13px}
.item b{font-size:14px;color:#164844}
summary{cursor:pointer;color:var(--teal);line-height:1.8}
summary small{display:inline-block;margin-left:16px}
button:disabled{opacity:.55}
@media(max-width:920px){.split{grid-template-columns:minmax(0,1fr)}.numbers{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){
  .block,.highlight{padding:15px}.top{padding:13px 14px 0}.tabs{gap:0 12px;font-size:13px}
  .controls{margin-left:0}.billing{gap:12px}
}
@media(max-width:410px){.tabs{display:grid;grid-template-columns:1fr 1fr}}
</style>

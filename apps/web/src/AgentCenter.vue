<script setup lang="ts">
import { onScopeDispose, ref, shallowRef } from 'vue'
import { ArrowRight, FileCheck2, FileSearch, ReceiptText, RefreshCw, ScanLine, Sparkles } from '@lucide/vue'
import { request, errorText } from './api'
import { createReadGuard } from './scoped-read'
import { permissions, type User } from './office'
import type { AgentCenter, AgentInfo } from '../../shared/agents'
import AgentRunDrawer from './AgentRunDrawer.vue'
import AgentUsageView from './AgentUsageView.vue'
import AgentAdminView from './AgentAdminView.vue'
import helper from '../../miniapp/src/static/desk-ke.png'

const props = defineProps<{user:User}>()
const emit = defineEmits<{changed:[];service:[name:string]}>()
const access = permissions(props.user)
const tab = ref<'catalog'|'stats'|'policy'|'members'>(access.root?'stats':'catalog')
const board = shallowRef<AgentCenter>()
const guard = createReadGuard()
const loading = ref(false)
const failure = ref('')
const runner = ref<InstanceType<typeof AgentRunDrawer>>()
const admin = ref<InstanceType<typeof AgentAdminView>>()
const usage = ref<InstanceType<typeof AgentUsageView>>()
const icons = { guide:FileSearch, invoice:ScanLine, receipt:ReceiptText, contract:FileCheck2 }

async function load() {
  const ticket = guard.begin()
  loading.value = true
  try {
    const data = await request<AgentCenter>('agents',undefined,undefined,ticket.signal)
    if (guard.accepts(ticket)) { board.value=data; failure.value='' }
  } catch(e) {
    if (guard.accepts(ticket)) failure.value=errorText(e)
  } finally { if (guard.accepts(ticket)) loading.value=false }
}
function sync() {
  if (runner.value?.open || admin.value?.editing || loading.value) return
  void load()
  admin.value?.refresh()
  usage.value?.refresh()
}
function changed() { void load(); emit('changed'); usage.value?.refresh() }
function open(agent:AgentInfo) { if (!failure.value) runner.value?.start(agent) }
async function canLeave() {
  return (await runner.value?.canLeave() ?? true) && (await admin.value?.canLeave() ?? true)
}
defineExpose({sync,canLeave})
void load()
onScopeDispose(guard.cancel)
</script>

<template>
  <div id="agents" class="agents">
    <section v-if="board?.wallet" class="wallet">
      <div>
        <h1><Sparkles :size="20"/> {{ user.name }}的智能体积分</h1>
        <div class="points">
          <div>可用积分<b id="agent-balance">{{ board.wallet.balance }}</b></div>
          <div>月额度<b>{{ board.wallet.quota }}</b></div>
          <div>当月补发<b>{{ board.wallet.bonus }}</b></div>
          <div>当月净消耗<b>{{ board.wallet.charged-board.wallet.refunded }}</b></div>
        </div>
        <p>{{ board.wallet.month }} · 调用时扣分，失败自动退还。已退 {{ board.wallet.refunded }} 分。</p>
      </div>
      <img :src="helper" alt="众小科"/>
    </section>
    <div class="panel tabs">
      <h1 v-if="access.root"><Sparkles :size="20"/> 智能体中心</h1>
      <button v-if="!access.root" id="agent-catalog-tab" :aria-pressed="tab==='catalog'" @click="tab='catalog'">我的智能体</button>
      <button id="agent-stats-tab" :aria-pressed="tab==='stats'" @click="tab='stats'">{{ board?.canReport || access.root ? '用量统计':'调用记录' }}</button>
      <template v-if="board?.canManage">
        <button id="agent-policy-tab" :aria-pressed="tab==='policy'" @click="tab='policy'">额度与定价</button>
        <button id="agent-members-tab" :aria-pressed="tab==='members'" @click="tab='members'">成员积分</button>
      </template>
      <button id="agent-refresh" class="text-link" :disabled="loading || admin?.editing" @click="sync"><RefreshCw :size="15" :class="{spin:loading}"/>刷新</button>
    </div>
    <p v-if="access.root">此处管理个人积分与智能体调用限额。<button class="text-link" @click="emit('service','billing')">查看学校积分与授权</button></p>
    <p v-if="failure" class="error" role="alert">{{ failure }}</p>
    <p v-else-if="!board" class="empty">正在读取智能体…</p>
    <template v-if="board">
      <template v-if="tab==='catalog' && board.wallet">
        <section class="catalog">
          <article v-for="a in board.agents.filter(a=>a.allowed)" :key="a.code" class="panel">
            <div><span :class="a.code"><component :is="icons[a.code]" :size="23"/></span><small>{{ a.price }} 分 / 次</small></div>
            <h2>{{ a.name }}</h2>
            <p>{{ a.description }}</p>
            <button :id="'agent-run-'+a.code" :disabled="!a.enabled || !!failure || a.price>board.wallet.balance" @click="open(a)">
              {{ !a.enabled ? '暂停服务' : a.price>board.wallet.balance ? '积分不足' : '开始使用' }}<ArrowRight :size="16"/>
            </button>
          </article>
        </section>
        <aside class="panel free">
          <div>
            <h2>日常办理</h2>
            <p>仅在智能体中心确认调用时计费。手工填写、表单内一句话填单和材料自动预审均免费。</p>
          </div>
          <template v-if="access.teacher">
            <button class="text-link" @click="emit('service','claim')">经费报账<ArrowRight :size="16" /></button>
            <button class="text-link" @click="emit('service','scan')">发票扫描<ArrowRight :size="16" /></button>
          </template>
          <button v-else class="text-link" @click="emit('service','home')">回到工作台<ArrowRight :size="16" /></button>
        </aside>
      </template>
      <AgentUsageView v-else-if="tab==='stats'" ref="usage" :user-id="user.id" :center="board" @show="runner?.show($event)"/>
      <AgentAdminView v-else-if="board.canManage" ref="admin" :members="tab==='members'" @changed="changed"/>
      <AgentRunDrawer v-if="board.wallet" ref="runner" :user-id="user.id" :wallet="board.wallet" @changed="changed"/>
    </template>
  </div>
</template>

<style scoped>
.agents { display:grid; gap:18px; min-width:0; grid-template-columns:minmax(0,1fr); }
.wallet { position:relative; display:flex; align-items:center; padding:24px 28px; color:white; border-radius:16px;
  background:radial-gradient(ellipse 95% 180% at 100% 205%,#2d9382 68%,#1c8072 68.3%,#1c8072 78%,transparent 78.3%),linear-gradient(105deg,#004942,#007d6d); }
.wallet h1,.tabs h1 { display:flex; align-items:center; gap:9px; font-size:18px; overflow-wrap:anywhere; letter-spacing:0; }
.wallet img { margin-left:auto; width:130px; height:130px; object-fit:contain; }
.wallet p { color:#e4f6ee; font-size:13px; margin-top:13px; }
.points { display:flex; gap:clamp(18px,4vw,64px); margin-top:18px; font-size:13px; }
.points b { font-size:26px; display:block; margin-top:5px; font-variant-numeric:tabular-nums; }
.tabs,.free { display:flex; align-items:center; gap:22px; padding:0 22px; flex-wrap:wrap; }
.tabs { row-gap:0; }
.tabs h1 { color:#164844; margin-right:12px; }
.tabs button[aria-pressed] { padding:17px 2px; border-bottom:3px solid transparent; }
.tabs button[aria-pressed=true] { color:var(--teal); border-bottom-color:currentColor; font-weight:650; }
.tabs .text-link { margin-left:auto; }
.catalog { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(225px,100%),1fr)); gap:14px; }
article { padding:19px; display:flex; flex-direction:column; gap:14px; }
article div, article span { display:flex; align-items:center; justify-content:space-between; }
article span { background:#def1e9; color:var(--teal); padding:12px; border-radius:13px; }
article .invoice { background:#e6f4ff; color:#0077b8; }
article .receipt { background:#fff0dd; color:#b15a03; }
article .contract { background:#f0eaff; color:#7550c9; }
article small { color:#185aa7; background:#eef5ff; padding:5px 9px; border-radius:7px; font-size:13px; }
article p,.free p { font-size:13px; line-height:1.7; }
article button { display:flex; justify-content:center; gap:7px; align-items:center; border-radius:9px; background:#edf6f3; color:var(--teal); font-weight:600; margin-top:auto; padding:11px; }
article button:enabled:hover { background:var(--teal); color:#fff; }
article:only-child { max-width:520px; }
.free { padding-block:19px; }
.free div { margin-right:auto; }
.free p { margin-top:6px; }
@media(max-width:720px) {
  .wallet { padding:18px; }
  .wallet img { display:none; }
  .points { flex-wrap:wrap; gap:12px 20px; }
  .points b { font-size:22px; }
  .tabs,.free { padding-inline:14px; gap:0 14px; }
  .tabs h1 { width:100%; padding-top:12px; }
  .free div { margin-bottom:10px; }
}
</style>

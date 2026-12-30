<script setup lang="ts">
import { computed, defineAsyncComponent, onScopeDispose, ref, shallowRef } from 'vue'
import { Cpu, RefreshCw, ShieldCheck } from '@lucide/vue'
import { errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { budgetState, money, yuan, type Config } from './model-center'
import ModelSettings from './ModelSettings.vue'
import ModelReport from './ModelReport.vue'

const QualityCenter = defineAsyncComponent(() => import('./QualityCenter.vue'))
const tabs = { overview: '运营概览', settings: '供应商与路由', logs: '调用日志', quality: '质量评测' }
const schoolTabs = { ...tabs, settings: '场景开关', quality: '纠错样本' }
const tab = ref<keyof typeof tabs>('overview')
const settings = ref<InstanceType<typeof ModelSettings>>()
const report = ref<InstanceType<typeof ModelReport>>()
const quality = ref<InstanceType<typeof QualityCenter>>()
const initialRun = ref<number>()
const busy = computed(() => !!settings.value?.busy || !!quality.value?.busy)
const config = shallowRef<Config>()
const guard = createReadGuard()
const loading = ref(false), failure = ref('')
const budget = computed(() => config.value && budgetState(config.value))
const active = computed(() => {
  const c = config.value
  if (!c?.enabled || budget.value?.stopped || (c.companyManaged && !c.licensed)) return 0
  return c.routes.filter(r => r.enabled && r.permitted && c.providers.some(p => p.slot === r.slot && p.enabled &&
    c.slots.some(s => s.code === r.slot && s.configured && s.models.includes(p.model)))).length
})

async function canLeave() { return !busy.value && (await settings.value?.canLeave() ?? true) }
async function show(key: keyof typeof tabs) {
  if (key !== tab.value && await canLeave()) {
    initialRun.value = undefined
    tab.value = key
  }
}
function evaluation(id:number) {
  initialRun.value = id
  tab.value = 'quality'
}
async function load() {
  const ticket = guard.begin()
  loading.value = true
  failure.value = ''
  try {
    const data = await request<Config>('admin/models', undefined, undefined, ticket.signal)
    if (guard.accepts(ticket)) config.value = data
  } catch (e) {
    if (guard.accepts(ticket)) failure.value = errorText(e)
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
function refresh() {
  if (settings.value?.dirty || busy.value || loading.value) return
  void load()
  report.value?.refresh()
  quality.value?.refresh()
}
defineExpose({ canLeave })
void load()
onScopeDispose(guard.cancel)
</script>

<template>
  <div id="model-center" class="models">
    <header class="panel tabs">
      <h1><Cpu :size="20"/> {{ config?.companyManaged ? 'AI 审核服务' : 'AI 模型管理' }}</h1>
      <button v-for="(label,key) in (!config || config.companyManaged ? schoolTabs : tabs)" :id="'models-'+key" :key="key" :aria-pressed="tab===key"
        :disabled="busy" @click="show(key)">{{ label }}</button>
      <button id="model-refresh" class="text-link" :disabled="loading || settings?.dirty || busy" @click="refresh">
        <RefreshCw :size="15" :class="{spin:loading}"/>刷新
      </button>
    </header>
    <p v-if="failure" class="error" role="alert">{{ failure }}{{ config ? ' 当前显示上次读取的配置。' : '' }}</p>
    <p v-else-if="!config" role="status">正在读取模型配置…</p>
    <template v-if="config && budget">
      <section v-if="tab==='overview' || tab==='settings'" class="panel school" id="model-school">
        <div>
          <h2><ShieldCheck :size="18"/>全校模型服务</h2>
          <div class="summary">
            <strong :class="{ quiet: !active }">{{ !config.enabled ? '部署未开启' : !active ? '仅本地规则' : active + ' / ' + config.routes.length + ' 个场景启用' }}</strong>
            <small>配置 V{{ config.version }}</small>
          </div>
          <p>停用或调用异常时保留本地规则和人工复核。</p>
        </div>
        <div v-if="config.companyManaged">
          <div class="summary">
            <h3>中合众 AI 服务 · {{ config.month }}</h3>
            <b :class="{warn:!config.slots[0]?.configured}">{{ config.slots[0]?.configured?'密钥已配置':'待配置服务' }}</b>
            <button v-if="tab==='overview'" class="action-link" @click="show('settings')">调整场景</button>
          </div>
          <p v-if="!config.licensed" class="warn">本月尚未授权，请从「AI 用量与账单 → 授权与充值」导入套餐。</p>
          <p v-if="!config.slots[0]?.configured">请联系运维人员核对学校专属密钥和网关地址。</p>
          <p>向网关发送授权与请求编号、学校代码、月份、场景和证据代码，原件留在校内。按实际 Token 用量结算积分，明细见「AI 用量与账单」。</p>
        </div>
        <div v-else>
          <div class="summary">
            <h3>{{ config.month }} · 模型成本预算（元）</h3>
            <p>此预算控制全校模型调用的费用上限，独立于学校模拟积分池。</p>
            <b :class="{warn:budget.stopped}">{{ budget.label }}</b>
            <button v-if="tab==='overview'" id="model-go-budget" class="action-link" @click="show('settings')">调整预算</button>
          </div>
          <div class="amounts">
            <span>已用 <b>{{ money(config.spent) }}</b></span>
            <span>处理中预留 <b>{{ money(config.reserved) }}</b></span>
            <span v-if="config.monthlyCents!==null">上限 <b>{{ money(yuan(config.monthlyCents)) }}</b></span>
          </div>
          <div v-if="config.monthlyCents" class="progress" role="progressbar" :aria-valuenow="budget.percent"
            aria-label="当月预算已用与预留占比"><i :class="{stop:budget.stopped}" :style="{width:budget.percent+'%'}"></i></div>
          <p v-else>每个自然月重新计算，独立于智能体积分。</p>
        </div>
      </section>
      <ModelSettings v-if="tab==='settings'" ref="settings" :key="config.version" :config="config" :loading="loading"
        @saved="config=$event;failure=''" @reload="load" @evaluation="evaluation" />
      <QualityCenter v-else-if="tab==='quality'" ref="quality" :config="config" :loading="loading" :initial-id="initialRun"
        @saved="config=$event;failure=''" @reload="load" />
      <ModelReport v-else ref="report" :config="config" :logs="tab==='logs'" @logs="show('logs')" />
    </template>
  </div>
</template>

<style scoped>
.models { display:grid; gap:16px; grid-template-columns:minmax(0,1fr); font-variant-numeric:tabular-nums }
.tabs,h1,.summary,.amounts { display:flex; gap:12px; flex-wrap:wrap; align-items:center }
.tabs { padding:0 22px; gap:0 24px }
h1 { color:#164844; font-size:18px; letter-spacing:0; margin-right:12px; gap:9px }
.tabs button[aria-pressed] { padding:17px 2px; border-bottom:3px solid transparent }
.tabs button[aria-pressed=true] { color:var(--teal); border-color:currentColor; font-weight:650 }
.tabs .text-link,.action-link { margin-left:auto }
.school { display:grid; grid-template-columns:2fr 3fr; background:linear-gradient(100deg,#e2f5ef,#fbfefd 80%); color:#144840; padding:20px 24px; gap:24px }
.school>div+div { padding-left:28px; border-left:1px solid #c9e4da }
.summary { min-height:30px }
.summary strong { color:var(--teal); font-size:20px; margin-top:6px }
.summary strong.quiet,.school .warn { color:#995619 }
.summary b { color:var(--teal); font-size:12px }
.summary .action-link { padding:3px }
.amounts { margin-top:9px; gap:7px 22px; color:#44675e; font-size:13px; overflow-wrap:anywhere }
.amounts b { color:#163f3d; font-size:16px }
p,small { color:#526f68; font-size:13px; margin-top:6px }
.progress { height:7px; border-radius:8px; margin-top:15px; background:#daeae5; overflow:hidden }
.progress i { display:block; height:100%; border-radius:inherit; background:#168373 }
.progress i.stop { background:#c16427 }
.models .error { color:#ad3e2b }
@media(max-width:930px) {
  .school { grid-template-columns:1fr; gap:12px; padding:15px }
  .school>div+div { padding:10px 0 0; border-left:none; border-top:1px solid #c9e4da }
  .tabs { padding:0 14px; gap:0 14px }
}
@media(max-width:710px) {
  h1 { width:100%; padding-top:14px }
  .tabs { font-size:13px; gap:0 10px; padding-inline:11px }
  .tabs button[aria-pressed] { padding:11px 0 }
  .tabs button[aria-pressed] { padding:13px 0 }
}
</style>

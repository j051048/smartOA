<script setup lang="ts">
import { computed, onScopeDispose, reactive, ref, shallowRef } from 'vue'
import { ArrowLeft, ArrowRight, ChartColumn, ChevronRight, History } from '@lucide/vue'
import { request, errorText } from './api'
import { createReadGuard } from './scoped-read'
import { localTime } from './office'
import { accuracy, money, pointDetail, ratings, reasons, sceneNames, slotLabels, statuses, type Code, type Config, type Usage } from './model-center'

const props = defineProps<{ config: Config; logs: boolean }>()
const emit = defineEmits<{ logs: [] }>()
const group = ref<'scene'|'slot'>('scene')
const filters = reactive({ month: props.config.month, scene: '', slot: '', status: '', rating: '' })
const data = shallowRef<Usage>()
const busy = ref(false), failure = ref('')
const guard = createReadGuard()
const totals = computed(() => data.value?.summary)
const rows = computed(() => (group.value === 'scene' ? data.value?.byScene : data.value?.byProvider) ?? [])
const pages = computed(() => data.value ? Math.max(1, Math.ceil(data.value.total / data.value.pageSize)) : 1)
const count = (n: number) => n.toLocaleString('zh-CN')
const name = (code: Code) => props.config.providers.find(p => p.slot === code)?.name
function label(key: string) {
  return group.value === 'scene' ? sceneNames[key as keyof typeof sceneNames]
    : (name(key as Code) || '历史供应商') + ' · ' + slotLabels[key as Code]
}
async function read(page = 1) {
  const ticket = guard.begin()
  failure.value = ''
  data.value = undefined
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month) || filters.month > props.config.month) {
    failure.value = '请选择本月或之前的月份。'
    busy.value = false
    return
  }
  const params = new URLSearchParams({ ...filters, page: String(page) })
  busy.value = true
  try {
    const result = await request<Usage>('admin/models/usage?' + params, undefined, undefined, ticket.signal)
    if (guard.accepts(ticket)) data.value = result
  } catch (e) {
    if (guard.accepts(ticket)) failure.value = errorText(e)
  } finally { if (guard.accepts(ticket)) busy.value = false }
}
function drill(key: string) {
  filters[group.value] = key
  emit('logs')
  void read()
}
function reset() {
  Object.assign(filters, { month: props.config.month, scene: '', slot: '', status: '', rating: '' })
  void read()
}
defineExpose({ refresh: () => read(data.value?.page) })
void read()
onScopeDispose(guard.cancel)
</script>

<template>
  <form class="panel tools" id="model-filters" @submit.prevent="read()" @change="read()">
    <label>月份<input id="model-month" type="month" v-model="filters.month" :max="config.month"/></label>
    <label>场景<select id="model-scene" v-model="filters.scene">
      <option value="">全部</option><option v-for="(title,key) in sceneNames" :key="key" :value="key">{{ title }}</option>
    </select></label>
    <label v-if="!config.companyManaged">供应商<select id="model-slot" v-model="filters.slot">
      <option value="">全部</option><option v-for="(title,key) in slotLabels" :key="key" :value="key">{{ title }} · {{ name(key) || '当前未绑定' }}</option>
    </select></label>
    <label>状态<select id="model-status" v-model="filters.status">
      <option value="">全部</option><option v-for="(title,key) in statuses" :key="key" :value="key">{{ title }}</option>
    </select></label>
    <label>评价<select id="model-rating" v-model="filters.rating">
      <option value="">全部</option><option v-for="(title,key) in ratings" :key="key" :value="key">{{ title }}</option>
    </select></label>
    <button type="button" class="text-link" id="model-reset" @click="reset">重置</button>
  </form>
  <p v-if="failure" class="error" role="alert">{{ failure }} <button class="action-link" @click="read()">重试</button></p>
  <p v-else-if="busy" role="status">正在读取用量与反馈…</p>
  <template v-else-if="data && totals">
    <div class="metrics" id="model-metrics" aria-live="polite">
      <div class="panel">调用次数<strong id="model-calls">{{ count(totals.calls) }}</strong>成功 {{ count(totals.success) }} 次</div>
      <div class="panel">Token 用量<strong>{{ count(totals.inputTokens + totals.outputTokens) }}</strong>输入 {{ count(totals.inputTokens) }} · 输出 {{ count(totals.outputTokens) }}</div>
      <div v-if="config.companyManaged" class="panel">待评价<strong>{{ count(totals.eligible-totals.rated) }}</strong>成功生成且尚未评价</div>
      <div v-else class="panel">估算费用<strong id="model-cost">{{ money(totals.cost) }}</strong>按筛选范围统计</div>
      <div class="panel rating">反馈准确率<strong id="model-accuracy">{{ accuracy(totals) }}</strong>准确 {{ totals.accurate }} / 已评价 {{ totals.rated }}</div>
    </div>
    <section v-if="!logs" id="model-analysis" class="panel">
      <div class="panel-title">
        <h2><ChartColumn/>用量与反馈</h2>
        <div v-if="!config.companyManaged" class="switch">
          <button id="model-by-scene" :aria-pressed="group==='scene'" @click="group='scene'">按场景</button>
          <button id="model-by-slot" :aria-pressed="group==='slot'" @click="group='slot'">按供应商</button>
        </div>
      </div>
      <div v-if="rows.length" class="scroll">
        <table class="office-table" aria-label="调用与准确率统计">
          <thead><tr>
            <th>{{ group==='scene'?'业务场景':'供应商 · 连接' }}</th><th>成功 / 调用</th><th>输入 / 输出 Token</th><th v-if="!config.companyManaged">估算费用</th>
            <th>准确 / 已评价</th><th>部分准确</th><th>不准确</th><th>未评价</th><th>准确率</th>
          </tr></thead>
          <tbody><tr v-for="r in rows" :key="r.key">
            <td><button class="action-link" :data-model-drill="r.key" @click="drill(r.key)">{{ label(r.key) }}<ChevronRight :size="14"/></button></td>
            <td>{{ count(r.success) }} / {{ count(r.calls) }}
              <div class="bar"><i :style="{width:100*r.calls/(totals.calls||1)+'%'}"></i></div>
            </td>
            <td>{{ count(r.inputTokens) }} / {{ count(r.outputTokens) }}</td>
            <td v-if="!config.companyManaged">{{ money(r.cost) }}</td><td>{{ r.accurate }} / {{ r.rated }}</td>
            <td>{{ r.partial }}</td><td>{{ r.wrong }}</td><td>{{ r.eligible-r.rated }}</td><td><b>{{ accuracy(r) }}</b></td>
          </tr></tbody>
        </table>
      </div>
      <p v-else class="empty">所选范围内暂无模型调用。</p>
      <div class="table-footer">
        <span>可评价 {{ totals.eligible }} 次 · 未评价 {{ totals.eligible-totals.rated }} 次</span>
        <button class="action-link" @click="emit('logs')">查看调用日志 <ArrowRight :size="15"/></button>
      </div>
    </section>
    <section v-else id="model-log-table" class="panel">
      <div class="panel-title"><h2><History/>调用日志 <small>共 {{ data.total }} 条</small></h2><small>{{ config.companyManaged?'同一请求号的重试只结算一次':'供应商名称和模型按调用时记录' }}</small></div>
      <div v-if="data.logs.length" class="scroll">
        <table class="office-table" aria-label="模型调用日志">
          <thead><tr><th>场景与时间</th><th>发起人</th><th>{{ config.companyManaged?'请求号':'供应商与模型' }}</th><th>状态与耗时</th><th>输入 / 输出 Token</th><th>{{ config.companyManaged?'学校积分':'估算费用' }}</th><th>使用反馈</th></tr></thead>
          <tbody><tr v-for="row in data.logs" :key="row.id">
            <td><strong>{{ sceneNames[row.scene] }}</strong><small>{{ localTime(row.createdAt) }} · 日志 #{{ row.id }}</small></td>
            <td>{{ row.actor }}</td>
            <td v-if="config.companyManaged" class="wrap">{{ row.requestId || '—' }}</td>
            <td v-else class="wrap">{{ row.provider || slotLabels[row.slot] }}<small>{{ row.model || '—' }}</small></td>
            <td><b :class="{warn:row.status!=='OK'}">{{ statuses[row.status] || row.status }}</b>
              <small>{{ row.latencyMs }} ms · 第 {{ row.attempt }} 次</small></td>
            <td>{{ count(row.inputTokens) }} / {{ count(row.outputTokens) }}</td>
            <td v-if="config.companyManaged" class="wrap">
              <details v-if="row.points && row.requestId">
                <summary>{{ pointDetail(row).title }}</summary>
                <small>{{ pointDetail(row).detail }}</small>
              </details>
              <template v-else>{{ pointDetail(row).title }}</template>
            </td>
            <td v-else>{{ money(row.cost) }}</td>
            <td><template v-if="row.scene==='probe' || row.scene==='evaluation' || row.status!=='OK'">不适用</template>
              <template v-else>{{ ratings[row.rating || 'unrated'] }}{{ row.reason ? ' · '+reasons[row.reason] : '' }}
                <small v-if="row.feedbackAt">{{ localTime(row.feedbackAt) }}</small></template></td>
          </tr></tbody>
        </table>
      </div>
      <p v-else class="empty">没有符合筛选条件的调用记录。</p>
      <div class="table-footer">
        <button class="text-link" :disabled="data.page<=1" @click="read(data.page-1)"><ArrowLeft :size="15"/> 上一页</button>
        第 {{ data.page }} / {{ pages }} 页
        <button class="text-link" :disabled="data.page>=pages" @click="read(data.page+1)">下一页 <ArrowRight :size="15"/></button>
      </div>
    </section>
    <div class="notes">
      <p>准确率来自使用者反馈。准确数除以已评价数，部分准确和不准确都计入分母。仅成功生成的业务建议可评价，无评价时显示“—”。</p>
      <p v-if="config.companyManaged">调用次数含重试。请用请求号对账，积分只在同一请求的最后一次尝试展示。展开可查看受理月份、积分单价和预留释放情况，最终以「AI 用量与账单」为准。</p>
      <p v-else>复用缓存不重复计量。连通测试和质量评测计入用量与费用，费用以供应商账单为准。按供应商汇总时按服务端连接分组，名称显示当前配置。</p>
    </div>
  </template>
</template>

<style scoped>
@import './agent.css';
.tools { font-size:13px; gap:10px 16px; padding:14px 20px }
.tools input,.tools select { font:inherit; max-width:156px; height:36px; padding:6px 8px }
.metrics { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:13px }
.metrics .panel { padding:18px 20px; color:#506b70; font-size:13px; line-height:1.5; overflow-wrap:anywhere }
.metrics strong { display:block; font-size:clamp(19px,1.7vw,25px); color:#183d46; margin:6px 0 }
.metrics .rating { background:#e9f6f1; border-color:#d6ebe3 }
.metrics .rating strong { color:var(--teal) }
.switch { display:flex; border-radius:9px; background:#f1f5f4; padding:3px }
.switch button { padding:7px 14px; font-size:13px }
.switch button[aria-pressed=true] { background:#fff; border-radius:7px; color:var(--teal); box-shadow:0 1px 3px #12415817; font-weight:600 }
.bar { margin-top:6px; height:4px; background:#e5efec; border-radius:3px }
.bar i { display:block; height:100%; background:#289887; border-radius:inherit }
.office-table .wrap { max-width:210px; min-width:132px; white-space:normal; overflow-wrap:anywhere }
.office-table .warn { color:#9a501e }
.office-table summary { cursor:pointer; color:var(--teal) }
.action-link { display:inline-flex; align-items:center; gap:5px; overflow-wrap:anywhere; text-align:left }
.table-footer { padding-block:10px }
.table-footer :disabled { opacity:.45 }
.notes p { font-size:13px }
@media(max-width:980px) { .metrics { grid-template-columns:repeat(2,minmax(0,1fr)) } }
@media(max-width:620px) {
  .tools { padding:12px; gap:9px }
  .tools label { display:grid; flex:1 1 42%; gap:4px }
  .tools input,.tools select { width:100%; max-width:none }
  .metrics { gap:9px }
  .metrics .panel { padding:13px }
  .switch button { padding:7px 9px }
  .office-table :is(td,th):last-child { position:static; box-shadow:none }
}
</style>

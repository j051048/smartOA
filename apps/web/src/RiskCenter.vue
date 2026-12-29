<script setup lang="ts">
import { computed, onMounted, onScopeDispose, reactive, ref, shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, Calculator, ChartNoAxesCombined, FileSearch, Inbox, RefreshCw, Search } from '@lucide/vue'
import { errorText, request } from './api'
import { localTime, mayReview, permissions, type Claim, type Scope, type User } from './office'
import { createReadGuard } from './scoped-read'
import { centerPath, initial, kinds, levels, percent, statuses, validateCenter,
  type Center, type Filters, type RiskRow } from './risk-center'
import ReceiptPreview from './ReceiptPreview.vue'
import RiskDetail from './RiskDetail.vue'
import RiskPolicies from './RiskPolicies.vue'

const props = defineProps<{ user: User; offline: boolean }>()
const emit = defineEmits<{ open: [scope: Scope, claim: Claim]; online: []; offline: []; retry: [] }>()
const root = permissions(props.user).root
const finance = mayReview(props.user)
const chart = shallowRef<Center>()
const busy = ref(false)
const failure = ref('')
const guard = createReadGuard()
const draft = reactive({ ...initial })
const applied = ref({ ...initial })
const filtered = computed(() => Object.values(applied.value).some(Boolean))
const pages = computed(() => chart.value ? Math.max(1, Math.ceil(chart.value.total / chart.value.size)) : 1)
const selected = ref<RiskRow>()
const policies = ref<InstanceType<typeof RiskPolicies>>()
const detail = ref<InstanceType<typeof RiskDetail>>()
const preview = ref(false)
const updated = ref('')
const ring = computed(() => {
  if (!chart.value?.total) return 'var(--line)'
  let start = 0
  const data = chart.value
  return 'conic-gradient(' + (Object.keys(levels) as (keyof typeof levels)[]).map(k => {
    const previous = start
    start += 360 * data.levels[k] / data.total
    return 'var(--' + k + ') ' + previous + 'deg ' + start + 'deg'
  }).join(',') + ')'
})
async function canLeave() {
  if (policies.value && !await policies.value.canLeave()) return false
  if (detail.value && !await detail.value.canLeave()) return false
  return true
}
defineExpose({ canLeave })
async function load(query: Filters, page = 1) {
  if ((!finance && !root) || guard.released()) return
  const ticket = guard.begin()
  busy.value = true
  failure.value = ''
  const current = { ...query, q: query.q.trim() }
  try {
    const data = validateCenter(await request<Center>(centerPath(current, page, root), undefined, undefined, ticket.signal), root)
    if (!guard.accepts(ticket)) return
    const last = Math.max(1, Math.ceil(data.total / data.size))
    if (!root && page > last) return void load(current, last)
    chart.value = data
    applied.value = current
    updated.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  } catch (err) {
    if (!guard.accepts(ticket)) return
    chart.value = undefined
    failure.value = errorText(err)
  } finally { if (guard.accepts(ticket)) busy.value = false }
}
function choose(change: Partial<Filters> = {}) {
  Object.assign(draft, applied.value, change)
  void load(draft)
}
function clear() {
  Object.assign(draft, initial)
  void load(draft)
}
onMounted(clear)
onScopeDispose(() => guard.cancel())
</script>

<template>
  <div v-if="root || finance" class="risk-center">
    <section class="panel overview" id="risk-overview" :aria-busy="busy">
      <div class="panel-title">
        <h2><ChartNoAxesCombined />风险看板 <small>{{ root ? '全校匿名汇总' : filtered ? '当前筛选结果' : '本人可查范围' }}</small></h2>
        <div class="tools">
          <small v-if="updated && !failure">{{ updated }} 更新</small>
          <button id="risk-refresh" class="text-link" :disabled="busy" @click="load(draft)"><RefreshCw :size="15" :class="{ spin: busy }" />刷新</button>
          <button id="risk-preview" class="text-link" :aria-expanded="preview" @click="preview = !preview">
            <Calculator :size="16" />{{ preview ? '收起试算' : '预警试算' }}
          </button>
        </div>
      </div>
      <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
      <p v-else-if="!chart" role="status" class="result-placeholder">正在汇总风险记录…</p>
      <div v-else class="chart-grid">
        <div>
          <h3>风险等级 <small>涉及 {{ chart.claims }} 个报账版本</small></h3>
          <div class="risk-distribution">
            <div class="ring" :style="{ background: ring }">
              <span><b id="risk-total">{{ chart.total }}</b><small>条记录</small></span>
            </div>
            <div class="legend">
              <button v-for="(label, key) in levels" :key="key" :disabled="root || busy" :class="key"
                :aria-pressed="applied.level === key" @click="choose({level: applied.level === key ? '' : key})">
                <i></i>{{ label }}<b>{{ chart.levels[key] }}</b>
              </button>
            </div>
          </div>
        </div>
        <div>
          <h3>复核进度 <small>已处理 {{ percent(chart.total ? (chart.total - chart.statuses.open) / chart.total : 0) }}</small></h3>
          <div class="progress"><span v-for="(_, key) in statuses" :key="key" :class="key"
            :style="{ width: (chart.total ? 100 * chart.statuses[key] / chart.total : 0) + '%' }"></span></div>
          <div class="status-counts">
            <button v-for="(label,key) in statuses" :key="key" :disabled="root || busy" :class="key"
              :aria-pressed="applied.status === key" @click="choose({status: applied.status === key ? '' : key})">
              <b>{{ chart.statuses[key] }}</b><span><i></i>{{ label }}</span>
            </button>
          </div>
          <div class="kind-counts">
            <button v-for="(label,key) in kinds" :key="key" :disabled="root || busy"
              :aria-pressed="applied.kind === key" @click="choose({kind: applied.kind === key ? '' : key})">{{ label }} {{ chart.kinds[key] }} 条</button>
          </div>
        </div>
        <div>
          <h3>常见提示 <small>按记录数排序</small></h3>
          <ol v-if="chart.top.length" class="rank">
            <li v-for="item in chart.top.slice(0,4)" :key="item.kind + item.code">
              <span :title="item.label">{{ item.label }}</span>
              <meter :value="item.count" :max="chart.top[0].count" :aria-label="item.label"></meter>
              <b>{{ item.count }}</b>
            </li>
          </ol>
          <p v-else class="hint">暂无可统计的提示</p>
        </div>
      </div>
    </section>
    <ReceiptPreview v-if="preview" class="trial" :offline="offline" @offline="emit('offline')" @online="emit('online')" @retry="emit('retry')" />
    <RiskPolicies v-if="root" ref="policies" @published="preview = false" />
    <section v-if="finance" class="panel data-panel" id="risk-records">
      <div class="panel-title">
        <h2><FileSearch />风险记录 <small v-if="chart">共 {{ chart.total }} 条</small></h2>
        <small>每项合同检查或财务提示计一条</small>
      </div>
      <form class="filters" @submit.prevent="load(draft)">
        <label class="search-box"><Search :size="16" />
          <input id="risk-query" v-model="draft.q" type="search" aria-label="查询关键词" maxlength="60" placeholder="单号、部门或事由" />
        </label>
        <select id="risk-kind" v-model="draft.kind" aria-label="风险来源">
          <option value="">全部来源</option><option v-for="(label,k) in kinds" :key="k" :value="k">{{ label }}</option>
        </select>
        <select id="risk-level" v-model="draft.level" aria-label="风险等级">
          <option value="">全部等级</option><option v-for="(label,k) in levels" :key="k" :value="k">{{ label }}</option>
        </select>
        <select id="risk-status" v-model="draft.status" aria-label="复核状态">
          <option value="">全部状态</option><option v-for="(label,k) in statuses" :key="k" :value="k">{{ label }}</option>
        </select>
        <div class="date-filter" title="按北京时间筛选提交日期">
          <span>提交日期</span><input id="risk-from" v-model="draft.from" type="date" aria-label="开始日期" />
          至<input id="risk-to" v-model="draft.to" type="date" aria-label="结束日期" />
        </div>
        <div class="tools">
          <ElButton id="risk-search" type="primary" native-type="submit" :loading="busy">查询</ElButton>
          <button type="button" class="text-link" id="risk-clear" :disabled="busy" @click="clear">重置</button>
        </div>
      </form>
      <div v-if="chart && chart.rows.length" class="grid-scroll">
        <table class="office-table" aria-label="风险记录">
          <thead><tr><th>报账单 / 版本</th><th>来源</th><th>风险提示</th><th>等级</th><th>复核状态</th><th>提交时间</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="item in chart.rows" :key="item.key" :data-risk-key="item.key">
              <td><strong>{{ item.title }}</strong><small>{{ item.claimNo }} · 第 {{ item.revision }} 版</small></td>
              <td>{{ kinds[item.kind] }}<small>规则 V{{ item.policyVersion }}</small></td>
              <td class="subject"><b>{{ item.label }}</b> <span v-if="item.historical" class="tag neutral">历史提示</span>
                <small :title="item.message">{{ item.message }}</small></td>
              <td><span class="tag" :class="item.level">{{ levels[item.level] }}</span></td>
              <td><span :class="item.status"><i></i>{{ statuses[item.status] }}</span></td>
              <td>{{ localTime(item.createdAt) }}<small>{{ item.unitName }}</small></td>
              <td><button class="action-link risk-open" :disabled="busy" @click="selected = item">详情</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="empty" v-else-if="chart"><Inbox :size="38" /><h3>{{ filtered ? '没有符合条件的记录' : '暂无风险记录' }}</h3>
        <button v-if="filtered" class="action-link" @click="clear">清除筛选</button>
      </div>
      <div v-if="chart && chart.total" class="table-footer">
        <span>第 {{ chart.page }} / {{ pages }} 页</span>
        <div class="tools">
          <ElButton size="small" id="risk-prev" :disabled="busy || chart.page < 2" @click="load(applied, chart.page-1)"><ArrowLeft :size="14" />上一页</ElButton>
          <ElButton size="small" id="risk-next" :disabled="busy || chart.page >= pages" @click="load(applied, chart.page+1)">下一页<ArrowRight :size="14" /></ElButton>
        </div>
      </div>
      <RiskDetail v-if="selected" :key="selected.key" ref="detail" :row="selected" :user="user"
        @close="selected = undefined" @saved="load(applied, chart?.page)" @open="(scope, claim) => emit('open', scope, claim)" />
    </section>
  </div>
</template>

<style scoped>
.risk-center { display: grid; gap: 18px; grid-template-columns: minmax(0,1fr); font-variant-numeric: tabular-nums; }
.risk-center, :global(.risk-detail) { --high: #d55345; --medium: #e39a25; --low: #407eba; --manual: #8399a8; }
:global(.risk-detail .tag.high), .tag.high { color: #b2362a; background: #fff0ed; }
:global(.risk-detail .tag.medium), .tag.medium { color: #955900; background: #fff4de; }
:global(.risk-detail .tag.low), .tag.low { color: #255f9f; background: #edf5fe; }
:global(.risk-detail .tag.manual), .tag.manual { color: #4e6878; background: #eef3f5; }
.tools, .risk-distribution, .legend button, .kind-counts, .progress, .status-counts, h3 { display: flex; align-items: center; }
h3, .kind-counts, .status-counts { justify-content: space-between; }
small { font-size: 12px; color: var(--muted); font-weight: 400; }
.tools { gap: 16px; }
.tools .el-button + .el-button { margin-left: 0; }
.text-link { color: var(--teal); }
.chart-grid { display: grid; grid-template-columns: 1.08fr 1fr 1.1fr; padding-block: 22px; }
.chart-grid > div { min-width: 0; padding-inline: clamp(18px, 2vw, 30px); }
.chart-grid > div + div { border-left: 1px solid var(--line); }
.chart-grid button { font-size: 13px; border-radius: 6px; padding: 4px; color: #425f67; }
.chart-grid button:disabled { opacity: 1; }
.chart-grid button:not(:disabled):hover, .chart-grid button[aria-pressed=true] { color: #056c65; background: #e8f6f4; }
.risk-distribution { gap: 8%; margin-top: 14px; }
.legend { flex: 1; }
.legend button { width: 100%; line-height: 20px; }
.legend b { margin-left: auto; color: #19343f; }
.ring { width: 44%; max-width: 118px; aspect-ratio: 1; position: relative; border-radius: 50%; }
.ring span { position: absolute; inset: 12%; border-radius: 50%; display: grid; justify-items: center; align-content: center; background: white; }
.ring b { font-size: clamp(17px,2.1vw,28px); }
i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 7px; background: var(--dot); }
.high { --dot: var(--high); }
.medium { --dot: var(--medium); }
.low { --dot: var(--low); }
.manual { --dot: var(--manual); }
.open { --dot: #dda037; }
.reviewed { --dot: #189785; }
.corrected { --dot: #586fa9; }
.progress { height: 9px; border-radius: 5px; overflow: hidden; background: var(--line); margin-top: 16px; }
.progress span { background: var(--dot); height: 100%; }
.status-counts { margin-top: 6px; }
.status-counts b { font-size: 20px; display: block; text-align: left; margin-bottom: 3px; color: #1d424e; }
.kind-counts { border-top: 1px solid var(--line); padding-top: 6px; margin-top: 7px; }
.rank { display: grid; gap: 12px; margin-top: 15px; }
.rank li { list-style: none; display: grid; grid-template-columns: minmax(0,1.35fr) minmax(34px,1fr) 32px; gap: 7px; align-items: center; color: #405d67; font-size: 13px; line-height: 1.5; }
.rank li span, td.subject small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rank b { text-align: right; }
meter { width: 100%; height: 14px; }
meter::-webkit-meter-bar { background: #edf3f4; border: 0; }
meter::-webkit-meter-optimum-value { background: #269285; border-radius: 4px; }
td.subject { min-width: 160px; max-width: 22vw; }
.filters { gap: 9px; }
.filters .el-button { height: 38px; padding-inline: 19px; }
.filters .tools { margin-left: auto; }
.trial { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.trial :deep(.offline-notice) { grid-column: 1 / -1; }
.trial :deep(.results) { margin-top: 0; }
@media (max-width: 1080px) {
  .chart-grid { grid-template-columns: 1fr 1fr; row-gap: 20px; }
  .chart-grid > div:last-child { grid-column: 1 / -1; border-left: none; }
  .rank { grid-template-columns: 1fr 1fr; gap: 6px 20px; }
}
@media (max-width: 680px) {
  .chart-grid, .trial { grid-template-columns: minmax(0,1fr); }
  .chart-grid > div + div { border-left: none; }
  .rank { grid-template-columns: minmax(0,1fr); }
  .panel-title { flex-wrap: wrap; padding-block: 12px; }
  .panel-title .tools small { display: none; }
  .panel-title h2 { font-size: 15px; }
  .filters select { flex: 1 1 auto; padding-inline: 6px; }
  .search-box { flex-basis: 100%; }
}
</style>

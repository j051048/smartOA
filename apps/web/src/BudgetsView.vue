<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElButton, ElDrawer } from 'element-plus'
import { RefreshCw, Wallet } from '@lucide/vue'
import { statuses, usageRate, type Filters, type Overview } from './budgets'
import { useBudgetRead } from './budget-read'
import { localTime } from './office'
import { formatAmount } from './reimbursement'
import { percent } from './risk-center'
import BudgetEditor from './BudgetEditor.vue'
import BudgetLedger from './BudgetLedger.vue'
import BudgetLines from './BudgetLines.vue'

const { data, busy, failure, read } = useBudgetRead<Overview>()
const { data: snapshot, failure: snapshotError, read: readSnapshot } = useBudgetRead<Overview>()
const selectedYear = ref<number>()
const years = computed(() => {
  const value = data.value
  if (!value) return []
  return [...new Set([...value.years, ...Array.from({ length: 6 }, (_, i) => value.currentYear + i)])].sort((a, b) => a - b)
})
const tab = ref<'lines' | 'ledger' | 'history'>('lines')
const tabs = { lines: '部门与项目', ledger: '经费流水', history: '发布历史' }
const initial = ref<Filters>()
const editing = ref(false)
const editor = ref<InstanceType<typeof BudgetEditor>>()
const version = ref(0)
const viewing = ref(false)
const writable = computed(() => data.value && data.value.year >= data.value.currentYear && data.value.year <= data.value.currentYear + 5)
const metrics = computed(() => {
  const balance = data.value?.balance
  return balance ? [
    ['年度预算', balance.limitCents], ['占用中', balance.heldCents], ['已扣减', balance.spentCents], ['可用余额', balance.availableCents],
  ] as const : []
})
const warningCount = computed(() => data.value?.units.reduce((count, unit) =>
  count + unit.projects.filter(project => project.balance.status !== 'normal').length, 0))

async function canLeave() {
  return !editor.value || await editor.value.canLeave()
}
defineExpose({ canLeave })
async function refresh(year?: number) {
  editing.value = false
  viewing.value = false
  const changed = year !== selectedYear.value
  selectedYear.value = year
  if (changed) {
    initial.value = undefined
    tab.value = 'lines'
  }
  await read(year ? 'budgets?year=' + year : 'budgets', result => !year || result.year === year)
  if (data.value) selectedYear.value = data.value.year
}
onMounted(() => refresh())
function saved(result: Overview) {
  editing.value = false
  data.value = result
  tab.value = 'lines'
  initial.value = undefined
}
function ledger(query?: Filters) {
  initial.value = query
  tab.value = 'ledger'
}
function inspect(edition: number) {
  const year = selectedYear.value
  version.value = edition
  viewing.value = true
  void readSnapshot('budgets?year=' + year + '&version=' + edition, item => item.year === year && item.version === edition)
}
</script>

<template>
  <section class="panel data-panel">
    <div class="panel-title filters">
      <h2><Wallet />年度预算</h2>
      <select v-if="data" id="budget-year" aria-label="预算年度" :value="data.year" @change="refresh(Number(($event.target as HTMLSelectElement).value))">
        <option v-for="year in years" :key="year" :value="year">{{ year }} 年度{{ year === data.currentYear ? '（本年）' : '' }}</option>
      </select>
      <span v-if="data" class="tag" id="budget-version">{{ data.version ? 'V' + data.version : '未编制' }}{{ !writable ? ' · 只读' : '' }}</span>
      <button class="text-link" id="budget-refresh" :disabled="busy" @click="refresh(selectedYear)"><RefreshCw :size="15" :class="{ spin: busy }" />刷新</button>
      <ElButton v-if="data && writable" id="budget-edit" type="primary" :disabled="!data.directory.length" @click="editing = true">
        {{ data.version ? '调整额度' : '编制预算' }}
      </ElButton>
    </div>
    <p v-if="failure" class="result-placeholder error" role="alert">{{ failure }}
      <button class="action-link" @click="refresh()">返回本年度</button></p>
    <p v-else-if="busy" class="result-placeholder">正在读取预算…</p>
    <template v-else-if="data">
      <div v-if="!data.version" class="result-placeholder">
        <h3>{{ data.year }} 年度尚未编制预算</h3>
        <p v-if="!data.directory.length">暂未找到可分配的部门，请先核对组织架构。</p>
        <p v-else-if="data.required" class="warn">本年度需配置预算，未分配项目的部门无法提交报账。</p>
        <p v-else>请先确定年度总额，再分配部门和项目经费。发布前不启用本年度预算。</p>
      </div>
      <template v-else>
        <div class="metrics" id="budget-summary">
          <div v-for="[label, cents] in metrics" :key="label">{{ label }}（元）<strong>{{ formatAmount(cents) }}</strong></div>
        </div>
        <div class="summary">
          <span class="tag" :class="{ amber: data.balance.status === 'warning', rejected: data.balance.status === 'exhausted' }">
            全校{{ statuses[data.balance.status] }}</span>
          <span>使用率 {{ usageRate(data.balance) }} · 预警线 {{ percent(data.warningPercent / 100) }}</span>
          <span>未分配至部门 ¥ {{ formatAmount(data.balance.limitCents - data.units.reduce((sum, unit) => sum + unit.balance.limitCents, 0)) }}</span>
          <span :class="{ warn: warningCount }">{{ warningCount }} 个项目预警或已用尽</span>
        </div>
        <div class="switcher">
          <button v-for="(name, key) in tabs" :key="key" :id="'budget-' + key" :aria-pressed="key === tab"
            @click="key === 'ledger' ? ledger() : tab = key">{{ name }}</button>
        </div>
        <BudgetLines v-if="tab === 'lines'" :data="data" @ledger="ledger" />
        <BudgetLedger v-else-if="tab === 'ledger'" :overview="data" :initial="initial" />
        <div v-else class="grid-scroll">
          <table class="office-table budget-rows">
            <thead><tr><th>版本 / 发布说明</th><th class="money">年度预算（元）</th><th>预警线</th><th>发布人 / 时间</th><th>操作</th></tr></thead>
            <tbody>
              <tr v-for="item in data.history" :key="item.version">
                <td><strong>V{{ item.version }}{{ item.version === data.version ? ' · 最新' : '' }}</strong><small>{{ item.reason }}</small></td>
                <td class="money" data-label="年度预算（元）">{{ formatAmount(item.limitCents) }}</td>
                <td data-label="预警线">{{ item.warningPercent }}%</td>
                <td data-label="发布人 / 时间">{{ item.actor }}<small>{{ localTime(item.createdAt) }}</small></td>
                <td><button class="action-link" @click="inspect(item.version)">查看配置</button></td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
      <BudgetEditor v-if="editing" ref="editor" :data="data" @close="editing = false" @saved="saved" @reload="refresh(selectedYear)" />
    </template>
  </section>
  <ElDrawer v-model="viewing" :title="selectedYear + ' 年度 · 预算配置 V' + version" size="min(660px, 100%)" destroy-on-close>
    <p v-if="snapshotError" class="error" role="alert">{{ snapshotError }} <button class="action-link" @click="inspect(version)">重试</button></p>
    <p v-else-if="!snapshot">正在读取已发布配置…</p>
    <template v-else>
      <h3>年度预算 ¥ {{ formatAmount(snapshot.balance.limitCents) }} · 预警线 {{ snapshot.warningPercent }}%</h3>
      <p class="hint">仅展示发布时的额度。当前余额请查阅本年度最新预算。</p>
      <BudgetLines :key="snapshot.version" :data="snapshot" historical />
    </template>
  </ElDrawer>
</template>

<style scoped>
.panel-title { justify-content: flex-start; padding-block: 14px; }
#budget-refresh { margin-left: auto; }
.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(195px,100%), 1fr)); gap: 18px; padding: 24px 24px 15px; }
.metrics, .summary { font-size: 13px; color: var(--muted); }
.metrics strong { display: block; font-size: 21px; margin-top: 8px; color: #193d47; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.metrics div:last-child strong { color: var(--teal); }
.summary, .switcher { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 0 24px; }
.summary { padding-bottom: 18px; }
.switcher { border-block: 1px solid var(--line); gap: 22px; }
.switcher button { font-weight: 600; padding: 15px 0; color: var(--muted); border-bottom: 2px solid transparent; }
.switcher [aria-pressed=true] { color: var(--teal); border-color: var(--teal); }
.result-placeholder h3 { margin-bottom: 8px; }
@media (max-width: 600px) {
  .metrics, .summary, .switcher { padding-inline: 15px; }
  .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .metrics strong { font-size: 16px; }
  .switcher { gap: 12px; }
}
</style>

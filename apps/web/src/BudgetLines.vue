<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, Search } from '@lucide/vue'
import { statuses, usageRate, type Balance, type Filters, type Overview } from './budgets'
import { formatAmount } from './reimbursement'

const props = defineProps<{ data: Overview; historical?: boolean }>()
const emit = defineEmits<{ ledger: [query: Filters] }>()
const search = ref('')
const warnings = ref(false)
const page = ref(1)
const size = 8
watch([search, warnings], () => { page.value = 1 })
type Row = { unitId: number; code: string; name: string; balance: Balance }
const groups = computed(() => {
  const key = search.value.trim().toUpperCase()
  const rows: Row[][] = []
  for (const unit of props.data.units) {
    const matched = unit.unitName.toUpperCase().includes(key)
    const projects = unit.projects.filter(item => (matched || item.name.toUpperCase().includes(key) || item.code.includes(key))
      && (!warnings.value || item.balance.status !== 'normal'))
    if (projects.length || (matched && (!warnings.value || unit.balance.status !== 'normal'))) {
      rows.push([{ unitId: unit.unitId, code: '', name: unit.unitName, balance: unit.balance },
        ...projects.map(item => ({ unitId: unit.unitId, ...item }))])
    }
  }
  return rows
})
const rows = computed(() => groups.value.slice((page.value - 1) * size, page.value * size).flat())
</script>

<template>
  <div class="filters">
    <label class="search-box"><Search :size="15" /><input type="search" v-model="search" placeholder="搜索部门、项目名或编码" aria-label="查找部门与项目" /></label>
    <button v-if="!historical" class="tag" :class="warnings ? 'amber' : 'neutral'" :aria-pressed="warnings" @click="warnings = !warnings">
      {{ warnings ? '显示全部' : '只看预警和已用尽' }}
    </button>
    <span>共 {{ groups.length }} 个部门</span>
  </div>
  <div v-if="rows.length" class="grid-scroll">
    <table class="office-table" :class="{ 'budget-rows': !historical }" :id="historical ? 'budget-snapshot' : 'budget-table'">
      <thead><tr><th>部门 / 项目</th><th class="money">额度（元）</th>
        <template v-if="!historical"><th class="money">占用中</th><th class="money">已扣减</th><th class="money">可用余额</th>
          <th>使用率</th><th>状态</th><th>操作</th></template>
      </tr></thead>
      <tbody>
        <tr v-for="row in rows" :key="row.unitId + '/' + row.code" :class="{ department: !row.code }">
          <td><strong v-if="!row.code">{{ row.name }}</strong><div v-else class="project">{{ row.name }}<small>{{ row.code }}</small></div></td>
          <td class="money" data-label="额度（元）">{{ formatAmount(row.balance.limitCents) }}</td>
          <template v-if="!historical">
            <td class="money" data-label="占用中">{{ formatAmount(row.balance.heldCents) }}</td>
            <td class="money" data-label="已扣减">{{ formatAmount(row.balance.spentCents) }}</td>
            <td class="money" data-label="可用余额">{{ formatAmount(row.balance.availableCents) }}</td>
            <td data-label="使用率">{{ usageRate(row.balance) }}</td>
            <td><span class="tag" :class="{ amber: row.balance.status === 'warning', rejected: row.balance.status === 'exhausted' }">
              {{ row.balance.limitCents ? statuses[row.balance.status] : '零额度' }}</span></td>
            <td><button class="action-link" @click="emit('ledger', { unitId: row.unitId, projectCode: row.code, q: '', kind: '' })">查流水</button></td>
          </template>
        </tr>
      </tbody>
    </table>
  </div>
  <p v-else class="result-placeholder">暂无匹配的部门或项目。</p>
  <div v-if="groups.length > size" class="table-footer">
    <span>每页最多 {{ size }} 个部门</span>
    <div class="row-actions">
      <button class="icon-link" aria-label="上一页" :disabled="page === 1" @click="page--"><ArrowLeft /></button>
      {{ page }} / {{ Math.ceil(groups.length / size) }}
      <button class="icon-link" aria-label="下一页" :disabled="page * size >= groups.length" @click="page++"><ArrowRight /></button>
    </div>
  </div>
</template>

<style scoped>
.department { background: #eff7f7; }
.project { margin-left: 14px; }
.filters { color: var(--muted); }
</style>

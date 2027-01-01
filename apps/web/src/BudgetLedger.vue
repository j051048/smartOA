<script setup lang="ts">
import ActivityTrend from './ActivityTrend.vue'

import { computed, onMounted, reactive, ref } from 'vue'
import { ArrowLeft, ArrowRight, Search } from '@lucide/vue'
import { ElButton } from 'element-plus'
import { actions, ledgerPath, type Filters, type Ledger, type Overview } from './budgets'
import { localTime } from './office'
import { formatAmount } from './reimbursement'
import { useBudgetRead } from './budget-read'

const props = defineProps<{ overview: Overview; initial?: Filters }>()
const empty: Filters = { q: '', unitId: '', projectCode: '', kind: '' }
const filters = reactive({ ...(props.initial ?? empty) })
const selected = computed(() => props.overview.units.find(unit => unit.unitId === filters.unitId))
const { read, data, busy, failure } = useBudgetRead<Ledger>()
const applied = ref<Filters>(empty)

function load(query: Filters, page = 1) {
  applied.value = { ...query }
  void read(ledgerPath(props.overview.year, query, page), result => result.page === page && result.size === 15)
}
function reset() {
  Object.assign(filters, empty)
  load(empty)
}
onMounted(() => load(filters))
</script>

<template>
  <form class="filters" @submit.prevent="load(filters)">
    <select id="ledger-unit" v-model="filters.unitId" aria-label="流水部门" @change="filters.projectCode = ''">
      <option value="">全部部门</option>
      <option v-for="unit in overview.units" :key="unit.unitId" :value="unit.unitId">{{ unit.unitName }}</option>
    </select>
    <select id="ledger-project" v-model="filters.projectCode" :disabled="!selected" aria-label="流水项目">
      <option value="">{{ selected ? '全部项目' : '选择部门后筛选项目' }}</option>
      <option v-for="item in selected?.projects" :key="item.code" :value="item.code">{{ item.name }} · {{ item.code }}</option>
    </select>
    <select id="ledger-kind" v-model="filters.kind" aria-label="流水类型">
      <option value="">全部操作</option>
      <option v-for="(label, key) in actions" :key="key" :value="key">{{ label }}</option>
    </select>
    <label class="search-box"><Search :size="15" /><input id="ledger-q" v-model="filters.q" type="search" maxlength="60" aria-label="流水关键词" placeholder="单号、项目或部门" /></label>
    <ElButton native-type="submit" type="primary" :loading="busy" id="ledger-search">查询</ElButton>
    <button type="button" class="action-link" @click="reset">重置</button>
  </form>
  <p v-if="failure" class="result-placeholder error" role="alert">{{ failure }}</p>
  <p v-else-if="busy" class="result-placeholder">正在读取流水…</p>
  <template v-else-if="data">
    <ActivityTrend v-if="data.monthly?.length" title="预算流水趋势" :labels="['占用（元）','释放（元）','支出（元）']"
      :points="data.monthly.map(m=>({label:m.month,values:[m.hold/100,m.release/100,m.spend/100]}))" note="按实际发生月汇总全部匹配流水，仅显示有流水的月份。" />
    <p v-if="!data.rows.length" class="result-placeholder">没有符合条件的预算流水。</p>
    <div v-else class="grid-scroll">
      <table class="office-table budget-rows" id="ledger-table">
        <thead><tr><th>采购 / 报账单</th><th>部门 / 项目</th><th>操作</th><th class="money">金额（元）</th>
          <th class="money">操作后项目余额（元）</th><th>操作人 / 时间</th></tr></thead>
        <tbody>
          <tr v-for="row in data.rows" :key="row.id">
            <td><strong>{{ row.claimNo }}</strong><small v-if="row.claimNo.startsWith('CG-')">事前采购</small><small v-else>第 {{ row.revision }} 版</small></td>
            <td>{{ row.projectName }}<small>{{ row.unitName }} · {{ row.projectCode }}</small></td>
            <td><span class="tag" :class="{ in_review: row.kind === 'hold', neutral: row.kind === 'release' }">{{ actions[row.kind] }}</span>
              <small v-if="row.warning" class="warn">提交时预警</small></td>
            <td class="money" data-label="金额（元）">{{ formatAmount(row.amountCents) }}</td>
            <td class="money" data-label="操作后项目余额（元）">{{ formatAmount(row.availableAfterCents) }}</td>
            <td data-label="操作人 / 时间">{{ row.actor }}<small>{{ localTime(row.createdAt) }}</small></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="table-footer">
      <span>共 {{ data.total }} 笔 · 终审扣减将占用转为支出，不重复减少余额。</span>
      <div v-if="data.total > data.size" class="row-actions">
        <button class="icon-link" aria-label="上一页" :disabled="data.page === 1" @click="load(applied, data.page - 1)"><ArrowLeft /></button>
        {{ data.page }} / {{ Math.ceil(data.total / data.size) }}
        <button class="icon-link" aria-label="下一页" :disabled="data.page * data.size >= data.total" @click="load(applied, data.page + 1)"><ArrowRight /></button>
      </div>
    </div>
  </template>
</template>

<style scoped>
#ledger-table :is(td,th):last-child { position: static; box-shadow: none; }
#ledger-table small.warn { color: #986011; }
</style>

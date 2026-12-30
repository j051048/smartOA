<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { RefreshCw } from '@lucide/vue'
import { trial, type Options } from './budgets'
import { formatAmount } from './reimbursement'
import { useBudgetRead } from './budget-read'

const props = defineProps<{ amount: number | null; editing?: boolean; disabled?: boolean; purchase?: boolean; travel?: boolean }>()
const { data, busy, failure, read } = useBudgetRead<Options>()
const code = defineModel<string>({ default: '' })
const project = computed(() => data.value?.projects.find(item => item.code === code.value))
const result = computed(() => project.value && props.amount && data.value
  ? trial(project.value.balance, props.amount, data.value.warningPercent) : undefined)

async function refresh() {
  await read('budgets/options')
  if (!project.value && !props.editing) code.value = data.value?.projects.length === 1 ? data.value.projects[0].code : ''
}
onMounted(refresh)
defineExpose({ data, busy, refresh, project })
</script>

<template>
  <div v-if="busy || failure || data?.required" class="trial" aria-live="polite">
    <div class="row-actions">
      <strong>项目经费{{ editing && data ? ' · ' + data.year + ' 年度' : '试算' }}</strong>
      <button type="button" class="text-link" :disabled="busy || disabled" @click="refresh"><RefreshCw :size="14" />{{ busy ? '读取中' : '刷新余额' }}</button>
    </div>
    <p v-if="failure" class="hint error">{{ failure }}</p>
    <template v-else-if="data">
      <p v-if="!data.projects.length" class="hint warn">{{ data.year }} 年度本部门暂无可选项目，请联系财务配置后再提交{{ purchase ? '采购申请' : travel ? '差旅申请' : '报账' }}。</p>
      <template v-else>
        <select :id="editing ? 'draft-project' : 'budget-trial'" v-model="code" aria-label="经费项目" :disabled="disabled">
          <option value="">请选择{{ data.year }} 年度项目</option>
          <option v-if="code && !project" disabled :value="code">{{ code }}（项目已不可选，请重新选择）</option>
          <option v-for="item in data.projects" :key="item.code" :value="item.code">{{ item.name }}（{{ item.code }}）</option>
        </select>
        <p v-if="project" class="hint">当前可用 ¥ {{ formatAmount(project.balance.availableCents) }}
          <template v-if="result && result.after >= 0"> · 预计剩余 ¥ {{ formatAmount(result.after) }}</template></p>
        <p v-if="result && result.after < 0" class="hint error">超预算 ¥ {{ formatAmount(-result.after) }}，此项目无法提交。</p>
        <p v-else-if="result?.warn" class="hint warn">预计使用率达到或超过 {{ data.warningPercent }}% 预警线。</p>
        <p class="hint" v-if="travel">提交差旅申请后按预计总额预占经费。借款和报账沿用该额度。</p>
        <p class="hint" v-else-if="purchase">试算不占额度。提交采购申请后预占项目经费，转报账时沿用这笔额度。</p>
        <p class="hint" v-else>试算和保存草稿均不占用额度，实际余额以正式提交时为准。</p>
      </template>
    </template>
  </div>
</template>

<style scoped>
.trial { border-top: 1px solid var(--line); margin-top: 16px; padding-top: 14px; }
.row-actions { justify-content: space-between; }
select { width: 100%; height: 38px; border: 1px solid #d6e1e5; border-radius: 8px; padding: 0 9px; margin-top: 12px; background: white; }
</style>

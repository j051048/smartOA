<script setup lang="ts">
import { computed } from 'vue'
import type { BudgetOptions, Project, estimateBudget } from '@/budget'
import { formatCents } from '@/domain'

const props = defineProps<{
  budget?: BudgetOptions
  project?: Project
  amountCents: number
  estimate?: ReturnType<typeof estimateBudget>
  issue: string
  stale: boolean
  disabled: boolean
  loading: boolean
}>()
const emit = defineEmits<{ select: [string]; refresh: [] }>()
const choices = computed(() => props.budget?.projects ?? [])
const labels = computed(() => choices.value.map(p => p.name + ' · ' + p.code))
const index = computed(() => choices.value.findIndex(p => p.code === props.project?.code))

function picked(event: { detail: { value: string | number } }) {
  const item = choices.value[Number(event.detail.value)]
  if (item) emit('select', item.code)
}
</script>

<template>
  <view class="between">
    <view class="heading">经费项目</view>
    <button id="budget-refresh" class="link" :disabled="disabled || loading" hover-class="pressed" @tap="emit('refresh')">
      {{ loading ? '更新中…' : '刷新余额' }}
    </button>
  </view>
  <template v-if="budget">
    <view class="hint wrap">{{ budget.year }} 年度 · {{ budget.unitName }}{{ budget.version ? ' · V' + budget.version : '' }}</view>
    <picker v-if="choices.length > 4" id="budget-picker" mode="selector" :range="labels"
      :value="index < 0 ? 0 : index" :disabled="disabled || loading" @change="picked">
      <view class="between budget-option">
        <text class="wrap">{{ index < 0 ? '请选择经费项目' : labels[index] }}</text>
        <view class="chevron" />
      </view>
    </picker>
    <template v-else>
      <button v-for="item in choices" :key="item.code" class="budget-option between" :data-project-code="item.code"
        :class="{ selected: project?.code === item.code }" :disabled="disabled || loading" hover-class="pressed"
        @tap="emit('select', item.code)">
        <view class="wrap">
          <view>{{ item.name }}</view>
          <view class="address">{{ item.code }}</view>
        </view>
        <view class="right">
          <view>¥{{ formatCents(item.balance.availableCents) }}</view>
          <view class="address">{{ project?.code === item.code ? '已选 · 可用' : '可用' }}</view>
        </view>
      </button>
    </template>
    <view v-if="project && estimate && !loading" class="metrics">
      <view class="between"><text>项目额度</text><text>¥{{ formatCents(project.balance.limitCents) }}</text></view>
      <view class="between"><text>已扣减</text><text>¥{{ formatCents(project.balance.spentCents) }}</text></view>
      <view class="between"><text>审批中占用</text><text>¥{{ formatCents(project.balance.heldCents) }}</text></view>
      <view class="between"><text>当前可用</text><text>¥{{ formatCents(project.balance.availableCents) }}</text></view>
      <view v-if="amountCents && !estimate.exceeded" id="budget-after" class="between link after">
        <text>占用后预计余额</text><text>¥{{ formatCents(estimate.after) }}</text>
      </view>
      <view v-if="estimate.warning" id="budget-warning" class="notice warning">
        {{ amountCents ? '本次占用后，' : '' }}项目使用率达到 {{ budget.warningPercent }}% 预警线，请核对后提交。
      </view>
      <view v-else-if="!issue" class="hint tip">预警线 {{ budget.warningPercent }}% · 提交时占用，终审扣减，退回释放。</view>
    </view>
  </template>
  <view v-if="issue && (loading || (choices.length && !project && !stale))" class="hint tip">{{ issue }}</view>
  <view v-else-if="issue" id="budget-error" class="error">{{ issue }}</view>
</template>

<style scoped>
.budget-option { width: 100%; text-align: left; margin-top: 18rpx; padding: 18rpx 22rpx; border: 1px solid var(--line); border-radius: 16rpx; gap: 18rpx; }
.budget-option.selected { background: var(--mist); color: var(--brand); border-color: var(--brand); font-weight: 600; }
.chevron { flex-shrink: 0; }
.right { flex-shrink: 0; text-align: right; }
.metrics { margin-top: 22rpx; font-size: 26rpx; font-variant-numeric: tabular-nums; line-height: 1.9; }
.after { margin-top: 12rpx; padding-top: 12rpx; border-top: 1px solid var(--line); flex-wrap: wrap; }
.tip { margin-top: 12rpx; }
</style>

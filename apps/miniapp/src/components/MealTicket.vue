<script setup lang="ts">
import { mealNames, mealPeriods, mealPostNames, type MealShift } from '../../../shared/meals'
import { openMeal } from '@/routing'
import { mealStatus } from '@/meals'

defineProps<{ row: MealShift }>()
</script>

<template>
  <button class="card ticket" :data-meal-id="row.id" hover-class="pressed" @tap="openMeal(row.id)">
    <view class="row">
      <view class="summary">
        <view class="heading wrap">{{ row.hall }} · {{ mealNames[row.meal] }}</view>
        <view class="address">{{ row.date }}　{{ mealPeriods[row.meal] }}</view>
      </view>
      <text class="state" :class="{ rejected: row.overdue || row.conflict || row.state === 'missed' || (row.state === 'abnormal' && row.caseState !== 'done'), archived: row.state === 'submitted' || row.caseState === 'done' }">{{ mealStatus(row) }}</text>
      <view class="chevron" />
    </view>
    <view class="between foot">
      <text class="address">{{ row.mine ? '本人 · ' : row.person ? row.person + ' · ' : '' }}{{ mealPostNames[row.post] || '陪餐' }}{{ row.changes ? ' · 已换班' : '' }}{{ row.reminders ? ' · 提醒 ' + row.reminders + ' 次' : '' }}</text>
      <text class="link">{{ row.canSubmit ? '填写记录' : row.canRemind ? '查看并催交' : row.caseId ? '跟踪问题' : '查看详情' }}</text>
    </view>
  </button>
</template>

<style scoped>
@import './request-list.css';
.ticket { margin-top: 18rpx; }
.ticket .row { margin-top: 0; }
.ticket .chevron { margin-left: 12rpx; }
.foot .address { flex: 1; min-width: 0; }
</style>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { request } from './api'
import type { PolicyReminder } from './policies'
import { categories, formatAmount, type Category } from './reimbursement'
defineProps<{ version?: number }>()
const emit = defineEmits<{ open: [category: Category] }>()
const rows = ref<PolicyReminder[]>([])
const failed = ref(false)
let read = 0
async function refresh() {
  const current = ++read
  try {
    const data = await request<PolicyReminder[]>('admin/material-policies/reminders')
    if (current === read) { rows.value = data; failed.value = false }
  } catch { if (current === read) failed.value = true }
}
onMounted(refresh)
defineExpose({ refresh })
</script>
<template>
  <div v-if="failed" role="status">暂时无法读取制度核定提醒。<button class="text-link" @click="refresh">重试</button></div>
  <div v-else-if="rows.length && (!version || version === rows[0].ruleVersion)" id="policy-requests" role="status">
    <strong>教师申请核定 · {{ rows.length }} 个金额档</strong>
    <template v-if="version">
      <div class="row-actions" v-for="item in rows" :key="item.category + item.fromCents">
        <span>{{ categories[item.category] }} · {{ formatAmount(item.fromCents) }} 至 {{ formatAmount(item.toCents) }} · {{ item.requesters }} 位教师</span>
        <button class="text-link" @click="emit('open',item.category)">查看该类别</button>
      </div>
    </template>
    <template v-else>
      <span>相关报账已暂存为草稿。</span>
      <button id="policy-reminder-open" class="text-link" @click="emit('open', rows[0].category)">查看并核定</button>
    </template>
  </div>
</template>
<style scoped>
#policy-requests { padding: 14px 18px; margin-bottom: 14px; border-radius: 10px; color: #814610; background: #fff6e5; }
#policy-requests span { display: inline-block; margin: 4px 12px; }
</style>

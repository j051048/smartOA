<script setup lang="ts">
import { computed, ref } from 'vue'
import { identity } from './approval-center'
import type { MealPerson } from '../../shared/meals'
const props = defineProps<{ id: string; label: string; people: MealPerson[]; except?: number }>()
const value = defineModel<number>({ default: 0 })
const search = ref('')
const candidates = computed(() => props.people.filter(p => p.id !== props.except &&
  (p.id === value.value || [p.name,p.username,p.unit].some(text => text.toLowerCase().includes(search.value.trim().toLowerCase())))))
</script>

<template>
  <div class="person">
    <label :for="id">{{ label }}</label>
    <input v-if="people.length > 12" v-model="search" type="search" :aria-label="'筛选' + label" placeholder="输入姓名、工号或部门筛选" />
    <select :id="id" v-model="value">
      <option :value="0" disabled>{{ candidates.length ? '请选择' + label : '没有可选人员' }}</option>
      <option v-for="p in candidates" :value="p.id" :key="p.id">{{ identity(p) }} · {{ p.unit }}</option>
    </select>
  </div>
</template>
<style scoped>
.person { display:grid; gap:9px; min-width:0; }
label { font-weight:600; }
select { min-width:0; }
</style>

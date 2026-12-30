<script setup lang="ts">
import type { Audience } from './announcements'
import { lastDay } from './schedule'

defineProps<{ prefix:string; audience:Audience; except?:number; suffix?:string }>()
const owner = defineModel<number>('owner',{required:true})
const due = defineModel<string>('due',{required:true})
</script>

<template>
  <div class="assignment">
    <label>责任人
      <select :id="prefix+'owner'+(suffix ?? '')" v-model="owner" required>
        <option disabled :value="0">请选择责任人</option>
        <option v-for="person in audience.users" :key="person.id" :value="person.id" :disabled="person.id===except">
          {{ person.name }} · {{ person.unitName }}
        </option>
      </select>
    </label>
    <label>截止日期（含当日）
      <input :id="prefix+'due'+(suffix ?? '')" v-model="due" required type="date" :min="audience.today" :max="lastDay"/>
    </label>
  </div>
</template>

<style scoped>
.assignment { display:grid; grid-template-columns:minmax(0,1fr) minmax(155px,38%); gap:12px; }
label { display:grid; gap:7px; min-width:0; font-weight:600; }
select,input { min-width:0; max-width:100%; }
@media(max-width:530px) { .assignment { grid-template-columns:minmax(0,1fr); } }
</style>

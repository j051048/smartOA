<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowLeft, CalendarDays, RefreshCw, UserRoundCog } from '@lucide/vue'
import xiaohe from '../../miniapp/src/static/desk-he.png'
import MealDuties from './MealDuties.vue'
import MealShifts from './MealShifts.vue'

import type { Modules } from '../../shared/school-modules'
const props = defineProps<{ modules: Modules; root:boolean; focusId?:number }>()
const emit = defineEmits<{ opened:[]; changed:[]; food:[id:number] }>()
const duties = ref<InstanceType<typeof MealDuties>>()
const shifts = ref<InstanceType<typeof MealShifts>>()
const roster = ref(!props.root || !!props.focusId)
const active = computed(() => roster.value ? shifts.value : duties.value)
function canLeave() { return active.value?.canLeave() ?? true }
async function switchTab(next:boolean) {
  if (next !== roster.value && await canLeave()) roster.value = next
}
watch(() => props.focusId, id => { if (id) roster.value = true })
defineExpose({ canLeave, sync: () => active.value?.sync() })
</script>

<template>
  <section class="hero meal-hero">
    <img :src="xiaohe" alt="众小合" />
    <div>
      <h1>{{ root ? '食安岗位与排班' : '陪餐管理' }}</h1>
      <p v-if="!modules.food">已暂停新增授权和排班，仍可处理在途事项、交接或撤销岗位。</p>
      <p v-else-if="!modules.meals">陪餐排班暂停新增。已排班次仍可办理。</p>
      <p v-else>{{ root ? '分食堂授权、安排替班和陪餐。管理端仅查看岗位与履职进度。'
        : '众小合与你一起记录每餐。发现问题后，可在原记录跟进整改。' }}</p>
    </div>
    <button v-if="!root && modules.food" class="text-link" @click="emit('food',0)"><ArrowLeft :size="16"/>食堂安全</button>
  </section>
  <section class="panel data-panel">
    <div class="panel-title">
      <div class="case-tabs">
        <button v-if="root" id="meal-tab-duties" :aria-pressed="!roster" @click="switchTab(false)"><UserRoundCog :size="17"/>岗位授权</button>
        <button id="meal-tab-shifts" :aria-pressed="roster" @click="switchTab(true)"><CalendarDays :size="17"/>陪餐安排</button>
      </div>
      <button id="meal-refresh" class="text-link" :disabled="active?.busy" @click="active?.sync()"><RefreshCw :size="15"/>刷新</button>
    </div>
    <MealDuties :enabled="modules.food" v-if="root && !roster" ref="duties" @changed="emit('changed')" />
    <MealShifts v-else :enabled="modules.meals" ref="shifts" :root="root" :focus-id="focusId" @changed="emit('changed')" @opened="emit('opened')" @food="id => emit('food',id)" />
  </section>
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.meal-hero { display:flex; align-items:center; background:linear-gradient(115deg,#dcf4e6,#e5f6dc); gap:18px; padding:16px 24px; }
.meal-hero::before { opacity:.19; }
.meal-hero p { max-width:none; margin-top:6px; }
.meal-hero img { width:88px; height:90px; object-fit:contain; }
.meal-hero button { margin-left:auto; white-space:nowrap; background:#ffffffdc; border-radius:10px; padding:10px 14px; }
@media (max-width:760px) {
  .meal-hero { padding:13px; gap:10px; flex-wrap:wrap; }
  .meal-hero img { width:62px; height:68px; }
  .meal-hero div { flex:1; min-width:160px; }
  .meal-hero h1 { font-size:21px; }
  .meal-hero button { margin:0; padding:6px 10px; }
}
</style>

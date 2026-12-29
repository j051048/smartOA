<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { RefreshCw } from '@lucide/vue'
import { request, errorText } from './api'
import { createReadGuard } from './scoped-read'
import { fromFree, hoursLabel, type Availability, type Range, type Venue } from './venues'
const props = defineProps<{ venue: Venue; today: string; start: string; mode: 'meeting'|'booking'; choose?: boolean }>()
const emit = defineEmits<{ pick: [range: Range] }>()
const date = ref(props.start.slice(0,10) || props.today)
const data = shallowRef<Availability>()
const error = ref('')
const guard = createReadGuard()
const groups = computed(() => data.value ? [
  { label:'开放', intervals:data.value.open }, { label:'已占用', intervals:data.value.busy }
] : [])
async function refresh() {
  const ticket = guard.begin()
  error.value = ''
  data.value = undefined
  if (!date.value || date.value < props.today || date.value > '2099-12-31') {
    error.value = '请选择今天至 2099 年底之间的日期。'
    return
  }
  try {
    const item = await request<Availability>('venues/'+props.venue.id+'/availability?date='+date.value,undefined,undefined,ticket.signal)
    if (guard.accepts(ticket)) data.value = item
  } catch (e) { if (guard.accepts(ticket)) error.value = errorText(e) }
}
watch(() => props.start.slice(0,10), d => { if (d) date.value = d })
watch(() => [props.venue.id,props.venue.version,date.value], refresh,{ immediate:true })
onBeforeUnmount(() => guard.cancel())
</script>
<template>
  <section class="availability">
    <header><strong>{{ venue.name }} · {{ venue.capacity }} 人</strong><span>{{ venue.location }}</span></header>
    <p v-if="venue.note" class="hint">{{ venue.note }}</p>
    <details><summary>每周开放时间</summary>
      <p v-for="(hours,i) in venue.hours" :key="i">{{ hoursLabel(hours) }}</p>
    </details>
    <label>查询日期<input :id="mode+'-date'" v-model="date" type="date" :min="today" max="2099-12-31" /></label>
    <div v-if="error" class="error" role="alert">{{ error }}</div>
    <template v-else-if="data">
      <p v-for="group in groups" :key="group.label"><b>{{ group.label }}</b>
        {{ group.intervals.map(x => x.start + '–' + x.end).join('、') || '无' }}</p>
      <div class="free" :id="mode+'-free'">
        <b>空闲</b><span v-if="!data.free.length">当天暂无可用时段</span>
        <button v-for="r in data.free" :key="r.start" type="button" :data-free-start="r.start" :disabled="!choose"
          @click="emit('pick',fromFree(date,r))">{{ r.start }}–{{ r.end }}</button>
      </div>
      <small v-if="choose && data.free.length">点击空闲时段带入起止时间，可再按需调整。</small>
    </template>
    <p v-else>正在查询空闲时段…</p>
    <button type="button" class="text-link" @click="refresh"><RefreshCw :size="14" />刷新时段</button>
  </section>
</template>
<style scoped>
.availability { display:grid; gap:10px; background:#f2f9f8; padding:16px; border-radius:14px; overflow-wrap:anywhere; }
header,.free,label,.text-link { display:flex; gap:9px; align-items:center; flex-wrap:wrap; }
strong,.text-link { color:var(--teal); }
label { font-size:13px; font-weight:600; }
.availability label input[type="date"] { width:170px; height:36px; }
summary { cursor:pointer; color:var(--muted); font-size:13px; }
.availability p,.free { font-size:13px; line-height:1.7; }
b { display:inline-block; width:56px; }
.free { column-gap:4px; }
.free button { padding:4px 9px; border-radius:7px; background:#d9f2eb; color:#006b5d; font-weight:600; }
.free button:not(:disabled):hover { background:var(--teal); color:white; }
.free button:disabled { cursor:default; opacity:1; }
small { color:var(--muted); }
.text-link { font-size:13px; justify-self:start; }
</style>

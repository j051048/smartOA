<script setup lang="ts">
import { computed, ref } from 'vue'
import { Search } from '@lucide/vue'
import { statuses, type Detail, type Status } from './meetings'

const props = defineProps<{ detail: Extract<Detail, { attendees: unknown }> }>()
const labels = { all: '应到', present: statuses.present, late: statuses.late, pending: statuses.pending, absent: statuses.absent }
const filter = ref<Status | 'all'>('all')
const query = ref('')
const rows = computed(() => {
  const q = query.value.trim().toLowerCase()
  return props.detail.attendees.filter(p => (filter.value === 'all' || p.status === filter.value)
    && (p.name + ' ' + p.unitName).toLowerCase().includes(q))
})
</script>

<template>
  <section>
    <header>
      <h3>出勤明细</h3>
      <span>已签到 <b>{{ detail.present + detail.late }}</b> / {{ detail.total }} 人</span>
    </header>
    <div id="meeting-stats">
      <button v-for="(label,key) in labels" :key="key" :data-meeting-filter="key" :aria-pressed="filter === key"
        @click="filter = key">{{ label }}<strong>{{ key === 'all' ? detail.total : detail[key] }}</strong></button>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16" /><input v-model="query" type="search" maxlength="100"
        id="attendee-search" placeholder="搜索姓名或部门" /></label>
      <span>显示 {{ rows.length }} 人 · 导出包含全部参会人</span>
    </div>
    <div class="roster">
      <div v-for="r in rows" :key="r.id" :data-attendee-id="r.id">
        <strong>{{ r.name }}</strong><span>{{ r.unitName }}</span>
        <span :class="r.status">{{ statuses[r.status] }}</span>
        <time>{{ r.signedAt?.replace('T',' ') ?? '—' }}</time>
      </div>
      <p v-if="!rows.length" class="result-placeholder">没有匹配的参会人</p>
    </div>
  </section>
</template>

<style scoped>
section { border-top:1px solid var(--line); padding-top:18px; }
header { display:flex; justify-content:space-between; align-items:center; }
b,.present { color:var(--teal); }
#meeting-stats { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:8px; margin-top:16px; }
#meeting-stats button { background:#f4f7f7; color:#506962; font-size:13px; padding:10px 0; border-radius:10px; }
#meeting-stats button[aria-pressed=true] { background:#f0ecff; color:#504194; box-shadow:inset 0 0 0 1px #b8a8ee; }
#meeting-stats strong { display:block; font-size:21px; margin-top:4px; }
.filters { padding:16px 0; color:var(--muted); }
.roster { max-height:380px; overflow:auto; }
.roster div { display:grid; align-items:center; grid-template-columns:1fr 1fr .7fr auto; gap:10px;
  border-top:1px solid var(--line); padding:15px 6px; font-size:14px; }
time { font-size:13px; text-align:right; color:var(--muted); min-width:150px; font-variant-numeric:tabular-nums; }
.absent { color:#bc3937; }
.late { color:#b6521e; }
@media(max-width:530px) {
  .roster div { grid-template-columns:1fr 1fr auto; }
  time { text-align:left; grid-column:1/-1; }
}
</style>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, ChevronRight, MapPin, Plus, RefreshCw, ScanLine, Search } from '@lucide/vue'
import { useCaseList } from './use-case-list'
import { interval } from './leaves'
import { matches, phases, statuses, type MeetingRow, type HostedRow, type Phase, type Status } from './meetings'
import MeetingDrawer from './MeetingDrawer.vue'

const props = defineProps<{ admin: boolean; focusId?: number }>()
const emit = defineEmits<{ opened: []; changed: []; booking:[id:number]; task:[id:number] }>()
const editor = ref<InstanceType<typeof MeetingDrawer>>()
const phase = ref<Phase | 'all'>('all')
const status = ref<Status | ''>('')
const { loading, failure, keyword, page, scope, visible, pages, rows, read } =
  useCaseList<HostedRow | MeetingRow>(props.admin ? 'meetings/hosted' : 'meetings/mine', () => false, (row, text) =>
    (phase.value === 'all' || phase.value === row.phase) && (!status.value || ('status' in row && row.status === status.value)) && matches(row, text))
const tabs = { all: props.admin ? '我发布的' : '我的会议', open: phases.open, upcoming: phases.upcoming, closed: '已截止' }
const counts = computed(() => {
  const values = { all: scope.value.length, open: 0, upcoming: 0, closed: 0 }
  for (const x of scope.value) values[x.phase]++
  return values
})
watch([phase, status], () => { page.value = 1 })
function refresh() { void read(); emit('changed') }
function focus(id?: number) {
  if (id && editor.value) { void editor.value.show(id); emit('opened') }
}
watch(() => props.focusId, focus)
onMounted(() => focus(props.focusId))
defineExpose({
  canLeave: () => editor.value?.canLeave() ?? true,
  sync: () => { if (!loading.value) void read(true) },
})
</script>

<template>
  <section class="panel data-panel">
    <div class="panel-title">
      <div class="case-tabs">
        <button v-for="(label,key) in tabs" :key="key" :data-meeting-phase="key" :aria-pressed="phase === key"
          @click="phase = key; status = ''">{{ label }}<span>{{ counts[key] }}</span></button>
      </div>
      <ElButton v-if="admin" id="meeting-create" type="primary" @click="editor?.show()"><Plus :size="17"/>创建会议</ElButton>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input id="meeting-search" v-model="keyword" type="search"
        maxlength="100" placeholder="搜索会议、编号、地点或日期" /></label>
      <select v-if="!admin" id="meeting-status" v-model="status" aria-label="出勤状态">
        <option value="">全部出勤状态</option>
        <option v-for="(label,key) in statuses" :key="key" :value="key">{{ label }}</option>
      </select>
      <button class="text-link" id="meeting-list-refresh" :disabled="loading" @click="refresh">
        <RefreshCw :size="15" :class="{spin: loading}"/>刷新
      </button>
    </div>
    <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
    <p v-else-if="loading" class="result-placeholder">正在读取会议…</p>
    <div v-else-if="!rows.length" class="empty">
      <span class="tool"><ScanLine :size="26"/></span>
      <h3>{{ scope.length ? '没有匹配的会议' : admin ? '还未发布会议' : '暂无会议安排' }}</h3>
      <p v-if="scope.length">请切换筛选条件或修改关键词。</p>
      <p v-else>{{ admin ? '点击「创建会议」设置时间、地点和参会人员。' : '收到邀请后，可在这里查阅详情和签到记录。' }}</p>
    </div>
    <div v-else>
      <button v-for="r in rows" :key="r.id" class="case-row" :data-meeting-id="r.id" @click="editor?.show(r.id)">
        <span class="tool"><ScanLine :size="19"/></span>
        <span class="summary">
          <strong>{{ r.title }}</strong>
          <small>{{ interval(r.start, r.end) }}</small>
          <small><MapPin :size="13" /> {{ r.place }} · {{ r.no }}</small>
        </span>
        <span v-if="'total' in r" class="names">
          已签到 {{ r.present + r.late }} / {{ r.total }} 人
          <progress :value="r.present + r.late" :max="r.total" aria-label="签到进度" />
        </span>
        <span v-else class="names">{{ r.unitName }} · {{ r.publisher }}
          <small :class="{late:r.status === 'late' || r.status === 'absent'}">{{ statuses[r.status] }}
            {{ r.signedAt?.replace('T', ' ') }}</small>
        </span>
        <span class="state">
          <span class="tag" :class="{in_review:r.phase === 'open'}">{{ phases[r.phase] }}</span>
          <small>{{ (r.phase === 'upcoming' ? r.opens : r.closes).replace('T', ' ') }} {{ r.phase === 'upcoming' ? '开放' : '截止' }}</small>
        </span>
        <ChevronRight class="next" :size="17"/>
      </button>
      <div class="table-footer">
        <span>共 {{ visible.length }} 场</span>
        <div class="row-actions">
          <button class="icon-link" :disabled="page === 1" aria-label="上一页" @click="page--"><ArrowLeft /></button>
          {{ page }} / {{ pages }}
          <button class="icon-link" :disabled="page === pages" aria-label="下一页" @click="page++"><ArrowRight /></button>
        </div>
      </div>
    </div>
  </section>
  <MeetingDrawer ref="editor" :admin="admin" @booking="emit('booking', $event)" @task="emit('task',$event)" @changed="refresh" />
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.tool { color:#7359cc; background:#f0ecff; }
progress { display:block; width:min(170px,100%); margin-top:6px; height:7px; accent-color:var(--teal); }
@media(min-width:811px) { .case-row { grid-template-columns:auto minmax(0,1.5fr) minmax(0,1fr) auto auto; } }
@media(max-width:810px) { .names { grid-column:1 / -1; } }
@media(max-width:510px) { .case-row { grid-template-columns:1fr; } .state { grid-column:1; grid-row:auto; text-align:left; } }
</style>

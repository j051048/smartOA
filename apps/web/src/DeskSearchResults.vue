<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ChevronRight, RefreshCw, Search } from '@lucide/vue'
import type { Modules } from '../../shared/school-modules'
import { archiveLookup, emptyArchives } from '../../shared/archive-query'
import { request, sessionGeneration } from './api'
import type { DeskRow, Workbench } from './desk'
import type { User } from './office'
import { createReadGuard } from './scoped-read'
import { loadSearch, searchJobs, searchRecords, searchType, searchTypes, selectResults, type SearchType } from './desk-search'

const props = defineProps<{ user: User; data?: Workbench; modules: Modules; query: string; loading: boolean; failure: string }>()
const emit = defineEmits<{ open: [row: DeskRow]; refresh: [] }>()
const reads = createReadGuard()
const type = ref<SearchType | ''>('')
const page = ref(1)
const size = 12
const phase = ref<'idle' | 'loading' | 'partial' | 'ready'>('idle')
const errors = ref<string[]>([])
const history = shallowRef<DeskRow[]>([])
const archive = shallowRef(emptyArchives<DeskRow>())
const lookup = archiveLookup<DeskRow>(state=>{ archive.value=state })
const status = computed(()=>phase.value==='loading'||archive.value.loading?'loading':archive.value.failed?'partial':phase.value)
const active = computed(() => !!props.query.trim() || !!type.value)
const jobs = computed(() => !props.data ? [] : searchJobs(props.user, props.modules, props.data.today,
  path => request(path)))
const groups = computed(() => Array.from(new Set(jobs.value.map(job => job.type))))
const records = computed(() => props.data && !props.failure
  ? searchRecords(props.data, jobs.value, history.value.concat(archive.value.rows)) : [])
const matched = computed(() => selectResults(records.value, props.query, type.value))
const pages = computed(() => Math.max(1, Math.ceil(matched.value.length / size)))
const shown = computed(() => matched.value.slice((page.value - 1) * size, page.value * size))
const results = ref<HTMLElement>()

function move(step: number) {
  page.value += step
  results.value?.scrollIntoView({ block:'start' })
}

function clear() {
  reads.cancel()
  lookup.schedule()
  history.value = []
  errors.value = []
  phase.value = 'idle'
}

async function supplement() {
  if (!active.value || props.loading || props.failure || !props.data || phase.value !== 'idle') return
  phase.value = 'loading'
  const generation = sessionGeneration()
  const ticket = reads.begin()
  const current = () => reads.accepts(ticket) && generation === sessionGeneration()
  const jobs = searchJobs(props.user, props.modules, props.data.today,
    path => request(path, undefined, undefined, ticket.signal))
  const result = await loadSearch(jobs.filter(j=>!j.archive), current)
  if (!result || !current()) return
  history.value = result.rows
  errors.value = result.failed
  phase.value = errors.value.length ? 'partial' : 'ready'
}

watch([() => props.query, type], () => { page.value = 1; void supplement() })
watch(pages, max => { if (page.value > max) page.value = 1 })
watch([jobs, () => props.loading, () => props.failure], () => {
  clear()
  if (type.value && !groups.value.includes(type.value)) type.value = ''
  void supplement()
}, { immediate: true })
watch([() => props.query,type,jobs,() => props.loading,() => props.failure],()=>{
  const enabled=active.value && !props.loading && !props.failure && (!type.value || type.value==='claim')
  lookup.schedule(enabled?jobs.value.find(j=>j.archive)?.archive:undefined,props.query)
},{immediate:true})
onBeforeUnmount(clear)
</script>

<template>
  <section id="desk-results" :data-phase="status" aria-label="业务记录">
    <header>
      <b>业务记录</b>
      <span v-if="active" role="status">{{ loading || status === 'loading' ? '正在查询…' : (archive.more?'已加载 ':'') + matched.length + ' 项' }}</span>
      <button id="search-refresh" :disabled="loading || phase==='loading'" @click="emit('refresh')">
        <RefreshCw :size="14" />刷新
      </button>
    </header>
    <div class="types" role="group" aria-label="业务分类">
      <button data-search-kind="" :aria-pressed="!type" @click="type = ''">全部</button>
      <button v-for="key in groups" :key="key" :data-search-kind="key" :aria-pressed="type === key"
        @click="type = key">{{ searchTypes[key] }}</button>
    </div>
    <div class="hint">仅显示有权查看的记录。日程含个人待办和前后 30 天安排。</div>
    <div v-if="errors.length" class="issue" role="alert">{{ errors.join('、') }}暂未加载，请刷新重试。</div>
    <div v-if="archive.failed" class="issue" role="alert">归档记录暂未加载，请刷新重试。</div>
    <div v-if="failure" class="issue" role="alert">{{ failure }}</div>
    <div v-else-if="!loading && !active" class="empty">
      <Search :size="24" />选择业务，或用空格组合单号、人员和状态
    </div>
    <div v-else-if="!loading && !shown.length && status !== 'loading' && !archive.more" class="empty">当前范围没有匹配的记录</div>
    <div ref="results" class="records">
      <button v-for="row in shown" :key="row.key" :data-search-row="row.key" @click="emit('open', row)">
        <span class="tag">{{ searchTypes[searchType(row)] }}</span>
        <span class="text">
          <strong>{{ row.title }}</strong>
          <small>{{ row.subtitle }}</small>
        </span>
        <span class="state">{{ row.label }}</span><ChevronRight :size="16" />
      </button>
    </div>
    <footer v-if="archive.more && page===pages">
      <button :disabled="archive.loading" @click="lookup.more()">加载更多归档记录</button>
    </footer>
    <footer v-if="pages>1">
      <button :disabled="page===1" @click="move(-1)">上一页</button>
      {{ page }} / {{ pages }}
      <button :disabled="page===pages" @click="move(1)">下一页</button>
    </footer>
  </section>
</template>

<style scoped>
#desk-results { margin-top:18px; font-size:14px; }
header,.types,footer { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
header span,footer,.hint,.empty { color:var(--muted); font-size:13px; }
header button,.types button,footer button { width:auto; padding:6px 10px; gap:4px; font-size:13px; }
header button { margin-left:auto; color:var(--teal); }
.types { margin:9px 0; gap:7px; }
.types button { background:#f3f7f6; border-radius:15px; }
.types button[aria-pressed=true] { color:white; background:var(--teal); }
.hint,.issue { margin:12px 0; line-height:1.6; }
.issue { color:#94430d; background:#fff4e4; padding:10px; border-radius:8px; }
.empty { padding:32px 0; display:grid; justify-items:center; gap:10px; text-align:center; }
.records button { padding-inline:4px; border-top:1px solid var(--line); border-radius:0; }
.tag { background:#e2f5ef; padding:4px 7px; color:#10635c; font-size:12px; border-radius:6px; flex:none; }
.text { min-width:0; flex:1; }
strong,small { display:block; overflow-wrap:anywhere; }
small { line-height:1.5; font-size:12px; }
.state { color:var(--teal); font-size:12px; max-width:28%; }
.records svg { flex:none; }
footer { justify-content:center; margin-top:8px; }
footer button { color:var(--teal); }
@media(max-width:460px) {
  .records button { display:grid; grid-template-columns:auto minmax(0,1fr); gap:7px; }
  .text { grid-row:2; grid-column:1/-1; }
  .state { justify-self:end; max-width:none; }
  .records svg { display:none; }
}
</style>

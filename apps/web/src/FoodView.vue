<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, ChevronRight, ClipboardCheck, MessageSquarePlus, RefreshCw, Search, Soup, Utensils } from '@lucide/vue'
import { errorText, request } from './api'
import { localTime } from './office'
import { createReadGuard } from './scoped-read'
import { foodKeywords, foodRoles } from './food'
import { foodKinds, foodStates, type FoodBoard, type FoodRow } from '../../shared/food'
import FoodDrawer from './FoodDrawer.vue'
import xiaohe from '../../miniapp/src/static/desk-he.png'

import type { Modules } from '../../shared/school-modules'
const props = defineProps<{ modules: Modules; mine: boolean; focusId?: number }>()
const emit = defineEmits<{ opened: []; changed: []; meals: [] }>()
const editor = ref<InstanceType<typeof FoodDrawer>>()
const board = shallowRef<FoodBoard>()
const guard = createReadGuard()
const loading = ref(false)
const failure = ref('')
const hall = ref(0)
const keyword = ref('')
const state = ref('')
const filter = ref<'all' | 'todo' | 'overdue' | 'done'>('all')
const page = ref(1)
const halls = computed(() => board.value?.halls ?? [])
const canInspect = computed(() => halls.value.some(h => h.roles.includes('inspect')))
const scope = computed(() => (board.value?.rows ?? []).filter(row =>
  (!props.mine || row.mine) && (!hall.value || row.hallId === hall.value)))
const done = (r: FoodRow) => ['done', 'recorded'].includes(r.state)
const tabs = computed(() => [
  { key: 'all', name: props.mine ? '我的食安事项' : '全部事项', rows: scope.value },
  { key: 'todo', name: '待我办理', rows: scope.value.filter(r => r.todo) },
  { key: 'overdue', name: '已超时', rows: scope.value.filter(r => r.overdue) },
  { key: 'done', name: '已完成', rows: scope.value.filter(done) },
] as const)
const visible = computed(() => {
  const term = keyword.value.trim().toLowerCase()
  return tabs.value.find(t => t.key === filter.value)!.rows.filter(r =>
    (!state.value || r.state === state.value) && foodKeywords(r).toLowerCase().includes(term))
})
const pages = computed(() => Math.max(1, Math.ceil(visible.value.length / 10)))
const rows = computed(() => visible.value.slice((page.value - 1) * 10, page.value * 10))
const stats = { inspections: '自查', issues: '问题', pending: '办理中', closed: '已办结', overdue: '已超时' }
watch([filter, keyword, state, hall], () => { page.value = 1 })
watch(pages, n => { page.value = Math.min(page.value, n) })

async function read(silent = false) {
  const ticket = guard.begin()
  loading.value = !silent
  try {
    const result = await request<FoodBoard>('food', undefined, undefined, ticket.signal)
    if (!guard.accepts(ticket)) return
    board.value = result
    failure.value = ''
    if (!result.halls.some(h => h.id === hall.value)) hall.value = 0
    focus()
  } catch (e) {
    if (guard.accepts(ticket)) { failure.value = errorText(e); board.value = undefined }
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
function focus() {
  if (props.focusId && board.value && editor.value) {
    void editor.value.show(props.focusId)
    emit('opened')
  }
}
function refresh() { void read(); emit('changed') }
function changed(reset = false) {
  if (reset) { filter.value = 'all'; keyword.value = ''; hall.value = 0; state.value = ''; page.value = 1 }
  refresh()
}
watch(() => props.focusId, focus)
onMounted(() => void read())
onBeforeUnmount(() => guard.cancel())
defineExpose({ canLeave: () => editor.value?.canLeave() ?? true, sync: () => { if (!editor.value?.busy()) void read(true) } })
</script>

<template>
  <section v-if="!mine" class="hero food-hero">
    <img :src="xiaohe" alt="众小合" />
    <div>
      <h1>食堂安全</h1>
      <p>众小合陪你关注用餐环境，跟进每次整改。</p>
    </div>
    <div class="tools">
      <ElButton v-if="modules.food" id="food-feedback" :disabled="!halls.length" type="primary" @click="editor?.create('feedback', hall)">
        <MessageSquarePlus :size="17" />提交反馈
      </ElButton>
      <ElButton v-if="modules.food && canInspect" id="food-inspection" @click="editor?.create('inspection', hall)">
        <ClipboardCheck :size="17" />食堂自查
      </ElButton>
      <ElButton v-if="modules.meals" id="food-meals" @click="emit('meals')">
        <Utensils :size="17" />{{ canInspect ? '陪餐排班' : '陪餐管理' }}
      </ElButton>
    </div>
  </section>

  <div v-if="board" id="food-board">
    <template v-if="!mine">
      <div class="board-heading"><h2>今日公示</h2><span>{{ board.today }} · 下方统计为各食堂累计数据</span></div>
      <div class="halls">
        <section class="panel hall" v-for="entry in halls" :key="entry.id" :data-food-hall="entry.id">
          <div class="top">
            <h3><Soup :size="20" />{{ entry.name }}</h3>
            <span v-for="role in entry.roles" :key="role" class="tag">{{ foodRoles[role] }}</span>
            <button v-if="modules.food && entry.roles.includes('inspect')" class="text-link" :id="'food-publish-' + entry.id"
              @click="editor?.publish(entry)">{{ entry.bulletin ? '更新公示' : '发布公示' }}</button>
          </div>
          <p class="bulletin" :class="{ muted: !entry.bulletin }">{{ entry.bulletin || '今日暂无公示' }}</p>
          <small v-if="entry.publishedAt && entry.bulletin">更新于 {{ localTime(entry.publishedAt) }}</small>
          <div class="stats">
            <div v-for="(name, key) in stats" :key="key">
              <b :data-stat="key" :class="{ late: key === 'overdue' && entry.stats[key] > 0 }">{{ entry.stats[key] }}</b>{{ name }}
            </div>
          </div>
        </section>
      </div>
    </template>
    <section class="panel data-panel">
      <div class="panel-title">
        <div class="case-tabs">
          <button v-for="t in tabs" :key="t.key" :aria-pressed="filter === t.key" :data-food-filter="t.key"
            @click="filter = t.key; state = ''">{{ t.name }}<span>{{ t.rows.length }}</span></button>
        </div>
        <button class="text-link" id="food-refresh" :disabled="loading" @click="refresh">
          <RefreshCw :size="15" :class="{ spin: loading }"/>刷新
        </button>
      </div>
      <div class="filters">
        <label class="search-box"><Search :size="16" />
          <input id="food-search" v-model="keyword" type="search" maxlength="100" placeholder="搜索单号、食堂、分类或整改负责人" />
        </label>
        <select v-model="hall" id="food-filter-hall" aria-label="筛选食堂">
          <option :value="0">全部食堂</option><option v-for="h in halls" :key="h.id" :value="h.id">{{ h.name }}</option>
        </select>
        <select v-model="state" id="food-filter-state" aria-label="筛选状态">
          <option value="">全部状态</option><option v-for="(name, k) in foodStates" :key="k" :value="k">{{ name }}</option>
        </select>
      </div>
      <div v-if="!rows.length" class="empty">
        <span class="tool"><Utensils :size="23" /></span>
        <h3>{{ keyword || state || hall ? '没有匹配的事项' : filter === 'all' ? '暂无食安事项' : '暂无' + tabs.find(t => t.key === filter)?.name + '事项' }}</h3>
        <p v-if="!scope.length && !hall">提交用餐反馈后，可在这里查询进度和办结回复。</p>
        <p v-else>可切换食堂或清空筛选后再查看。</p>
      </div>
      <button v-for="item in rows" :key="item.id" class="case-row" :data-food-id="item.id" @click="editor?.show(item.id)">
        <span class="tool" :class="item.kind">
          <ClipboardCheck v-if="item.kind === 'inspection'" :size="20" /><Soup v-else :size="20" />
        </span>
        <span class="summary">
          <strong>{{ item.title }}</strong>
          <small>{{ item.hall }} · {{ item.no }}</small>
        </span>
        <span class="names">{{ foodKinds[item.kind] }}<small>{{ localTime(item.createdAt) }}</small></span>
        <span class="names">{{ item.worker ? '整改 · ' + item.worker : '' }}
          <small v-if="item.reminders">{{ item.reminders }} 次催办</small>
        </span>
        <span class="state">
          <span class="tag" :class="{ amber:item.todo, rejected:item.overdue, neutral:!item.todo && !done(item) }">{{ foodStates[item.state] }}</span>
          <small :class="{ late:item.overdue }">{{ item.overdue ? '已超时 · ' : '' }}{{ item.dueAt ? localTime(item.dueAt) + ' 到期' : localTime(item.updatedAt) + ' 更新' }}</small>
        </span>
        <ChevronRight class="next" :size="17" />
      </button>
      <div v-if="rows.length" class="table-footer">
        <span>共 {{ visible.length }} 项</span>
        <div class="row-actions">
          <button class="icon-link" :disabled="page === 1" aria-label="上一页" @click="page--"><ArrowLeft /></button>
          {{ page }} / {{ pages }}
          <button class="icon-link" :disabled="page === pages" aria-label="下一页" @click="page++"><ArrowRight /></button>
        </div>
      </div>
    </section>
  </div>
  <div v-else-if="failure" class="panel result-placeholder" role="alert">
    <p class="error">{{ failure }}</p><button class="text-link" @click="refresh">重新加载</button>
  </div>
  <p v-else role="status">正在读取食安事项…</p>
  <FoodDrawer ref="editor" :halls="halls" @changed="changed" />
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.food-hero,.tools,.top,.top h3,.board-heading { display:flex; align-items:center; gap:12px; }
.food-hero { background:linear-gradient(112deg,#def4e8,#e6f6d9); gap:18px; padding:16px 24px; }
.food-hero::before { opacity:.2; }
.food-hero p { max-width:none; margin-top:4px; }
.food-hero img { width:88px; height:90px; object-fit:contain; }
.tools,.top .text-link { margin-left:auto; }
.tools .el-button { height:39px; margin:0; }
.board-heading { margin-bottom:12px; flex-wrap:wrap; }
.board-heading span { font-size:13px; color:var(--muted); }
.halls { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(360px,100%),1fr)); gap:16px; margin-bottom:20px; }
.hall { display:flex; flex-direction:column; padding:14px 21px 16px; }
.top { flex-wrap:wrap; gap:8px; min-height:32px; }
.top h3 { gap:8px; color:#125b48; }
.top .text-link { color:var(--teal); font-weight:600; }
.bulletin { flex:1; white-space:pre-wrap; overflow-wrap:anywhere; margin-top:8px; color:#223b35; }
.muted { color:var(--muted); }
.stats { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); border-top:1px solid var(--line); margin-top:14px; padding-top:13px; }
.stats div { font-size:12px; color:var(--muted); text-align:center; }
.stats div + div { border-left:1px solid var(--line); }
.stats b { display:block; color:var(--teal); font-size:21px; margin-bottom:4px; }
.stats b.late { color:#b5482c; }
.tool { background:#e2f6ec; color:#08775d; }
.tool.inspection { background:#ebf0ff; color:#3964b3; }
.case-row { grid-template-columns:auto minmax(0,1.3fr) minmax(112px,1fr) minmax(0,1fr) minmax(134px,auto) auto; }
@media(max-width:810px) {
  .food-hero { padding:15px; gap:12px; flex-wrap:wrap; }
  .food-hero img { width:64px; height:70px; }
  .food-hero div:nth-child(2) { flex:1; min-width:150px; }
  .food-hero h1 { font-size:21px; }
  .food-hero p { font-size:13px; }
  .tools { width:100%; flex-wrap:wrap; gap:7px; }
  .tools .el-button { flex:1; }
  .case-row { grid-template-columns:1fr auto; gap:6px; }
  .case-row .names { font-size:12px; color:var(--muted); }
  .case-row .names:last-of-type { text-align:right; }
  .state small { max-width:123px; }
  .hall { padding:13px; }
  .case-tabs { gap:15px; }
  .board-heading { gap:7px; }
}
@media(max-width:1040px) {
  .food-hero { flex-wrap:wrap; }
  .tools .el-button { padding:0 10px; }
}
@media(max-width:450px) {
  .tools .el-button { padding:0 7px; }
  .tools .el-button svg { display:none; }
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, CalendarPlus, ChevronRight, Search, Utensils } from '@lucide/vue'
import { mealNames, mealPeriods, shiftStates, type MealBoard } from '../../shared/meals'
import { caseLabel, orderMeals, scheduledLabel } from './meal-ui'
import { errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import MealDrawer from './MealDrawer.vue'

const props = defineProps<{ enabled:boolean; root:boolean; focusId?:number }>()
const emit = defineEmits<{ opened:[]; changed:[]; food:[id:number] }>()
const drawer = ref<InstanceType<typeof MealDrawer>>()
const board = shallowRef<MealBoard>()
const loading = ref(false)
const failure = ref('')
const guard = createReadGuard()
const hall = ref(0)
const query = ref('')
const date = ref('')
const state = ref('')
const mine = ref(false)
const page = ref(1)
const limit = 15
const canPlan = computed(() => board.value?.halls.some(h => h.canPlan))
const canSupervise = computed(() => board.value?.halls.some(h => h.canSupervise))
const managed = computed(() => canPlan.value || canSupervise.value)
const scope = computed(() => (board.value?.shifts ?? []).filter(s => (!hall.value || s.hallId === hall.value) && (!mine.value || s.mine)))
const today = computed(() => scope.value.filter(s => s.date === board.value?.today && s.state !== 'cancelled'))
const badges = computed(() => [
  { key:'', label:'今日安排', total:today.value.length },
  { key:'scheduled', label:'待填报', total:today.value.filter(s => s.state === 'scheduled').length },
  { key:'submitted', label:'正常记录', total:today.value.filter(s => s.state === 'submitted').length },
  { key:'abnormal', label:'异常转办', total:today.value.filter(s => s.state === 'abnormal').length },
])
const matches = computed(() => {
  const term = query.value.trim().toLowerCase()
  return orderMeals(scope.value.filter(s => (!date.value || s.date === date.value) && (!state.value || (state.value === 'active' ? s.state !== 'cancelled' : s.state === state.value))
    && [s.hall, s.person, s.caseNo, String(s.id), mealNames[s.meal]].some(word => word.toLowerCase().includes(term))),board.value?.today ?? '')
})
const pages = computed(() => Math.max(1, Math.ceil(matches.value.length / limit)))
const rows = computed(() => matches.value.slice((page.value - 1)*limit,page.value*limit))
watch([hall,date,state,mine,query], () => { page.value = 1 })
watch(pages, n => { page.value = Math.min(n,page.value) })
function reset() {
  query.value = date.value = state.value = ''
  mine.value = false
  hall.value = 0
  page.value = 1
}
function selectToday(filter:string) {
  query.value = ''
  date.value = board.value?.today ?? ''
  state.value = filter || 'active'
}
function focus() {
  if (props.focusId && board.value && drawer.value) {
    void drawer.value.show(props.focusId)
    emit('opened')
  }
}
async function read(silent=false) {
  if (silent && drawer.value?.busy) return
  const ticket = guard.begin()
  loading.value = !silent
  try {
    const result = await request<MealBoard>('meals',undefined,undefined,ticket.signal)
    if (!guard.accepts(ticket) || (silent && drawer.value?.busy)) return
    board.value = result
    failure.value = ''
    if (hall.value && !result.halls.some(h => h.id === hall.value)) hall.value = 0
    focus()
  } catch (e) {
    if (guard.accepts(ticket)) { failure.value = errorText(e); board.value = undefined }
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
function changed(plan:boolean) {
  if (plan) reset()
  void read()
  emit('changed')
}
watch(() => props.focusId,focus)
onMounted(() => void read())
onBeforeUnmount(() => guard.cancel())
defineExpose({ canLeave: () => drawer.value?.canLeave() ?? true, busy:computed(() => loading.value || drawer.value?.busy), sync: () => read(true) })
</script>

<template>
  <div v-if="board" id="meal-board">
    <div class="summary-bar">
      <div class="title">
        <h2>{{ managed ? '陪餐履职' : '我的陪餐' }}</h2>
        <small>{{ board.today }} · {{ mine ? '仅看我的安排' : board.halls.find(h => h.id === hall)?.name || '全部食堂' }}</small>
      </div>
      <button v-for="b in badges" :key="b.key" :class="{ danger: b.key === 'abnormal' && b.total }" @click="selectToday(b.key)">
        <strong>{{ b.total }}</strong><small>{{ b.label }}</small>
      </button>
      <ElButton v-if="enabled && canPlan" id="meal-plan" type="primary" @click="drawer?.create(hall,date)"><CalendarPlus :size="17"/>新增排班</ElButton>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input id="meal-search" type="search" v-model="query"
        :placeholder="canPlan ? '搜索姓名、食堂或餐次' : '搜索食堂、餐次或编号'" /></label>
      <select v-model="hall" aria-label="筛选食堂"><option :value="0">全部食堂</option>
        <option v-for="h in board.halls" :key="h.id" :value="h.id">{{ h.name }}</option>
      </select>
      <input v-model="date" type="date" aria-label="陪餐日期" />
      <select v-model="state" aria-label="筛选状态"><option value="">全部状态</option><option value="active">排除已取消</option>
        <option v-for="(label,k) in shiftStates" :key="k" :value="k">{{ label }}</option>
      </select>
      <button v-if="managed && !root" class="text-link" @click="mine = !mine">{{ mine ? '查看全部' : '只看我的' }}</button>
      <button v-if="query || hall || date || state" class="text-link" @click="reset">清空筛选</button>
    </div>
    <button class="case-row" v-for="s in rows" :key="s.id" :id="'meal-row-'+s.id" :data-meal-state="s.state" @click="drawer?.show(s.id)">
      <span class="tool"><Utensils :size="20"/></span>
      <span class="summary">
        <strong>{{ s.hall }} · {{ mealNames[s.meal] }}</strong>
        <small>{{ s.date }}　{{ mealPeriods[s.meal] }}</small>
      </span>
      <span class="names">{{ s.mine ? '本人陪餐' : s.person || '陪餐安排' }}<small>班次 #{{ s.id }}</small></span>
      <span class="names">{{ s.caseNo || '' }}<small>{{ caseLabel(s) }}</small></span>
      <span class="state"><span class="tag" :class="{ rejected: s.overdue || s.state==='missed', amber:s.todo, neutral:s.state==='cancelled' }">
        {{ scheduledLabel(s) }}</span>
        <small v-if="s.canSubmit">今天可填报</small><small v-else-if="s.reminders">已提醒 {{ s.reminders }} 次</small>
      </span>
      <ChevronRight class="next" :size="17"/>
    </button>
    <div v-if="!rows.length" class="empty">
      <span class="tool"><Utensils :size="22"/></span><h3>{{ board.shifts.length ? '没有匹配的陪餐安排' : '暂无陪餐安排' }}</h3>
      <p>{{ board.shifts.length ? '请更换筛选条件' : enabled && canPlan ? '选择「新增排班」安排陪餐人员和餐次' : '陪餐当天，个人班次会进入工作台待办' }}</p>
    </div>
    <div v-else class="table-footer">
      <span>共 {{ matches.length }} 项</span>
      <div class="row-actions"><button class="icon-link" :disabled="page===1" aria-label="上一页" @click="page--"><ArrowLeft /></button>
        {{ page }} / {{ pages }}<button class="icon-link" :disabled="page===pages" aria-label="下一页" @click="page++"><ArrowRight /></button>
      </div>
    </div>
  </div>
  <div v-else-if="failure" class="empty error" role="alert">{{ failure }}</div>
  <div v-else class="empty">正在读取陪餐安排…</div>
  <MealDrawer ref="drawer" :root="root" :board="board" @changed="changed" @food="id => emit('food',id)" />
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.summary-bar { display:flex; align-items:center; gap:12px; background:linear-gradient(110deg,#f0f8f4,#f9fcfb); padding:20px 24px; }
.summary-bar .title { flex:1 0 auto; }
.summary-bar button:not(.el-button) { flex:1; border-left:1px solid #dcebe5; min-width:0; }
.summary-bar strong { color:var(--teal); font-size:24px; }
.summary-bar .danger strong { color:#a85619; }
.summary-bar button:hover small { color:var(--teal); }
.tool { color:#08775d; background:#e2f6ec; }
.neutral { background:#eff3f3; color:#526868; }
.case-row { grid-template-columns:auto minmax(192px,1.4fr) minmax(0,1fr) minmax(0,1fr) minmax(92px,auto) auto; }
@media(max-width:850px) {
  .case-row { grid-template-columns:1fr auto; gap:10px; }
  .summary-bar { gap:9px; flex-wrap:wrap; padding:14px; }
  .summary-bar .title { flex-basis:100%; display:flex; align-items:center; justify-content:space-between; }
  .summary-bar button:nth-child(2) { border-left:0; }
  .summary-bar .el-button { width:100%; }
  .tool,.next { display:none; }
  .state { grid-column:2; grid-row:1; }
}
</style>

<script setup lang="ts">
import { computed, ref, watch, type Component } from 'vue'
import { ArrowLeft, ArrowRight, CalendarCheck, CalendarClock, CalendarDays, CheckCheck, ChevronRight, ClipboardCheck, FilePenLine, Inbox, Landmark, Megaphone, RefreshCw, ScanLine, Search, Undo2, Wrench } from '@lucide/vue'
import { findRows, ongoing, preview, priorityQueues, type DeskRow, type Workbench } from './desk'
import DeskCalendar from './DeskCalendar.vue'
import { permissions, roles, type User } from './office'
import { Luggage, ShoppingBasket, Soup, Utensils } from '@lucide/vue'
import { foodAccess } from './food'
import partners from '../../miniapp/src/static/desk-partners.png'
import { greeting, recentDraft } from '../../shared/teacher-entry'
import { categories } from './reimbursement'

const props = defineProps<{
  user: User; data?: Workbench; loading: boolean; failure: string; mode: 'home' | 'todo' | 'progress'; points?: number
  services: Array<{key: string; label: string; icon: Component; tone: string}>
}>()
const emit = defineEmits<{ service: [key: string]; open: [row: DeskRow]; refresh: []; day: [date: string]; leave: [id: number]; resume: [id: number] }>()
const calendar = ref<InstanceType<typeof DeskCalendar>>()
const full = computed(() => props.mode !== 'home')
const progress = computed(() => props.mode === 'progress')
const view = ref<'todo' | 'mine'>('todo')
const kind = ref('')
const query = ref('')
const page = ref(1)
const { teacher, reviewer, repairs, leaves, business, admin } = permissions(props.user)
const hasFood = foodAccess(props.user)
const foodFilter = hasFood ? [{ key: 'food', name: '食堂安全' }] : []
const expanded = ref(false)
const personal = computed(() => !teacher && hasFood && view.value === 'mine')
function seeAll() {
  if (personal.value) expanded.value = !expanded.value
  else emit('service', view.value)
}
const kinds = progress.value ? [
  { key: '', name: '全部' },
  ...(teacher ? [{ key: 'application', name: '报账' }, { key: 'leave', name: '请假' }, { key: 'repair', name: '报修' }] : []),
  ...(business ? [{ key: 'booking', name: '场馆预约' }] : []),
  ...(teacher ? [{ key: 'purchase', name: '采购' }, { key:'travel', name:'差旅' }] : []),
  ...foodFilter,
] : [
  { key: '', name: '全部' },
  ...(business ? [{ key: 'meeting', name: '会议签到' }] : []),
  ...(admin || business ? [{ key:'followup', name:admin ? '会议督办' : '会议待办' }] : []),
  ...(business ? [{ key: 'announcement', name: '通知回执' }] : []),
  ...(admin || business ? [{ key: 'booking', name: '场馆预约' }] : []),
  ...(leaves ? [{ key: 'leave', name: '请假与销假' }] : []),
  ...(repairs ? [{ key: 'repair', name: '报修工单' }] : []),
  ...(hasFood ? [{ key: 'meal', name: '陪餐记录' }] : []),
  ...(hasFood ? [{ key:'travel', name:'差旅与借款' }] : []),
  ...(hasFood ? [{ key: 'purchase', name: '采购与对账' }] : []),
  ...foodFilter,
  ...(reviewer ? [{ key: 'approval', name: '待我审批' }] : []),
  ...(teacher ? [{ key: 'return', name: '退回补件' }] : []),
  { key: 'task', name: '个人日程' },
]
const icon = { task: CalendarCheck, return: Undo2, approval: ClipboardCheck, application: FilePenLine, repair: Wrench, leave: CalendarClock, announcement: Megaphone, meeting: ScanLine, followup: CheckCheck, booking: Landmark, food: Soup, meal: Utensils, travel: Luggage, purchase: ShoppingBasket }
const lists = computed(() => priorityQueues(props.data))
const todo = computed(() => lists.value.todo.length)
const active = computed(() => ongoing(lists.value.mine))
const source = computed(() => progress.value ? active.value : lists.value[view.value])
const filtered = computed(() => findRows(source.value, query.value, kind.value))
const limit = computed(() => full.value ? 12 : 4)
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / limit.value)))
const rows = computed(() => !full.value ? personal.value && expanded.value ? filtered.value
  : view.value === 'mine' ? preview(filtered.value) : filtered.value.slice(0,4)
  : filtered.value.slice((page.value - 1) * limit.value, page.value * limit.value))
watch([kind, query, view], () => { page.value = 1 })
watch(pages, value => { page.value = Math.min(page.value, value) })
const day = computed(() => {
  const today = props.data?.today
  const date = today ? new Date(today + 'T00:00:00Z') : new Date(Date.now() + 8 * 3600000)
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', timeZone: 'UTC' })
})
const recent = computed(() => teacher && recentDraft(props.data?.latestDraft,categories,props.data?.today))
function refresh() {
  emit('refresh')
  calendar.value?.refresh()
}
defineExpose({ canLeave: () => calendar.value?.canLeave() ?? true, refreshCalendar: () => calendar.value?.refresh() })
</script>

<template>
  <div class="desk">
    <template v-if="!full">
      <section class="welcome">
        <img class="partners" :src="partners" alt="众小科与众小合" />
        <div class="today"><CalendarDays :size="15" />{{ day }}<span>{{ user.unitName }}</span></div>
        <h1 :title="user.name">{{ greeting() }}，{{ user.name }}</h1>
        <div class="identity">{{ user.roles.map(r => roles[r]).join(' · ') }}</div>
        <div v-if="data" class="stats" aria-label="个人工作概览">
          <button id="desk-count-todo" @click="emit('service', 'todo')">
            <b>{{ todo }}</b>待我处理<ChevronRight :size="14" />
          </button>
          <button id="desk-count-progress" v-if="business || hasFood" @click="emit('service', 'progress')">
            <b>{{ active.length }}</b>申请进行中<ChevronRight :size="14" />
          </button>
          <button id="desk-count-calendar" @click="emit('day', data.today)">
            <b>{{ data.todayCount }}</b>今日日程<ChevronRight :size="14" />
          </button>
          <button v-if="teacher && !reviewer" id="home-scan" @click="emit('service','scan')">
            <ScanLine :size="22" />发票扫描
          </button>
          <button id="desk-count-agents" v-else-if="points !== undefined" @click="emit('service', 'agents')">
            <b>{{ points }}</b>可用积分<ChevronRight :size="14" />
          </button>
        </div>
        <p v-else role="status">{{ failure ? '工作台数据暂时不可用' : '正在读取工作概览…' }}</p>
      </section>
      <section class="panel shortcuts" aria-label="常用服务">
        <div class="bar">
          <h2>常用服务</h2>
          <button id="desk-search-records" @click="emit('service','search')">
            <Search :size="15" />跨业务搜索
          </button>
          <button id="desk-refresh" :disabled="loading" @click="refresh">
            <RefreshCw :size="14" :class="{spin: loading}" />刷新
          </button>
          <button id="desk-apps" @click="emit('service','apps')">全部应用<ChevronRight :size="15" /></button>
        </div>
        <div class="services" :style="{ '--items': services.length }">
          <button v-for="entry in services" :key="entry.key" :id="'service-' + entry.key" @click="emit('service', entry.key)">
            <span class="app-tile" :class="entry.tone"><component :is="entry.icon" :size="24" /></span>
            {{ entry.label }}
          </button>
        </div>
        <button v-if="recent" id="desk-resume" :data-id="recent.id" :disabled="loading" @click="emit('resume',recent.id)">
          <FilePenLine :size="19" /><span><b>{{ recent.title }}</b><small>{{ recent.stamp }}</small></span>
          {{ recent.label }}<ChevronRight :size="16" />
        </button>
      </section>
    </template>
    <div class="desk-content" :class="{ full }">
      <section class="panel feed">
        <div class="bar" v-if="!full">
          <div class="switch">
            <button id="desk-todo" :aria-pressed="view === 'todo'" @click="view = 'todo'">
              我的待办 <span v-if="data">{{ todo }}</span>
            </button>
            <button v-if="business || hasFood" id="desk-mine" :aria-pressed="view === 'mine'" @click="view = 'mine'">我的申请</button>
          </div>
          <button v-if="!personal || filtered.length > 4" id="desk-all" @click="seeAll">{{ personal && expanded ? '收起' : '查看全部' }} <ChevronRight :size="15" /></button>
        </div>
        <div v-else class="bar tools">
          <div class="switch">
            <button v-for="option in kinds" :key="option.key" :data-filter="option.key" :aria-pressed="kind === option.key"
              @click="kind = option.key">{{ option.name }} <span v-if="data">{{ option.key ? source.filter(x=>x.kind === option.key).length : source.length }}</span>
            </button>
          </div>
          <label><Search :size="16" /><input id="desk-filter" v-model="query" type="search" placeholder="搜索事项、单号或地点" maxlength="100" /></label>
          <button id="desk-refresh" :disabled="loading" @click="refresh"><RefreshCw :size="15" :class="{spin: loading}" />刷新</button>
        </div>
        <div v-if="failure" class="blank" role="alert"><p>{{ failure }}</p><button class="text-link" @click="refresh">重新加载</button></div>
        <div v-else-if="!data" class="blank" role="status">正在加载…</div>
        <div v-else-if="!rows.length" class="blank">
          <span class="empty-icon"><CheckCheck v-if="!progress && view === 'todo' && !query" :size="27" /><Inbox v-else :size="27" /></span>
          <h3>{{ query ? '没有匹配的事项' : progress ? '暂无进行中的申请' : view === 'mine' ? '还没有提交过申请' : kind ? '暂无此类待办' : '暂无待办' }}</h3>
          <p v-if="query">试试其他关键词或切换分类。</p>
          <button v-else-if="progress" class="text-link" @click="emit('service', teacher ? 'mine' : admin ? 'food' : 'venues')">
            {{ teacher ? '查看我的申请' : admin ? '查看食安事项' : '查看场馆预约' }} <ArrowRight :size="14" />
          </button>
          <p v-else-if="view === 'mine'">提交申请或食堂反馈后，可在这里查看进度。</p>
          <p v-else-if="!kind">勾选「加入待办」的个人日程会显示在这里。</p>
          <button v-if="!progress && !query && !kind && view === 'todo'" class="text-link" @click="emit('service','create')">添加日程 <ArrowRight :size="14" /></button>
        </div>
        <button v-for="row in rows" v-else :key="row.key" class="desk-row" :data-row="row.key" @click="emit('open', row)">
          <span class="tile" :class="row.kind"><component :is="icon[row.kind]" :size="19" /></span>
          <span class="row-info"><strong>{{ row.title }}</strong><small><b v-if="row.priority && row.priority !== row.label" class="urgency">{{ row.priority }} · </b>{{ row.subtitle }}</small></span>
          <span class="desk-tag" :class="row.kind === 'repair' ? row.item.overdue ? 'return' : 'repair'
            : row.kind === 'food' || row.kind === 'meal' ? row.item.overdue ? 'return' : 'food'
            : row.kind === 'travel' ? ['returned','rejected'].includes(row.item.state) ? 'return' : 'purchase'
            : row.kind === 'purchase' ? row.item.state === 'rejected' ? 'return' : 'purchase'
            : row.kind === 'announcement' ? row.item.overdue ? 'return' : 'announcement'
            : row.kind === 'meeting' ? 'meeting'
            : row.kind === 'followup' ? row.item.overdue || row.item.state==='returned' ? 'return' : 'meeting'
            : row.kind === 'booking' ? row.item.state === 'returned' ? 'return' : 'booking'
            : row.kind === 'leave' ? row.item.state === 'returned' ? 'return' : 'leave'
            : row.kind === 'task' ? row.label === '已过期' ? 'return' : 'task'
            : row.item.canResubmit ? 'return' : row.item.state === 'archived' ? 'archived' : 'approval'">{{ row.label }}</span>
          <ChevronRight class="end" :size="15" />
        </button>
        <div v-if="full && data && rows.length" class="table-footer">
          <span>共 {{ filtered.length }} 项</span>
          <div class="row-actions">
            <button class="icon-link" :disabled="page === 1" aria-label="上一页" @click="page--"><ArrowLeft /></button>
            {{ page }} / {{ pages }}
            <button class="icon-link" :disabled="page === pages" aria-label="下一页" @click="page++"><ArrowRight /></button>
          </div>
        </div>
      </section>
      <DeskCalendar v-if="!full" ref="calendar" mini @changed="emit('refresh')" @more="emit('day', $event)" @leave="emit('leave', $event)" />
    </div>
  </div>
</template>

<style scoped>
.desk, .desk-content { display:grid; gap:20px; min-width:0; }
#desk-resume { display:flex; align-items:center; width:100%; padding:12px 16px; gap:8px; background:#eff8f6; color:var(--teal); border-radius:11px; margin-top:16px; font-size:14px; }
#desk-resume:hover { background:#e1f4ef; }
#desk-resume span { flex:1; min-width:0; text-align:left; }
#desk-resume b { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--ink); }
#desk-resume small { display:block; font-size:12px; color:var(--muted); margin-top:3px; }
.desk-content { grid-template-columns:minmax(0,1.32fr) minmax(344px,1fr); }
.desk-content.full { grid-template-columns:minmax(0,1fr); }
.welcome { position:relative; isolation:isolate; background:linear-gradient(110deg,#e0f5ed 10%,#daf3ef 45%,#cfede8); border-radius:18px; padding:21px 30px; color:#123d3b; overflow:hidden; }
.welcome::before { content:""; position:absolute; z-index:-2; inset:0; background:url("/desk-campus.svg") right bottom / auto 100% no-repeat; mask-image:linear-gradient(to left,black 0 26%,transparent 57%); }
.partners { position:absolute; z-index:-1; right:5%; bottom:3%; max-width:34%; width:auto; height:94%; object-fit:contain; object-position:right bottom; }
.today, .welcome button, .bar, .bar button, .switch, .tools label, .desk-row { display:flex; align-items:center; }
.today, .identity { gap:7px; font-size:13px; color:#436a64; max-width:57%; white-space:nowrap; }
.welcome h1, .today span, .identity { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.today span { border-left:1px solid #a2cfc4; padding-left:11px; margin-left:4px; }
.welcome h1 { font-size:clamp(24px,2.2vw,31px); margin:8px 0 3px; letter-spacing:0; max-width:56%; }
.welcome p { color:#294a47; margin-top:19px; min-height:32px; }
.stats { display:flex; align-items:center; margin-top:13px; }
.stats button { color:#325c58; font-size:14px; padding:4px 18px; position:relative; white-space:nowrap; }
.stats button:first-child { padding-left:0; }
.stats button + button::before { content:""; position:absolute; left:0; height:20px; width:1px; background:#abd5ca; }
.stats b { color:var(--teal); font-size:24px; line-height:1.1; margin-right:9px; font-variant-numeric:tabular-nums; }
.stats svg { margin-left:4px; color:#608b82; }
.stats button:hover { color:var(--teal); text-decoration:underline; text-underline-offset:4px; }
.stats:has(#desk-count-agents,#home-scan) { width:fit-content; max-width:62%; }
.stats:has(#desk-count-agents,#home-scan) button { padding-right:10px; font-size:13px; }
.stats:has(#desk-count-agents,#home-scan) button + button { padding-left:10px; }
.stats:has(#desk-count-agents,#home-scan) svg { display:none; }
@media (max-width:1170px) {
  .stats:has(#desk-count-agents,#home-scan) button { flex-direction:column; gap:2px; }
  .stats:has(#desk-count-agents,#home-scan) b { margin-right:0; }
}
#home-scan { color:var(--teal);font-weight:600;gap:6px }
.stats button#home-scan svg { display:block;color:inherit;margin:0;flex-shrink:0 }
.shortcuts { padding:16px 23px 12px; }
.shortcuts h2 { margin-right:auto; }
#desk-search-records { color:var(--teal); font-weight:600; }
.urgency { color:#b1541d; font-weight:600; }
#desk-apps { color:var(--teal); font-weight:600; padding-left:12px; }
#desk-apps:hover { text-decoration:underline; text-underline-offset:4px; }
.bar { justify-content:space-between; gap:12px; }
.bar button { gap:5px; font-size:13px; color:#647e7a; min-height:28px; }
.bar button:hover { color:var(--teal); }
.services { display:grid; grid-template-columns:repeat(var(--items),minmax(0,1fr)); margin-top:6px; }
.services button { display:grid; justify-items:center; align-content:start; gap:9px; border-radius:12px; padding:9px 4px; font-size:14px; }
.services button:hover { background:#f5faf8; color:var(--teal); }
.tile,.empty-icon { width:48px; height:48px; display:grid; place-items:center; border-radius:15px; background:#e1f5e9; color:#087963; flex:none; }
.approval,.leave { color:#386fd7; background:#e9f0ff; }
.repair,.purchase,.travel { color:#b55a17; background:#fff0de; }
.announcement { color:#6c51ac; background:#f1eaff; }
.return { color:#d85143; background:#ffede8; }
.task,.meeting { color:#7359cc; background:#f0ecff; }
.booking { color:#008a96; background:#ddf5f4; }
.food,.meal { color:#137353; background:#def6e7; }
.tools .switch { max-width:100%; overflow:auto; }
.tools .switch button { flex-shrink:0; }
.feed { min-width:0; padding:0 23px 8px; }
.feed .bar { min-height:63px; border-bottom:1px solid var(--line); }
.switch { gap:22px; }
.switch button { font-size:16px; color:var(--muted); min-height:61px; position:relative; }
.switch button[aria-pressed=true] { color:var(--teal); font-weight:650; }
.switch button[aria-pressed=true]::after { content:""; height:3px; background:currentColor; position:absolute; inset:auto 0 -1px; }
.switch span { font-size:12px; border-radius:12px; background:#edf3f0; padding:2px 7px; }
.switch button[aria-pressed=true] span { background:#dcf5ed; }
.tools { flex-wrap:wrap; padding-block:5px; }
.tools label { border:1px solid var(--line); min-height:36px; border-radius:9px; gap:6px; color:var(--muted); padding:0 11px; margin-left:auto; }
.tools input { border:0; width:185px; outline:none; }
.tools label:focus-within { border-color:var(--teal); }
.desk-row { padding:16px 0; width:100%; gap:12px; text-align:left; }
.desk-row + .desk-row { border-top:1px solid #edf1f0; }
.desk-row:hover strong { color:var(--teal); text-decoration:underline; }
.desk-row .tile { width:37px; height:37px; border-radius:11px; }
.row-info { min-width:0; flex:1; }
.row-info strong,.row-info small { display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.row-info strong { font-size:15px; font-weight:580; }
.row-info small { font-size:13px; color:var(--muted); margin-top:6px; }
.end { color:#9eaead; }
.desk-tag { font-size:12px; padding:4px 7px; border-radius:7px; white-space:nowrap; }
.desk-tag.return { color:#b84230; }
.desk-tag.archived { color:var(--teal); background:#e4f5ee; }
.blank { display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; gap:10px; padding:30px 4px; min-height:240px; }
.blank p { font-size:13px; }
.blank button { color:var(--teal); }
@media(max-width:1200px) {
  .welcome::before { background-size:64% auto; }
  .stats button { padding-inline:12px; }
  .stats b { font-size:22px; }
  .desk-content { gap:15px; }
  .feed { padding-inline:16px; }
  .services button { font-size:13px; }
}
@media(max-width:1040px) {
  .services { grid-template-columns:repeat(4,minmax(0,1fr)); }
  .tools .switch { width:100%; overflow:auto; }
  .tools .switch button { flex-shrink:0; min-height:40px; }
  .tools label { margin-left:0; flex:1; }
  .tools input { width:100%; }
}
@media(max-width:840px) {
  .desk-content { grid-template-columns:minmax(0,1fr); }
  .desk { gap:14px; }
}
@media(max-width:720px) {
  .welcome { padding:18px 16px 0; }
  .welcome::before { background-size:auto 100%; bottom:60px; mask-image:linear-gradient(to left,black,transparent 62%); }
  .partners { right:4%; bottom:62px; height:106px; max-width:39%; }
  .today, .identity { font-size:12px; max-width:61%; }
  .today span { display:none; }
  .welcome h1 { max-width:61%; font-size:21px; }
  .stats, .welcome p { background:#fafffd; margin:19px -16px 0; border:1px solid #deede7; border-radius:0 0 18px 18px; padding:7px 0; text-align:center; }
  .stats button, .stats button:first-child { padding:1px; flex:1; flex-direction:column; justify-content:center; font-size:12px; gap:2px; }
  .stats b { font-size:20px; margin:0; }
  .stats svg { display:none; }
  .stats:has(#desk-count-agents,#home-scan) { width:auto; max-width:none; }
  .stats:has(#desk-count-agents,#home-scan) button, .stats:has(#desk-count-agents,#home-scan) button + button { padding:1px; font-size:12px; }
}
@media(max-width:600px) {
  .shortcuts .bar { gap:8px; flex-wrap:wrap; }
  .shortcuts .bar h2 { font-size:15px; }
  .shortcuts .bar button { font-size:12px; gap:3px; }
  #desk-apps { padding-left:0; }
  .shortcuts { padding:14px 8px 9px; }
  .shortcuts .bar { padding-inline:8px; }
  .services { margin-top:3px; }
  .services button { font-size:12px; }
  .app-tile { width:42px; height:42px; }
  .feed .bar { min-height:54px; }
  .switch { gap:13px; }
  .switch button { font-size:14px; min-height:54px; }
  .desk-row { gap:8px; }
  .row-info strong { font-size:14px; }
  .row-info small { font-size:12px; }
  .end { display:none; }
}
</style>

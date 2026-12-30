<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { Activity, ArrowUpRight, CalendarPlus, CheckCircle2, ChevronRight, CircleAlert, Cpu, Files, Grid2X2, ListChecks, RefreshCw, UserPlus, Users, Wallet, Workflow } from '@lucide/vue'
import { request } from './api'
import { commercialPath, points, poolStatus, type BillingTab, type Board } from './school-billing'
import { priorities, type SchoolSummary } from './admin-summary'
import { localTime } from './office'

defineProps<{count?:number}>()
const emit=defineEmits<{open:[key:string,unit?:number,tab?:BillingTab];refresh:[];school:[name:string]}>()
type Health={status:'ok'|'degraded';database:boolean;ocr:boolean;risk:boolean;alerts:string[]}
const summary=shallowRef<SchoolSummary>(), health=shallowRef<Health>(), board=shallowRef<Board>()
const pool=computed(()=>board.value && poolStatus(board.value))
const checks=computed(()=>priorities(summary.value,health.value?.status,pool.value?.alert))
const controller=new AbortController(), busy=ref(false)
const actions=[
  ['import','导入教职工',UserPlus],['approvals','审批流程',Workflow],['policies','材料制度',Files],
  ['models','模型管理',Cpu],['create','新建日程',CalendarPlus],['apps','全部应用',Grid2X2],
] as const
async function load(){
  if(busy.value)return
  busy.value=true
  const read=<T,>(path:string)=>request<T>(path,undefined,undefined,controller.signal).catch(()=>undefined)
  const [school,runtime,usage]=await Promise.all([read<SchoolSummary>('admin/console'),read<Health>('admin/runtime-health'),read<Board>(commercialPath)])
  if(controller.signal.aborted)return
  emit('school',school?.school??'')
  summary.value=school;health.value=runtime;board.value=usage;busy.value=false
}
onMounted(load)
onUnmounted(()=>controller.abort())
</script>
<template>
  <section id="admin-overview" :aria-busy="busy">
    <div class="panel welcome">
      <div>
        <p>学校管理控制台</p>
        <h1>{{ summary?.school || (busy?'正在读取学校信息…':'学校信息待核验') }}</h1>
      </div>
      <button class="reload" :disabled="busy" @click="load();emit('refresh')"><RefreshCw :size="15" :class="{spin:busy}"/>刷新</button>
    </div>
    <div class="panel metrics">
      <button id="admin-staff" @click="emit('open','users')"><span><Users/>启用账号</span><strong>{{ summary?.staff ?? '—' }}</strong><small>{{ summary?.units ?? '—' }} 个部门</small></button>
      <button @click="emit('open','onboarding')"><span><Workflow/>审批异常涉及教师</span><strong :class="{warn:summary?.affected}">{{ summary?.affected ?? '—' }}</strong><small>共 {{ summary?.teachers ?? '—' }} 名报账教师</small></button>
      <button @click="emit('open','policies')"><span><Files/>已核定金额档</span><strong>{{ summary?.confirmed ?? '—' }} <em>/ {{ summary?.bands ?? '—' }}</em></strong><small>{{ !summary?'待核验':summary.formal?'正式制度':'试用制度' }}</small></button>
      <button id="desk-todo" @click="emit('open','todo')"><span><ListChecks/>我的待办</span><strong id="desk-count-todo">{{ count ?? '—' }}</strong><small>进入待办中心 →</small></button>
    </div>
    <div class="admin-columns">
      <article class="panel priorities">
        <div class="row"><h2>优先处理</h2><button class="link" @click="emit('open','onboarding')">开校检查<ChevronRight/></button></div>
        <p v-if="busy && !summary">正在检查人员、制度和审批流程…</p>
        <template v-else>
          <button v-for="c in checks" :key="c.title" class="check" @click="emit('open',c.key,c.unit)">
            <CircleAlert :size="18"/><span><b>{{ c.title }}</b><small>{{ c.detail }}</small></span><ChevronRight :size="16"/>
          </button>
          <p v-if="!checks.length" class="clear"><CheckCircle2 :size="18"/>本次检查没有发现待处理项</p>
        </template>
        <p v-if="summary" class="note">{{ summary.readyUnits }} / {{ summary.teachingUnits }} 个有教师的部门可试办首单 · {{ localTime(summary.checkedAt) }} 检查</p>
      </article>
      <div class="right">
        <article id="admin-pool" class="panel">
          <div class="row"><h2><Wallet/>学校积分池</h2><span v-if="board" class="simulation">{{ board.licensed?'正式授权':board.managed && !board.enabled?'本月未授权':'模拟计费' }}</span></div>
          <template v-if="board && pool">
            <template v-if="board.enabled">
              <strong>{{ points(board.totals.available) }} <em>可用 / {{ points(pool.total) }} 积分</em></strong>
              <progress max="100" :value="pool.percent" aria-label="已占用积分比例"/>
              <p>已结算 {{ points(board.totals.settled) }} · 预留 {{ points(board.totals.reserved) }}</p>
            </template>
            <template v-else-if="board.managed"><h3>本月未授权</h3><p>请核对套餐适用月份。未续期时可继续使用常规办公服务。</p></template>
            <template v-else><h3>本月未启用</h3><p>可导入正式套餐或先试算全校用量。试算不会扣款。</p></template>
            <button class="link" @click="emit('open','billing',undefined,board.managed && !board.enabled?'license':'overview')">{{ board.enabled?'查看用量与账单':board.managed?'查看授权与充值':'配置本月试算' }}<ArrowUpRight/></button>
          </template>
          <p v-else>{{ busy?'正在读取本月用量…':'用量暂不可用，请刷新重试。' }}</p>
        </article>
        <article class="panel">
          <div class="row"><h2><Activity/>服务运行</h2><button class="link" @click="emit('open','maintenance')">运行与交付<ChevronRight/></button></div>
          <div class="indicators"><span v-for="(name,k) in {database:'数据库',ocr:'票据识别',risk:'风险服务'}" :key="k" :class="health?(health[k]?'ok':'warn'):''">{{name}}<b>{{health?(health[k]?'正常':'异常'):'待核验'}}</b></span></div>
        </article>
      </div>
    </div>
    <section class="panel quick">
      <h2>常用操作</h2>
      <div><button v-for="[key,label,icon] in actions" :id="key==='create'?'calendar-add':key==='apps'?'desk-apps':'service-'+key" :key="key" @click="emit('open',key)">
        <component :is="icon" :size="18"/>{{label}}
      </button></div>
    </section>
  </section>
</template>

<style scoped>
#admin-overview,.right { display:grid;gap:16px;min-width:0 }
.panel {padding:21px 24px;min-width:0;margin:0}
.welcome,.row,.reload,.link,.metrics span,.quick button,.clear {display:flex;align-items:center;gap:7px}
.row,.welcome {justify-content:space-between}
.welcome {background:url("/desk-campus.svg") no-repeat right bottom / auto 100%,linear-gradient(105deg,#e3f7ef,#edf7fc);border-color:#d9eee8}
.welcome p {color:var(--teal);font-weight:600;letter-spacing:.09em}
h1 {font-size:24px;line-height:1.35;margin:5px 0 0;overflow-wrap:anywhere}
h2 {font-size:16px;margin:0}
h3 {font-size:19px;margin:18px 0 5px}
h2 svg,.quick svg,.metrics svg,.clear,.ok b {color:var(--teal)}
h2 svg,.metrics svg {width:18px;height:18px}
.reload {background:#ffffffeb;padding:8px 12px;border-radius:8px;flex-shrink:0;color:var(--teal)}
p,small {margin:0;color:var(--muted);font-size:13px;line-height:1.6}
button {color:inherit}
button:hover,.link {color:var(--teal)}
.link {font-size:13px;gap:2px;font-weight:600}
.link svg {width:15px;height:15px}
.metrics {display:grid;grid-template-columns:repeat(4,1fr);padding-inline:0}
.metrics button {text-align:left;padding:0 24px}
.metrics button+button {border-left:1px solid var(--line)}
.metrics span {font-size:14px}
strong {display:block;font-size:27px;margin:7px 0 1px;line-height:1.3;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
em {font-style:normal;font-size:14px;font-weight:400;color:var(--muted)}
.admin-columns {display:grid;grid-template-columns:minmax(0,1.5fr) minmax(320px,1fr);gap:16px}
.priorities {display:flex;flex-direction:column}
.row {margin-bottom:12px}
.check {display:flex;align-items:center;text-align:left;gap:12px;padding:13px 0}
.check:hover {background:#f7faf9}
.check span {flex:1;overflow-wrap:anywhere}
.check svg:first-child,.warn,.warn b {color:#a95512}
.check small {display:block;margin-top:4px}
.check+.check {border-top:1px solid var(--line)}
.clear {padding-top:20px}
.note {margin-top:auto;padding-top:15px;font-size:12px}
.simulation {padding:4px 9px;border-radius:5px;color:#335ca6;background:#edf4ff;font-size:12px}
progress {width:100%;height:9px;accent-color:var(--teal)}
#admin-pool .link {margin-top:15px}
.indicators,.quick div {display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.indicators span {color:var(--muted);font-size:13px}
.indicators b {display:block;margin-top:4px}
.quick div {grid-template-columns:repeat(6,1fr);margin-top:16px}
.quick button {background:#f4f8f7;border-radius:8px;padding:13px 5px;justify-content:center;font-size:14px}
.quick button:hover {background:#e5f5f1}
@media(max-width:1100px){.metrics button{padding-inline:15px}.quick div{grid-template-columns:repeat(3,1fr)}}
@media(max-width:760px){
  .welcome{background:linear-gradient(105deg,#e3f7ef,#edf7fc)}
  h1{font-size:19px}.panel{padding:16px}.admin-columns{grid-template-columns:1fr}
  .metrics{grid-template-columns:1fr 1fr;row-gap:22px;padding-inline:0}
  .metrics button:nth-child(3){border:0}.metrics span{font-size:13px}
  .quick div{grid-template-columns:1fr 1fr}
}
</style>

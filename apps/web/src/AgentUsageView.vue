<script setup lang="ts">
import ActivityTrend from './ActivityTrend.vue'
import { usagePoints } from '../../shared/activity'
import { revealSection } from './interaction'
import { computed, nextTick, onScopeDispose, ref, shallowRef } from 'vue'
import { ArrowLeft, ArrowRight, ChevronRight, Download, Search } from '@lucide/vue'
import { ElButton } from 'element-plus'
import type { AgentCenter, AgentDimension, AgentUsage } from '../../shared/agents'
import { csvFor, dimensions, rangeIssue, stateLabel } from './agents'
import { errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { localTime } from './office'

const props = defineProps<{ center:AgentCenter; userId:number }>()
const emit = defineEmits<{show:[id:number]}>()
const personal = ref(!props.center.canReport)
const first = computed(()=>props.center.today.slice(0,7)+'-01')
const from = ref(first.value), to = ref(props.center.today)
const group = ref<AgentDimension>(personal.value?'agent':'unit')
const key = ref(''), query = ref('')
const data = shallowRef<AgentUsage>()
const busy = ref(false), failure = ref('')
const guard=createReadGuard()
const details=ref<HTMLElement>()
const issue=computed(()=>rangeIssue(from.value,to.value,props.center.today))
const filtered=computed(()=>data.value?.groups.filter(g=>g.label.toLowerCase().includes(query.value.trim().toLowerCase())) || [])
const selected=computed(()=>data.value?.groups.find(g=>g.key===key.value)?.label)
const highest = computed(()=>Math.max(1,...filtered.value.map(g=>g.net)))
const pages = computed(()=>Math.ceil((data.value?.total||0)/20))
const modified = computed(()=>data.value && (data.value.from!==from.value || data.value.to!==to.value))

async function read(page=1, scroll=false) {
  if (issue.value) return
  const ticket=guard.begin()
  const params=new URLSearchParams({from:from.value,to:to.value,group:group.value,page:String(page)})
  if (personal.value) params.set('mine','true')
  if (key.value) params.set('key',key.value)
  busy.value=true
  failure.value=''
  try {
    const response=await request<AgentUsage>('agents/usage?'+params,undefined,undefined,ticket.signal)
    if (!guard.accepts(ticket)) return
    data.value=response
    if (scroll) {
      await nextTick()
      if (guard.accepts(ticket)) revealSection(details.value)
    }
  } catch(e) {
    if (guard.accepts(ticket)) { data.value=undefined; failure.value=errorText(e) }
  } finally { if (guard.accepts(ticket)) busy.value=false }
}
function filter(dimension=group.value) {
  key.value=query.value=''
  group.value=dimension
  data.value=undefined
  void read()
}
function selectScope(mine:boolean) {
  if (personal.value===mine) return
  personal.value=mine
  filter(mine?'agent':'unit')
}
function drill(value:string) {
  key.value=value
  void read(1,true)
}
function reset() { from.value=first.value; to.value=props.center.today; filter() }
function download() {
  if (!data.value || !filtered.value.length || modified.value) return
  const href=URL.createObjectURL(new Blob([csvFor(group.value,filtered.value)],{type:'text/csv;charset=utf-8'}))
  const link=document.createElement('a')
  link.href=href
  link.download='智能体用量-'+dimensions[group.value]+'-'+from.value+'-'+to.value+'.csv'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(href),2000)
}
function refresh() { if (!modified.value && !busy.value) void read(data.value?.page) }
defineExpose({refresh})
void read()
onScopeDispose(guard.cancel)
</script>

<template>
  <div class="usage" id="agent-stats" :aria-busy="busy">
    <form class="panel tools" @submit.prevent="filter()">
      <div v-if="center.canReport && center.wallet" class="choices">
        <button type="button" :aria-pressed="!personal" @click="selectScope(false)">全校用量</button>
        <button type="button" :aria-pressed="personal" @click="selectScope(true)">个人调用</button>
      </div>
      <label>从 <input type="date" id="agent-start" v-model="from" :max="center.today" /></label>
      <label>至 <input type="date" id="agent-end" v-model="to" :max="center.today" /></label>
      <ElButton native-type="submit" id="agent-apply" type="primary" :disabled="!!issue || busy">查询</ElButton>
      <button type="button" class="text-link" @click="reset">重置</button>
      <button type="button" id="agent-export" :disabled="busy || !filtered.length || modified" @click="download"><Download :size="15"/> 导出统计 CSV</button>
    </form>
    <p v-if="issue || failure" class="error" role="alert">{{ issue || failure }}</p>
    <p v-else-if="modified">请点击查询以应用日期范围。</p>
    <p v-if="!data && busy" role="status">正在读取用量…</p>
    <template v-if="data">
      <div class="metrics" aria-live="polite">
        <section class="panel">调用次数<b id="agent-calls">{{ data.totals.calls }}</b>运行中 {{ data.totals.running }} 次</section>
        <section class="panel">成功次数<b>{{ data.totals.success }}</b>按调用时间统计</section>
        <section class="panel">扣减积分<b id="agent-charged">{{ data.totals.charged }}</b>已退还 <span id="agent-refunded">{{ data.totals.refunded }}</span> 分</section>
        <section class="panel net">净消耗积分<b id="agent-net">{{ data.totals.net }}</b>已扣除退还积分</section>
      </div>
      <ActivityTrend v-if="data.daily?.length" :title="(selected||'当前范围')+' · 智能体用量'" :labels="['调用次数','净积分']"
        :points="usagePoints(data.from,data.to,data.daily)" note="按调用日汇总，超过 42 天按月显示。净积分已扣除退还。" />
      <section class="panel data-panel">
        <div class="panel-title">
          <h2>按{{ dimensions[group] }}统计</h2>
          <div class="choices" v-if="!personal">
            <button v-for="(label,dim) in dimensions" :key="dim" :id="'agent-group-'+dim" :disabled="!!issue || !!modified" :aria-pressed="group===dim" @click="filter(dim)">{{ label }}</button>
          </div>
        </div>
        <div class="tools">
          <label><Search :size="16"/><input id="agent-search" v-model="query" type="search" :placeholder="'搜索'+dimensions[group]+'名称'" /></label>
          <small>{{ data.from }} 至 {{ data.to }} · 点击分组查看调用明细</small>
        </div>
        <div class="scroll">
          <table class="office-table">
            <thead><tr><th>{{ dimensions[group] }}</th><th>调用</th><th>成功</th><th>运行中</th><th>扣减</th><th>退还</th><th>净消耗</th></tr></thead>
            <tbody>
              <tr v-for="item in filtered" :key="item.key" :class="{active:item.key===key}">
                <td><button class="text-link" :id="'agent-'+group+'-'+item.key" :disabled="modified || busy" @click="drill(item.key)">{{ item.label }}<ChevronRight :size="14"/></button></td>
                <td>{{ item.calls }}</td><td>{{ item.success }}</td><td>{{ item.running }}</td>
                <td>{{ item.charged }}</td><td>{{ item.refunded }}</td>
                <td><span class="bar"><i :style="{width:100*item.net/highest+'%'}"></i></span><b>{{ item.net }} 分</b></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="!filtered.length" class="empty">{{ query ? '未找到匹配的分组。':'该时段暂无调用。' }}</p>
      </section>
      <section ref="details" class="panel data-panel" id="agent-details">
        <div class="panel-title">
          <h2>{{ selected || (personal?'我的调用':'调用明细') }} <small>{{ data.total }} 次</small></h2>
          <button v-if="key" class="text-link" :disabled="modified || busy" @click="drill('')">查看全部</button>
        </div>
        <div class="scroll">
          <table class="office-table">
            <thead><tr><th>智能体</th><th v-if="!personal">教师 / 部门</th><th>调用时间</th><th>状态</th><th>扣减</th><th>退还</th><th>净消耗</th></tr></thead>
            <tbody>
              <tr v-for="row in data.rows" :key="row.id" :data-agent-call="row.id">
                <td><button v-if="userId===row.userId" class="text-link" @click="emit('show',row.id)">{{ row.name }}<ChevronRight :size="15"/></button>
                  <strong v-else>{{ row.name }}</strong><small>调用 #{{ row.id }}</small></td>
                <td v-if="!personal">{{ row.person }}<small>{{ row.unit }}</small></td>
                <td>{{ localTime(row.createdAt) }}</td>
                <td><span class="tag" :class="{amber:row.state!=='success'}">{{ stateLabel[row.state] }}</span></td>
                <td>{{ row.charged }}</td><td>{{ row.refunded }}</td><td><b>{{ row.charged-row.refunded }} 分</b></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="!data.rows.length" class="empty">暂无调用明细</p>
        <div v-if="pages>1" class="table-footer">
          <button :disabled="data.page<=1 || busy || modified" @click="read(data.page-1,true)"><ArrowLeft :size="14"/>上一页</button>
          {{ data.page }} / {{ pages }}
          <button :disabled="data.page>=pages || busy || modified" @click="read(data.page+1,true)">下一页<ArrowRight :size="14"/></button>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped src="./agent.css"></style>
<style scoped>
.usage { display:contents; }
#agent-export { margin-left:auto; display:flex; align-items:center; gap:6px; color:var(--teal); font-weight:600; padding:10px 14px; background:#edf6f3; border-radius:9px; }
.metrics { display:grid; gap:14px; grid-template-columns:repeat(4,minmax(0,1fr)); }
.metrics section { padding:20px; font-size:13px; color:#365951; }
.metrics b { display:block; margin:9px 0; font-size:27px; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
section.net { color:#fff; background:linear-gradient(130deg,#00514a,#008675); }
.choices { display:flex; align-items:center; background:#eef5f3; border-radius:10px; padding:4px; }
.choices button { padding:7px 14px; border-radius:7px; font-size:13px; }
.choices button[aria-pressed=true] { color:var(--teal); background:#fff; font-weight:650; box-shadow:0 2px 5px #04383410; }
tr.active { background:#ecfaf7; }
.bar { display:inline-block; vertical-align:middle; height:8px; width:clamp(70px,12vw,190px); background:#edf6f3; border-radius:10px; margin-right:12px; }
.bar i { display:block; height:100%; background:linear-gradient(90deg,#087868,#4dbf9d); border-radius:10px; }
#agent-details { scroll-margin-top:15px; }
@media(max-width:760px) { .metrics { gap:9px; grid-template-columns:repeat(2,minmax(0,1fr)); } .metrics section { padding:14px; } .bar { display:none; } }
</style>

<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,shallowRef,watch} from 'vue'
import {Activity,ArrowRight,ChevronLeft,ChevronRight,CircleAlert,Clock,MonitorOff,Search,ShieldCheck} from '@lucide/vue'
import {LoginRequired,reason,request,stamp,type Draft,type Tab,type View} from './company'
import {siteStates,tone,type Change,type RemoteBoard} from './remote'
import RemoteSite from './RemoteSite.vue'
import RemoteAction from './RemoteAction.vue'

const p=defineProps<{schoolCode:string;v:View}>()
const emit=defineEmits<{go:[tab:Tab,code?:string];expired:[];refresh:[];edit:[draft:Draft]}>()
const board=shallowRef<RemoteBoard>(),change=shallowRef<Change>()
const school=computed(()=>p.v.schools.find(s=>s.schoolCode===p.schoolCode))
const notice=ref(''),error=ref(''),busy=ref(false),search=ref(''),filter=ref(''),page=ref(1)
const fleet=computed(()=>board.value?.fleet??[])
const open=computed(()=>{
  const counts=new Map<string,number>()
  for(const t of p.v.tickets)if(t.state!=='closed')counts.set(t.schoolCode,(counts.get(t.schoolCode)||0)+1)
  return counts
})
const metrics=computed(()=>[
  {id:'',label:'全部学校',icon:ShieldCheck,n:fleet.value.length},
  {id:'online',label:'在线无告警',icon:Activity,n:fleet.value.filter(s=>s.status==='online').length},
  {id:'warning',label:'运行异常',icon:CircleAlert,n:fleet.value.filter(s=>s.status==='warning').length},
  {id:'offline',label:'离线',icon:MonitorOff,n:fleet.value.filter(s=>s.status==='offline').length},
  {id:'waiting',label:'待接入或上报',icon:Clock,n:fleet.value.filter(s=>s.status==='waiting'||s.status==='unbound').length}
])
const rows=computed(()=>{
  const q=search.value.trim().toLowerCase(),f=filter.value
  const rank={offline:0,warning:1,online:2,waiting:3,unbound:4}
  return fleet.value.filter(s=>(!f||s.status===f||f==='waiting'&&s.status==='unbound')&&
    (s.name+' '+s.schoolCode).toLowerCase().includes(q))
    .sort((a,b)=>rank[a.status]-rank[b.status]||b.openAlerts-a.openAlerts)
})
const size=12,pages=computed(()=>Math.ceil(rows.value.length/size))
watch([filter,search],()=>page.value=1)
watch(pages,()=>page.value=Math.max(1,Math.min(page.value,pages.value)))
let seq=0,interval:number
async function refresh(){
  if(change.value)return
  const code=p.schoolCode
  if(!p.v.schools.length)return
  const n=++seq
  busy.value=true
  try{
    const result=await request<RemoteBoard>(code?'remote?'+new URLSearchParams({schoolCode:code}):'remote')
    if(n!==seq||change.value)return
    if(result.schoolCode!==code)throw Error('学校信息已变化，请刷新后重新核对。')
    board.value=result
    error.value=''
  }catch(e){
    if(n!==seq)return
    board.value=undefined
    if(e instanceof LoginRequired)emit('expired')
    else error.value=reason(e)
  }finally{if(n===seq)busy.value=false}
}
function close(message?:string){
  change.value=undefined
  if(message===undefined)return
  notice.value=message
  emit('refresh')
}
function poll(){
  if(!document.hidden&&!busy.value&&!document.querySelector('dialog[open]'))void refresh()
}
watch(()=>p.v,()=>{void refresh()},{immediate:true})
onMounted(()=>{
  interval=window.setInterval(poll,30000)
  document.addEventListener('visibilitychange',poll)
})
onUnmounted(()=>{
  seq++
  window.clearInterval(interval)
  document.removeEventListener('visibilitychange',poll)
})
</script>
<template>
  <p v-if="!v.schools.length" class="notice">当前没有分管学校，请联系管理员核对客户范围。</p>
  <p v-else-if="error" class="notice red" role="alert"><CircleAlert/>{{error}}<button class="link" @click="emit('refresh')">重新加载</button></p>
  <p v-else-if="!board" class="panel padded" role="status">正在读取服务器状态…</p>
  <template v-else>
    <p class="notice" role="status" v-if="notice"><ShieldCheck/>{{notice}}<button aria-label="关闭" @click="notice=''">关闭</button></p>
    <template v-if="!schoolCode">
      <section class="highlights" aria-label="按运行状态筛选">
        <button v-for="m in metrics" :key="m.id" :aria-pressed="m.id===filter" class="panel"
          :data-status="m.id" @click="filter=m.id">
          <span class="row"><component :is="m.icon"/>{{m.label}}</span>
          <strong>{{m.n}}</strong> 所
        </button>
      </section>
      <section class="panel fleet">
        <div class="head padded">
          <div>
            <h2>学校服务监控</h2>
            <small>{{stamp(board.now)}} 更新 · 每 30 秒刷新 · 优先显示异常学校</small>
          </div>
          <label class="row"><Search/><input type="search" v-model="search" placeholder="搜索校名或校码" aria-label="搜索运维学校"></label>
        </div>
        <table v-if="rows.length" id="remote-fleet">
          <thead><tr><th>客户学校</th><th>运行状态</th><th>最近上报</th><th>未解除告警</th><th>未结工单</th><th>操作</th></tr></thead>
          <tbody><tr v-for="s in rows.slice((page-1)*size,page*size)" :key="s.schoolCode">
            <td data-label="学校"><b>{{s.name}}</b><small>{{s.schoolCode}}</small></td>
            <td data-label="运行状态"><span :class="['tag',tone(s.status)]">{{siteStates[s.status]}}</span></td>
            <td data-label="最近上报">{{stamp(s.lastSeen)}}</td>
            <td data-label="未解除告警"><span :class="{danger:s.openAlerts}">{{s.openAlerts}} 项</span></td>
            <td data-label="未结工单"><button class="link" @click="emit('go','tickets',s.schoolCode)">{{open.get(s.schoolCode)??0}} 项</button></td>
            <td data-label="操作"><button class="link" data-action="remote" :aria-label="'查看'+s.name+'运维详情'" @click="emit('go','remote',s.schoolCode)">运维详情<ArrowRight/></button></td>
          </tr></tbody>
        </table>
        <p v-else class="padded">没有符合条件的学校。</p>
        <div class="head foot">
          <small>共 {{rows.length}} 所 · 上报中断时请先核对校方网络与客户端</small>
          <div v-if="pages>1" class="row">
            <button class="btn" :disabled="page===1" @click="page--"><ChevronLeft/>上一页</button>
            {{page}} / {{pages}}
            <button class="btn" :disabled="page===pages" @click="page++">下一页<ChevronRight/></button>
          </div>
        </div>
      </section>
    </template>
    <template v-else-if="school">
      <RemoteSite :board="board" :v="v" :school="school"
        @go="(tab,code)=>emit('go',tab,code)" @edit="emit('edit',$event)" @act="change=$event"/>
      <RemoteAction v-if="change" :board="board" :change="change" :school="school" :v="v"
        @close="close" @expired="emit('expired')"/>
    </template>
  </template>
</template>
<style scoped>
.highlights{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}
.highlights button{padding:16px 20px 11px;color:var(--muted);font-size:13px}
.highlights svg{color:var(--teal);width:16px}
.highlights strong{display:inline-block;font-size:26px;color:#193d37;margin-top:6px}
.highlights button[data-status=warning] svg{color:var(--amber)}
.highlights button[data-status=offline] svg,.danger{color:#a23733;font-weight:650}
.highlights button:hover{border-color:var(--teal)}
.highlights button[aria-pressed=true]{background:var(--teal);border-color:var(--teal);color:white}
.highlights button[aria-pressed=true] :is(strong,svg){color:white}
.fleet label{position:relative;max-width:100%}
.fleet label svg{position:absolute;left:10px;color:var(--muted)}
.fleet input{padding-left:36px}
table{width:100%;border-collapse:collapse;font-size:13px;text-align:left;table-layout:fixed}
th{background:#f4f8f7;color:#48615c}
th,td{padding:13px 10px;border-block:1px solid var(--line)}
th:first-child,td:first-child{width:25%;padding-left:24px}
th:nth-child(3){width:19%}
tbody tr:hover{background:#fafcfb}
.foot{padding:14px 24px}
@media(max-width:940px){
  .highlights{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
  .highlights button{padding:11px 14px}
  table,tbody,tr,td{display:block}thead{display:none}tr{padding:12px 0;border-top:1px solid var(--line)}
  td,td:first-child{width:auto;border:0;padding:3px 0 3px 92px;position:relative}
  td:before{position:absolute;content:attr(data-label);color:var(--muted);left:0}
  tbody{padding:0 16px}.foot{padding:10px 16px}
}
@media(max-width:580px){
  .highlights{grid-template-columns:1fr 1fr}
  .highlights button:first-child{grid-column:1/-1;display:flex;align-items:center;gap:6px}
  .highlights button:first-child strong{margin:0 0 0 auto}
  .highlights strong{font-size:20px}
}
</style>

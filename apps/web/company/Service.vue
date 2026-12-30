<script setup lang="ts">
import {computed,nextTick,onUnmounted,ref,shallowRef,watch} from 'vue'
import {ArrowLeft,ChevronLeft,ChevronRight,Headset,KeyRound,MessagesSquare,MonitorCog,Search,Star} from '@lucide/vue'
import {customerLabels,LoginRequired,reason,request,stamp,type Tab,type View} from './company'
import {type ServiceReport,type ServiceAction} from './service'
import ServiceActionDialog from './ServiceAction.vue'

const p=defineProps<{v:View;schoolCode:string;initialId:number}>()
const emit=defineEmits<{go:[tab:Tab,code?:string];expired:[];refresh:[]}>()
const school=computed(()=>p.v.schools.find(s=>s.schoolCode===p.schoolCode))
const report=shallowRef<ServiceReport>(),action=ref<ServiceAction>(),busy=ref(false),error=ref(''),notice=ref('')
const search=ref(''),page=ref(1),selected=ref(p.initialId),log=ref<HTMLElement>()
const size=12
const schools=computed(()=>{
  const counts=new Map<string,{open:number;waiting:number;high:number}>()
  for(const t of p.v.tickets){
    if(!t.customer||t.state==='closed')continue
    const c=counts.get(t.schoolCode)??{open:0,waiting:0,high:0}
    if(t.customerState==='resolved')c.waiting++
    else{c.open++;if(t.priority==='high')c.high++}
    counts.set(t.schoolCode,c)
  }
  const q=search.value.trim().toLowerCase()
  return p.v.schools.filter(s=>(s.name+' '+s.schoolCode).toLowerCase().includes(q))
    .map(s=>({...s,...(counts.get(s.schoolCode)??{open:0,waiting:0,high:0})}))
    .sort((a,b)=>b.high-a.high||b.open-a.open||b.waiting-a.waiting)
})
const pages=computed(()=>Math.ceil(p.schoolCode?(report.value?.total||0)/(report.value?.size||size):schools.value.length/size))
watch(search,()=>page.value=1)
const ticket=computed(()=>report.value?.tickets.find(t=>t.id===selected.value))
const ops=computed(()=>p.v.role==='ops')
let seq=0,noticeVersion=0
async function load(){
  if(!school.value||action.value)return
  const id=++seq
  busy.value=true
  error.value=''
  try{
    const q=new URLSearchParams({schoolCode:p.schoolCode,page:String(page.value)})
    if(p.initialId)q.set('id',String(p.initialId))
    const data=await request<ServiceReport>('service?'+q)
    if(id!==seq)return
    if(data.schoolCode!==p.schoolCode||p.initialId&&data.tickets[0]?.id!==p.initialId)throw Error('未找到对应学校的工单，请刷新核对。')
    report.value=data
    if(!ticket.value)selected.value=data.tickets[0]?.id||0
    if(noticeVersion&&ticket.value?.version!==noticeVersion)notice.value=''
  }catch(e){
    if(id!==seq)return
    report.value=undefined
    if(e instanceof LoginRequired)emit('expired')
    else error.value=reason(e)
  }finally{if(id===seq)busy.value=false}
}
watch([()=>p.v,page],load,{immediate:true})
watch(ticket,async()=>{await nextTick();if(log.value)log.value.scrollTop=log.value.scrollHeight})
onUnmounted(()=>seq++)
function finish(message?:string){
  noticeVersion=message&&ticket.value&&(action.value==='reply'||action.value==='resolve')?ticket.value.version+1:0
  action.value=undefined
  if(message){
    notice.value=message
    void load()
    emit('refresh')
  }
}
function choose(id:number){
  selected.value=id
  notice.value=''
}
</script>

<template>
  <p v-if="error" class="notice red" role="alert">{{error}}<button class="link" @click="load">重新读取</button></p>
  <p v-if="notice" class="notice" role="status">{{notice}}</p>
  <section v-if="!schoolCode" class="panel padded">
    <div class="head">
      <div><h2>校方工单与接入</h2><p class="hint">紧急工单优先。选择学校查看对话{{ops?'或管理客服密钥':''}}。</p></div>
      <label class="row"><Search/><input v-model="search" type="search" aria-label="搜索学校" placeholder="校名或校码"></label>
    </div>
    <button v-for="s in schools.slice((page-1)*size,page*size)" :key="s.schoolCode" :data-service="s.schoolCode"
      class="row customer" @click="emit('go','service',s.schoolCode)">
      <div class="grow"><b>{{s.name}}</b><small>{{s.schoolCode}}{{s.enabled?'':' · 学校停用'}}</small></div>
      <span v-if="s.high" class="tag red">{{s.high}} 紧急</span>
      <span :class="['tag',s.open?'blue':'slate']">{{s.open}} 待跟进</span>
      <small>{{s.waiting}} 待确认</small><ChevronRight/>
    </button>
    <p v-if="!schools.length" class="empty">暂无匹配学校</p>
  </section>
  <template v-else-if="school&&report">
    <section class="panel padded">
      <div class="head">
        <button class="link" id="service-back" @click="emit('go','service','')"><ArrowLeft/>全部服务学校</button>
        <div class="row wrap">
          <button class="link" @click="emit('go','tickets',schoolCode)"><Headset/>工单台账</button>
          <button class="link" id="service-remote" @click="emit('go','remote',schoolCode)"><MonitorCog/>远程运维</button>
        </div>
      </div>
      <div class="head main-row">
        <div>
          <div class="row wrap"><h2>{{school.name}}</h2><span :class="['tag',report.keyActive?'':'slate']">{{report.keyActive?'客服密钥有效':report.enrolled?'客服密钥已停用':'未开通自助服务'}}</span></div>
          <small>{{schoolCode}}{{ops&&report.keyHint?' · '+report.keyHint:''}}{{report.enrolled?' · 运维须校方在线许可':''}}</small>
        </div>
        <div v-if="ops" class="row wrap">
          <button v-if="!report.keyActive" id="service-issue" class="btn primary" :disabled="busy||!school.enabled" @click="action='issue'"><KeyRound/>签发客服密钥</button>
          <template v-else>
            <button id="service-rotate" class="btn" :disabled="busy||!school.enabled" @click="action='rotate'"><KeyRound/>轮换客服密钥</button>
            <button id="service-disable" class="link danger" :disabled="busy" @click="action='disable'">停用</button>
          </template>
        </div>
      </div>
      <p v-if="!school.enabled" class="notice amber">该校已停用，当前仅可查看历史对话。</p>
      <p v-else-if="!report.keyActive" class="notice amber">请由商务运营签发客服密钥，并在校方服务器完成配置。</p>
    </section>
    <section class="panel inbox" v-if="ticket" :aria-busy="busy">
      <div class="queue">
        <button v-if="initialId" class="link" @click="emit('go','service',schoolCode)"><ArrowLeft/>本校全部工单</button>
        <h3 v-else>校方工单 · {{report.total}}</h3>
        <button v-for="t in report.tickets" :key="t.id" class="item" :aria-pressed="selected===t.id" :data-thread="t.id" :disabled="busy" @click="choose(t.id)">
          <span class="row wrap"><span v-if="t.priority==='high'" class="tag red">紧急</span>
            <span :class="['tag',t.state==='resolved'?'amber':t.state==='closed'?'slate':'blue']">{{customerLabels[t.state]}}</span>
            <small>#{{t.id}}</small>
          </span>
          <b>{{t.title}}</b><small>{{stamp(t.updatedAt)}} 更新</small>
        </button>
      </div>
      <article id="service-thread">
        <div class="head">
          <div><h2>#{{ticket.id}} · {{ticket.title}}</h2><small>校方提交于 {{stamp(ticket.createdAt)}}</small></div>
          <span class="tag"><MessagesSquare/>校方可见</span>
        </div>
        <div class="log" ref="log" role="log" aria-label="校方工单对话">
          <div v-for="(m,i) in ticket.messages" :key="i" :class="{out:m.side==='company'}">
            <small v-if="i===1&&ticket.messages.length>=25" class="notice">显示首条提问与最近 24 条对话</small>
            <small>{{m.side==='school'?'校方':'公司客服'}} · {{stamp(m.createdAt)}}</small>
            <p>{{m.text}}</p>
          </div>
        </div>
        <div v-if="ticket.rating" class="feedback" id="service-feedback">
          <div class="row wrap"><b>校方评价</b>
            <span class="row"><Star v-for="n in 5" :key="n" :class="{filled:n<=ticket.rating}"/></span>
            <strong>{{ticket.rating}} 分</strong>
          </div>
          <p v-if="ticket.comment">{{ticket.comment}}</p>
        </div>
        <p v-else-if="ticket.state==='resolved'" class="notice">解决方案已发送，等待校方评价结单或退回。</p>
        <div v-else-if="ticket.state!=='closed'&&school.enabled&&report.keyActive" class="head">
          <small>仅发送公开内容，请勿包含内部备注。</small>
          <div class="row wrap">
            <button id="service-reply" class="btn" :disabled="busy" @click="action='reply'">公开回复</button>
            <button id="service-resolve" class="btn primary" :disabled="busy" @click="action='resolve'">提交解决方案</button>
          </div>
        </div>
      </article>
    </section>
    <p v-else class="panel empty">暂无校方工单。公司内部工单请在「售后工单」中查看。</p>
    <ServiceActionDialog v-if="action" :action="action" :report="report" :school="school" :csrf="v.csrf" :ticket="ticket"
      @close="finish" @expired="emit('expired')"/>
  </template>
  <p v-else-if="busy" role="status">正在读取校方服务记录…</p>
  <div v-if="pages>1&&!initialId" class="row pager">
    <button class="btn" :disabled="page<=1||busy" @click="page--;notice=''"><ChevronLeft/>上一页</button>
    <small>{{page}} / {{pages}}</small>
    <button class="btn" :disabled="page>=pages||busy" @click="page++;notice=''">下一页<ChevronRight/></button>
  </div>
</template>
<style scoped>
.customer{width:100%;border-top:1px solid var(--line);padding:13px 0;gap:12px}
.customer:hover,.customer svg{color:var(--teal)}
.customer:first-of-type,.main-row,.main-row+.notice{margin-top:12px}
.empty{text-align:center;padding:36px}
.danger{color:#a53833}
.inbox{display:grid;grid-template-columns:minmax(236px,30%) minmax(0,1fr);align-items:start}
.queue{padding:16px;border-right:1px solid var(--line);max-height:630px;overflow:auto}
.item{display:block;border:1px solid transparent;width:100%;padding:12px;border-radius:10px;margin-top:5px}
.item:hover{background:#f5f8f7}
.item[aria-pressed=true]{background:#eff8f5;border-color:#9fcdc0}
.item b{display:block;margin-block:5px}
article{padding:22px;min-width:0}
.log{border-block:1px solid var(--line);margin-block:16px;padding-block:18px;max-height:398px;min-height:220px;overflow:auto}
.log>div+div{margin-top:14px}
.log p{border-radius:0 10px 10px;width:fit-content;max-width:88%;padding:10px 14px;color:inherit;background:#f1f5f6;margin-top:4px;white-space:pre-wrap}
.out p{border-radius:10px 0 10px 10px;margin-left:auto;background:var(--tint)}
.out small{text-align:right}
.feedback svg{color:#d3dedb;width:16px}
.feedback .filled{color:#de8d18;fill:currentColor}
.feedback p{margin-top:8px;white-space:pre-wrap}
.pager{justify-content:center}
@media(max-width:760px){
  .inbox{grid-template-columns:minmax(0,1fr)}
  .queue{border:0;border-bottom:1px solid var(--line);max-height:250px}
  .customer{gap:6px}.customer>small{display:none}
  article{padding:16px}
}
</style>

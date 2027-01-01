<script setup lang="ts">
import SiteCapacity from './SiteCapacity.vue'
import {computed,onMounted,onUnmounted,ref,watch} from 'vue'
import {ArrowLeft,ChevronRight,Clock,Headset,History,KeyRound,LockKeyhole,PackageCheck,Plus,ShieldCheck} from '@lucide/vue'
import {modes,progressLabels,stamp,type Draft,type School,type Tab,type View} from './company'
import {canQueue,canRequest,consented,consents,incidents,incidentStates,inFlight,jobStates,panes,permissions,readings,results,scopes,signal,
  siteStates,tone,type Change,type Pane,type Permission,type RemoteBoard} from './remote'

const p=defineProps<{board:RemoteBoard;v:View;school:School}>()
const emit=defineEmits<{go:[tab:Tab,code?:string];edit:[draft:Draft];act:[change:Change]}>()
const code=p.school.schoolCode,ops=p.v.role==='ops',current=p.v.me.username
const tab=ref<Pane>('alerts'),limit=ref(12),now=ref(0)
const alerts=computed(()=>[...p.board.alerts].sort((a,b)=>Number(a.state==='resolved')-Number(b.state==='resolved')))
const tickets=computed(()=>p.v.tickets.filter(t=>t.schoolCode===code).sort((a,b)=>Number(a.state==='closed')-Number(b.state==='closed')))
const pending=computed(()=>tickets.value.filter(t=>t.state!=='closed'))
const available=computed(()=>pending.value.filter(t=>canRequest(t,p.board)))
const counts=computed(()=>({
  alerts:alerts.value.filter(a=>a.state!=='resolved').length,
  access:p.board.grants.filter(g=>g.state==='pending').length,
  jobs:p.board.jobs.filter(inFlight).length,
  tickets:pending.value.length,audit:0
}))
const total=computed(()=>({alerts:alerts.value.length,access:p.board.grants.length,jobs:p.board.jobs.length,
  tickets:tickets.value.length,audit:p.board.audit.length})[tab.value])
const fresh=computed(()=>now.value-Date.parse(p.board.now)<45000)
function active(g:Permission){
  return fresh.value&&g.requestedBy===current&&g.state==='active'&&remaining(g)>0&&consented(g,p.board,now.value)&&
    (!p.board.serviceEnrolled||!!g.consent&&Date.parse(g.consent.startsAt)<=now.value)
}
const latest=computed(()=>p.board.grants.find(active))
const health=computed(()=>ops||latest.value?p.board.health:null)
const connected=computed(()=>['online','warning'].includes(p.board.status))
const ready=computed(()=>p.school.enabled&&p.board.keyActive)
const eligible=computed(()=>p.board.grants.find(g=>active(g)&&g.scope==='upgrade'))
const files=computed(()=>p.v.dispatches.some(d=>canQueue(d,p.board)&&(!p.board.serviceEnrolled||!eligible.value||eligible.value.consent?.dispatchId===d.id)))
const issue=computed(()=>{
  if(ops)return '升级由获得授权的交付售后人员派发。'
  if(!fresh.value)return '请刷新后重新核对学校状态。'
  if(!ready.value||!connected.value)return '请先确认学校接入密钥与客户端在线状态。'
  if(!p.board.allowUpgrade)return '校方当前仅允许监控，暂不接收升级任务。'
  if(counts.value.jobs)return '已有升级任务待完成。'
  if(alerts.value.some(a=>a.kind==='upgrade'&&a.state!=='resolved'))return '上次升级异常，请先由商务运营核对处理结果并解除告警。'
  if(!files.value)return '请联系商务运营在交付中心准备升级交付单。'
  if(!eligible.value)return p.board.serviceEnrolled?'仅限校方确认且运营复核通过的维护时段内派发。':'派发前请关联未结工单并取得升级授权。'
  return ''
})
const applied=computed(()=>new Set(p.board.grants.filter(g=>g.requestedBy===current&&['pending','active'].includes(g.state)).map(g=>g.scope)).size)
const service=computed(()=>ready.value&&available.value.length>0&&applied.value<2)
let timer:number,started=0
function remaining(g:Permission){return Math.max(0,Math.ceil((Date.parse(g.expiresAt)-now.value)/1000))}
function progress(id:number){
  const ticket=tickets.value.find(t=>t.id===id)
  if(ticket)emit('edit',{action:'progress',schoolCode:code,ticket})
  else emit('go','tickets',code)
}
function create(){emit('edit',{action:'ticket',schoolCode:code})}
watch(tab,()=>limit.value=12)
watch(()=>p.board.now,stamp=>{
  started=Date.now()
  now.value=Date.parse(stamp)
},{immediate:true})
onMounted(()=>timer=window.setInterval(()=>{now.value=Date.parse(p.board.now)+Date.now()-started},1000))
onUnmounted(()=>window.clearInterval(timer))
</script>
<template>
  <section class="panel padded snapshot">
    <div class="head">
      <button class="link" id="remote-back" @click="emit('go','remote','')"><ArrowLeft/>学校服务监控</button>
      <small>最近上报 {{stamp(board.lastSeen)}} · 每 30 秒刷新</small>
    </div>
    <div class="head heading">
      <div>
        <div class="row wrap"><h2>{{school.name}}</h2>
          <span v-if="!school.enabled" class="tag slate">学校停用</span>
          <span id="remote-status" :class="['tag',tone(board.status)]">{{siteStates[board.status]}}</span>
        </div>
        <small v-if="health?.release">{{health.release}} · 结构 {{health.schema}} · {{health.revision.slice(0,12)}}</small>
      </div>
      <div class="row wrap">
        <button v-if="school.enabled" class="btn" id="remote-new-case" @click="create"><Headset/>新建工单</button>
        <button v-if="!ops" id="remote-request" class="btn primary" :disabled="!service" @click="emit('act',{action:'request'})">
          <Clock/>申请限时授权
        </button>
        <button v-else-if="!board.keyActive" id="remote-issue" class="btn primary" :disabled="!school.enabled" @click="emit('act',{action:'issue'})">
          <KeyRound/>签发接入密钥
        </button>
      </div>
    </div>
    <p v-if="board.status==='offline'" class="notice amber">学校上报中断。请先核对网络与运维客户端，下方数据仅代表上次上报状态。</p>
    <dl v-if="health" id="remote-health">
      <div v-for="(name,key) in readings" :key="key">
        <dt>{{name}}</dt>
        <dd><span :class="['tag',tone(health[key])]">{{signal[health[key]]}}</span></dd>
      </div>
      <div>
        <dt>磁盘可用</dt>
        <dd>{{health.diskFreePercent===null?'未检测':health.diskFreePercent+'%'}}</dd>
      </div>
    </dl>
    <p v-else-if="!ops&&!fresh" class="notice amber">请刷新后重新核对授权与学校状态。</p>
    <p v-else-if="!ops&&!latest" class="notice" id="remote-restricted"><LockKeyhole/>
      {{!ready?'请联系商务运营确认学校接入情况。':board.serviceEnrolled?'校方许可及公司复核通过后，可在维护时段内查看详细健康指标。':pending.length?'关联工单并申请授权后，可查看详细健康指标。':'请先新建或重新打开本校工单，再申请限时授权。'}}
    </p>
    <p v-else class="notice">{{board.keyActive?'请确认学校已配置运维客户端，等待首次上报。':'请先签发独立的运维接入密钥，在学校端完成配置。'}}</p>
    <template v-if="health?.performance">
      <small>校方授权上报 · 近 5 分钟 API 汇总与最近一次资源采样，取 API 运行环境可见值</small>
      <dl id="remote-performance">
        <div><dt>请求数</dt><dd>{{health.performance.requests}}</dd></div>
        <div><dt>平均响应</dt><dd>{{health.performance.meanMs==null?'暂无样本':health.performance.meanMs+' ms'}}</dd></div>
        <div><dt>服务错误率（5xx）</dt><dd>{{health.performance.requests?(health.performance.serverErrors*100/health.performance.requests).toFixed(2)+'%':'暂无样本'}}</dd></div>
        <div><dt>CPU 使用率</dt><dd>{{health.performance.cpuPercent==null?'未检测':health.performance.cpuPercent+'%'}}</dd></div>
        <div><dt>内存使用率</dt><dd>{{health.performance.memoryPercent==null?'未检测':health.performance.memoryPercent+'%'}}</dd></div>
      </dl>
    </template>
    <small v-else-if="health">校方尚未上报有效性能样本。</small>
    <SiteCapacity v-if="ops" :key="code"/>
    <div v-if="board.serviceEnrolled" class="notice wrap" :class="{amber:!board.serviceActive||!available.length}">
      {{!board.serviceActive?'客服密钥已停用，恢复接入后可申请授权。':!available.length?'请联系校方提交工单，或在待确认工单中要求继续处理。':'授权仅限校方待处理、处理中的工单。升级需绑定一张交付单。'}}
      <button class="link" @click="emit('go','service',code)">校方服务<ChevronRight/></button>
    </div>
    <div class="head credentials">
      <div class="row wrap">
        <small v-if="ops" id="remote-key">接入密钥 {{board.keyHint||'未签发'}}{{board.keyHint&&!board.keyActive?' · 已停用':''}}</small>
        <small v-if="latest" id="remote-current">{{latest.requester}} · {{scopes[latest.scope]}} · 至 {{stamp(latest.expiresAt)}}</small>
        <small v-if="ready&&connected">校方{{board.allowUpgrade?'允许接收升级任务':'仅开启运行监控'}}</small>
      </div>
      <div v-if="ops&&board.keyActive" class="row wrap">
        <button class="link" id="remote-rotate" :disabled="!school.enabled||board.jobs.some(j=>j.state==='running')" @click="emit('act',{action:'rotate'})">轮换密钥</button>
        <button class="link danger" id="remote-disable" @click="emit('act',{action:'disable'})">停用密钥</button>
      </div>
    </div>
  </section>
  <section class="panel service">
    <div class="row wrap tabs" role="group" aria-label="运维业务">
      <button v-for="(name,key) in panes" :key="key" :id="'remote-'+key" :aria-pressed="tab===key" @click="tab=key">
        {{name}}<span v-if="counts[key]">{{counts[key]}}</span>
      </button>
    </div>
    <div class="body">
      <template v-if="tab==='alerts'">
        <article v-for="a in alerts.slice(0,limit)" :key="a.id">
          <div class="grow">
            <div class="row wrap"><b>{{incidents[a.kind]}}</b><span :class="['tag',tone(a.state)]">{{incidentStates[a.state]}}</span></div>
            <small>#{{a.id}} · {{stamp(a.openedAt)}} 发现 · {{stamp(a.updatedAt)}} 更新 {{a.owner?' · '+a.owner:''}}</small>
            <p v-if="a.note">{{a.note}}</p>
          </div>
          <div class="row wrap">
            <button v-if="a.state==='open'&&school.enabled" class="btn" data-op="ack" @click="emit('act',{action:'ack',alert:a})">确认告警</button>
            <button v-if="a.ticket" class="link" :data-ticket="a.ticket" @click="progress(a.ticket)">工单 #{{a.ticket}} · {{progressLabels[tickets.find(t=>t.id===a.ticket)?.state||'open']}}<ChevronRight/></button>
            <button v-else-if="a.state!=='resolved'&&school.enabled" data-op="ticket" class="btn" @click="emit('act',{action:'ticket',alert:a})"><Plus/>转工单</button>
            <button v-if="ops&&a.kind==='upgrade'&&a.state!=='resolved'&&school.enabled" data-op="resolve" class="link" @click="emit('act',{action:'resolve',alert:a})">解除告警</button>
          </div>
        </article>
      </template>
      <template v-if="tab==='access'">
        <p class="hint">{{board.serviceEnrolled?'校方先确认操作范围和时间，再由商务运营复核。所有时间均为北京时间。':ops?'请依据校方许可和关联工单审批。授权范围限本校和申请人。':'使用本人账号申请。授权从审批通过后开始计时。'}}</p>
        <article v-for="g in board.grants.slice(0,limit)" :key="g.id">
          <div class="grow">
            <div class="row wrap"><b>{{g.requester}} · {{scopes[g.scope]}} · {{g.minutes}} 分钟</b>
              <span v-if="g.state==='active'&&!remaining(g)" class="tag slate">已到期</span>
              <span v-else-if="g.state==='active'&&g.consent?.startsAt&&Date.parse(g.consent.startsAt)>now" class="tag blue">等待维护时段</span>
              <span v-else :class="['tag',tone(g.state)]">{{permissions[g.state]}}</span>
              <span v-if="g.consent" data-consent :class="['tag',g.consent.state==='approved'?'':tone(g.consent.state)]">{{consents[g.consent.state]}}</span>
            </div>
            <small>授权 #{{g.id}} · {{g.requestedBy}} · {{stamp(g.createdAt)}} 申请 {{g.approver?' · 审批人 '+g.approver:''}}</small>
            <p>{{g.reason}}</p><small v-if="g.note">{{g.note}}</small>
            <template v-if="g.consent">
              <small v-if="g.consent.dispatchId">{{modes[g.consent.mode]}} · {{g.consent.release}} #{{g.consent.sequence}} · 交付单 {{g.consent.dispatchId}}</small>
              <small v-if="g.consent.startsAt">维护时段 {{stamp(g.consent.startsAt)}} 至 {{stamp(g.consent.endsAt)}}</small>
              <small v-if="g.consent.decisionNote">校方意见 · {{g.consent.decisionNote}}</small>
            </template>
            <small v-if="g.expiresAt&&['pending','active'].includes(g.state)">{{g.state==='pending'?'审批期限':'有效至'}} {{stamp(g.expiresAt)}}</small>
          </div>
          <div class="row wrap">
            <button class="link" @click="progress(g.ticket)">工单 #{{g.ticket}}</button>
            <template v-if="ops&&g.state==='pending'">
              <button data-op="deny" class="btn" @click="emit('act',{action:'deny',grant:g})">驳回</button>
              <button data-op="approve" class="btn primary" :disabled="!consented(g,board,now)" @click="emit('act',{action:'approve',grant:g})"><ShieldCheck/>同意授权</button>
            </template>
            <button v-if="(ops||g.requestedBy===current)&&(g.state==='active'&&remaining(g)>0||!ops&&g.state==='pending')" class="link danger"
              data-op="revoke" @click="emit('act',{action:'revoke',grant:g})">撤销</button>
            <button v-if="eligible?.id===g.id" class="link" @click="tab='jobs'">升级与回退<ChevronRight/></button>
          </div>
        </article>
      </template>
      <template v-if="tab==='jobs'">
        <div class="head controls">
          <p class="hint grow">{{issue||'选择已生成的交付单，由学校本机校验后执行。'}}</p>
          <button class="link" @click="emit('go','dispatch',code)">交付中心<ChevronRight/></button>
          <button v-if="!ops" id="remote-queue" class="btn primary" :disabled="!!issue" @click="eligible&&emit('act',{action:'queue',grant:eligible})"><PackageCheck/>派发升级</button>
        </div>
        <article v-for="j in board.jobs.slice(0,limit)" :key="j.id">
          <div class="grow">
            <div class="row wrap"><b>{{modes[j.mode]}} · {{j.target.release}} #{{j.target.sequence}}</b>
              <span :class="['tag',tone(j.state)]">{{jobStates[j.state]}}</span>
            </div>
            <small>任务 #{{j.id}} · {{j.operator}} · 授权 #{{j.grantId}} · {{stamp(j.updatedAt)}} 更新</small>
            <p v-if="j.code">{{results[j.code]||j.code}}</p>
            <small v-if="['offered','queued'].includes(j.state)">领取期限 {{stamp(j.expiresAt)}}</small>
            <details><summary>交付依据</summary><small>交付单 {{j.dispatchId}}</small><small>目标摘要 {{j.target.id}}</small></details>
          </div>
          <div class="row wrap">
            <button class="link" @click="progress(j.ticket)">工单 #{{j.ticket}}<ChevronRight/></button>
            <button v-if="['queued','offered'].includes(j.state)&&(ops||board.grants.some(g=>g.id===j.grantId&&g.requestedBy===current))" class="link danger" data-op="cancel" @click="emit('act',{action:'cancel',job:j})">取消升级</button>
          </div>
        </article>
      </template>
      <template v-if="tab==='tickets'">
        <article v-for="t in tickets.slice(0,limit)" :key="t.id">
          <div class="grow"><div class="row wrap"><b>#{{t.id}} · {{t.title}}</b>
            <span :class="['tag',t.state==='closed'?'slate':t.priority==='high'?'red':'blue']">{{t.customerState==='resolved'?'待校方确认':progressLabels[t.state]}}</span></div>
            <small>{{t.owner}} · {{stamp(t.updatedAt)}} 更新</small><p>{{t.history.at(-1)?.note}}</p>
          </div>
          <button v-if="school.enabled" class="link" @click="progress(t.id)">{{t.customer?'校方对话':'跟进工单'}}<ChevronRight/></button>
        </article>
      </template>
      <template v-if="tab==='audit'">
        <article v-for="a in board.audit.slice(0,limit)" :key="a.id">
          <History/>
          <div class="grow"><b>{{a.action}}</b><small>{{a.actor}} · {{stamp(a.createdAt)}}</small><p v-if="a.detail">{{a.detail}}</p></div>
        </article>
      </template>
      <p class="empty" v-if="!total">暂无{{panes[tab]}}记录</p>
      <button v-if="total>limit" class="link more" @click="limit+=12">加载更多（已显示 {{limit}} / {{total}}）</button>
    </div>
  </section>
</template>
<style scoped>
.heading{margin:14px 0}
.heading h2{font-size:20px}
.credentials{margin-top:13px}
.credentials .link{padding-block:0}
.danger{color:#a53833}
.snapshot .notice{margin-top:12px}
dl{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));background:#f5f9f8;border-radius:10px;padding:15px 0;margin-top:12px}
dl>div{padding-inline:20px}
dl>div+div{border-left:1px solid #dae6e4}
dt{color:var(--muted);font-size:13px}
dd{margin-top:6px;font-weight:600}
.tabs{border-bottom:1px solid var(--line);padding:0 22px;gap:4px 18px}
.tabs button{padding:15px 0;border-bottom:3px solid transparent;font-weight:550;color:#526f69}
.tabs button[aria-pressed=true]{border-color:var(--teal);color:var(--teal)}
.tabs span{margin-left:6px;border-radius:10px;font-size:12px;background:var(--tint);color:var(--teal);padding:2px 7px}
.tabs button:first-child span{background:#fff0de;color:var(--amber)}
.body{padding:4px 24px}
article{padding:16px 0;display:flex;align-items:center;gap:12px}
article+article,.hint+article,.controls+article{border-top:1px solid var(--line)}
article :is(p,small){margin-top:4px}
article p{font-size:13px;white-space:pre-wrap}
article>.row{max-width:46%;justify-content:flex-end;gap:12px}
article>svg{align-self:flex-start;margin-top:3px;color:var(--teal)}
.hint,.empty,.controls{padding:14px 0}
.controls .hint{padding:0}
summary{font-size:12px;color:var(--teal);cursor:pointer;width:fit-content}
details{margin-top:5px}
.empty{text-align:center;padding:30px 0}
.more{margin:10px auto 14px}
@media(max-width:760px){
  dl{grid-template-columns:repeat(3,minmax(0,1fr));gap:15px}
  dl>div,dl>div+div{border:0;padding-inline:10px}
  .tabs{padding:8px 15px;gap:0 14px}.tabs button{font-size:13px;padding:8px 0}
  .body{padding:0 16px}
  article{flex-direction:column;align-items:flex-start}
  article>.row{max-width:100%;justify-content:flex-start}
  .controls .hint{flex-basis:100%}
}
@media(max-width:430px){
  dl{grid-template-columns:1fr 1fr}
  .heading h2{font-size:17px}
}
</style>

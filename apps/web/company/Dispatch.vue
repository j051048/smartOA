<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { CalendarClock, ChevronRight, Copy, Download, FileSignature, Headset, KeyRound, PackageCheck, Plus, Search } from '@lucide/vue'
import { deliveryLabels, dispatchLabels, modes, nextMonth, pendingReview, progressLabels, reason, request, rolloutLabels, stamp,
  type DispatchOrder, type Draft, type Rollout, type Tab, type View } from './company'

const p=defineProps<{v:View}>()
const emit=defineEmits<{go:[tab:Tab,code?:string],edit:[draft:Draft]}>()
const ops=computed(()=>p.v.role==='ops')
const query=ref(''),chosen=ref(''),filter=ref(''),copyInfo=ref(''),page=ref(1)
const mode=ref<keyof typeof modes>('files_only')
const hasPending=computed(()=>new Set(p.v.dispatches.filter(d=>d.state==='pending').map(d=>d.schoolCode)))
const schools=computed(()=>{
  const profiles=new Map(p.v.schools.map(s=>[s.schoolCode,s]))
  const search=query.value.trim().toLowerCase()
  return p.v.rollout.map(r=>{
    const s=profiles.get(r.schoolCode)!
    const pending=hasPending.value.has(r.schoolCode)
    const issue=r.status!=='ready'||(!r.hasNext&&r.daysLeft<=7)
    const flag=!s.enabled?'已停用':pending?'待回执':r.status!=='ready'?rolloutLabels[r.status]:issue?'授权将到期':r.sequence?'已登记版本':'可交付'
    return {s,r,pending,issue,flag}
  }).filter(({s,r,pending,issue})=>s&&[s.name,s.schoolCode,r.contract].join(' ').toLowerCase().includes(search)&&
    (!filter.value||(filter.value==='pending'?pending:filter.value==='issue'?s.enabled&&issue:r.openTickets>0)))
    .sort((a,b)=>Number(b.pending)-Number(a.pending))
})
const selected=computed(()=>schools.value.find(x=>x.s.schoolCode===chosen.value)??schools.value[0])
const code=computed(()=>selected.value?.s.schoolCode??'')
const r=computed(()=>selected.value?.r)
const history=computed(()=>p.v.dispatches.filter(d=>d.schoolCode===code.value))
const pending=computed(()=>history.value.find(d=>d.mode===mode.value&&d.state==='pending'))
const recent=computed(()=>history.value.filter(d=>d.mode===mode.value))
const sequence=computed(()=>mode.value==='docker'?r.value?.sequence:r.value?.drillSequence)
const tickets=computed(()=>new Map(p.v.tickets.filter(t=>t.schoolCode===code.value).map(t=>[t.id,t])))
const reviewing=computed(()=>pendingReview(p.v,code.value,p.v.currentMonth))
const next=computed(()=>nextMonth(p.v.currentMonth))
const following=computed(()=>p.v.contracts.find(c=>c.schoolCode===code.value&&c.fromMonth<=next.value&&next.value<=c.toMonth))
const nextPending=computed(()=>pendingReview(p.v,code.value,next.value))
const initials=computed(()=>r.value?.status==='unsigned'||r.value?.status==='expired')
function expires(row:Rollout){return row.daysLeft?'剩 '+row.daysLeft+' 天':'今天到期'}
function edit(d:Draft){emit('edit',{...d,schoolCode:code.value})}
function open(tab:Tab){emit('go',tab,code.value)}
function handleTicket(d:DispatchOrder){
  const ticket=tickets.value.get(d.ticket)
  if(ticket)edit({action:'progress',ticket})
  else edit({action:'serviceDispatch',dispatch:d})
}
async function copy(hash:string){
  try{
    await navigator.clipboard.writeText(hash)
    copyInfo.value='摘要已复制，请使用独立渠道发送给校方。'
  }catch{copyInfo.value='浏览器未允许复制，请手动选择下方交付文件摘要。'}
}
const building=ref(false),packageInfo=ref(''),packageFailed=ref(false)
let generation=0
function resetPackage(){
  generation++
  building.value=false
  packageInfo.value=''
  packageFailed.value=false
}
async function downloadPackage(d:DispatchOrder){
  if(building.value||!p.v.packages||d!==pending.value)return
  const current=++generation
  building.value=true
  packageFailed.value=false
  packageInfo.value='正在核对交付单、镜像和签名，大包需要几分钟。请留在本页。'
  try{
    const result=await request<{id:string;filename:string;size:number}>('package',{id:d.id},p.v.csrf)
    if(current!==generation||pending.value?.id!==result.id)return
    const a=document.createElement('a')
    a.href='/ops/package?id='+encodeURIComponent(d.id)
    a.download=result.filename
    a.target='_blank'
    a.rel='noopener'
    document.body.appendChild(a)
    a.click()
    a.remove()
    packageInfo.value='已请求下载 '+(result.size/1048576).toFixed(1)+' MiB。请在浏览器核对下载结果，中断时请重新生成。'
  }catch(e){
    if(current!==generation)return
    packageInfo.value=reason(e)
    packageFailed.value=true
  }finally{
    if(current===generation)building.value=false
  }
}
watch(()=>pending.value?.id,resetPackage)
onBeforeUnmount(resetPackage)
watch(code,()=>{
  mode.value=history.value.find(d=>d.state==='pending')?.mode??history.value[0]?.mode??'files_only'
},{immediate:true})
watch([code,mode,history],()=>{page.value=1;copyInfo.value=''})
</script>

<template>
<div class="work" :class="{single:v.rollout.length<=1}">
  <aside v-if="v.rollout.length>1" class="panel schools">
    <div class="head"><h2>学校进度</h2><small>{{schools.length}} 所</small></div>
    <label class="lookup"><Search/><input v-model="query" type="search" aria-label="搜索交付学校" placeholder="校名或校码"></label>
    <select v-model="filter" aria-label="筛选交付学校">
      <option value="">全部进度</option><option value="pending">待回执</option>
      <option value="issue">合同或授权待跟进</option><option value="service">有未结工单</option>
    </select>
    <div class="list">
      <button v-for="x in schools" :key="x.s.schoolCode" :aria-current="x.s.schoolCode===code" @click="chosen=x.s.schoolCode">
        <span><b>{{x.s.name}}</b><small>{{x.s.schoolCode}}</small></span>
        <span :class="['tag',!x.s.enabled?'slate':x.pending?'blue':x.issue?'amber':'']">{{x.flag}}</span>
      </button>
    </div>
    <select v-if="schools.length" class="choose" aria-label="切换交付学校" :value="code" @change="chosen=($event.target as HTMLSelectElement).value">
      <option v-for="x in schools" :key="x.s.schoolCode" :value="x.s.schoolCode">{{x.s.name}} · {{x.flag}}</option>
    </select>
  </aside>
  <div v-if="selected&&r" class="detail">
    <section class="panel padded">
      <div class="head">
        <div><h2>{{selected.s.name}}</h2><small>{{code}} · {{selected.s.owner||'未分配负责人'}}</small></div>
        <div class="row wrap">
          <button class="link" @click="open('remote')">远程运维<ChevronRight/></button>
          <button class="link" @click="open('tickets')"><Headset/>售后工单（{{r.openTickets}} 未结）<ChevronRight/></button>
        </div>
      </div>
      <dl class="stages">
        <div><dt class="row"><FileSignature/>合同签约</dt>
          <dd>{{r.status==='ready'||r.status==='missing'?'履约中':rolloutLabels[r.status]}}</dd>
          <small v-if="r.toMonth">{{r.toMonth}} 到期</small>
        </div>
        <div><dt class="row"><KeyRound/>本月授权</dt>
          <dd>{{r.status==='ready'?'已签发':reviewing?'待复核':'未签发'}}</dd>
          <small>{{r.status==='ready'?expires(r):v.currentMonth}}</small>
        </div>
        <div><dt class="row"><CalendarClock/>下月授权</dt>
          <dd>{{r.hasNext?'已签发':nextPending?'待复核':'未签发'}}</dd>
          <small>{{next}}</small>
        </div>
        <div><dt class="row"><PackageCheck/>正式版本</dt>
          <dd>{{r.release||'尚未登记'}}</dd>
          <button class="link" @click="open('deliveries')">{{r.sequence?'#'+r.sequence+' · ':''}}查看履历<ChevronRight/></button>
        </div>
      </dl>
      <small v-if="r.status==='ready'" class="scope">{{r.contract?r.contract+' · ':''}}授权状态按公司签发记录展示。校方实际生效月份以现场检查为准。</small>
      <div v-if="!selected.s.enabled" class="notice amber">该校已停用，请联系商务运营核实。</div>
      <div v-else-if="r.status!=='ready'" class="head">
        <p class="hint">{{initials?'本月无生效合同。':r.status==='upcoming'?'合同将于 '+r.fromMonth+' 生效。':reviewing?'签发申请等待复核。':'需由商务申请签发本月套餐。'}}签发后可生成交付单。</p>
        <template v-if="ops">
          <button v-if="initials" class="btn" @click="edit({action:'contract'})">登记合同</button>
          <button v-else-if="reviewing||r.status==='upcoming'" class="link" @click="open(reviewing?'reviews':'contracts')">查看详情<ChevronRight/></button>
          <button v-else class="btn" @click="edit({action:'plan'})">申请签发</button>
        </template>
      </div>
      <div v-else-if="!r.hasNext&&r.daysLeft<=7" class="head notice amber">
        <span>本月授权{{expires(r)}}。{{nextPending?'下月签发申请待复核。':'请跟进下月授权，避免智能服务中断。'}}</span>
        <button v-if="ops" class="link" @click="nextPending?open('reviews'):following?edit({action:'plan',contract:following,month:next}):open('contracts')">
          {{nextPending?'查看复核':following?'申请下月授权':'核对续签'}}<ChevronRight/></button>
      </div>
    </section>
    <section class="panel padded flow">
      <div class="head">
        <h2>交付单</h2>
        <div class="row tabs">
          <button v-for="(label,key) in modes" :key="key" :aria-pressed="mode===key" :data-mode="key" @click="mode=key">
            {{label}}<span v-if="history.some(d=>d.mode===key&&d.state==='pending')"> · 待回执</span>
          </button>
        </div>
      </div>
      <div class="head">
        <div class="grow">
          <b>{{pending?'等待学校回执':sequence?'已登记序号 #'+sequence:'尚未登记'+modes[mode]}}</b>
          <p class="hint">{{mode==='docker'?'校方完成安装、初始化和验收后，核对回执并登记版本。':'演练单独记录进度，验收后不更新正式版本。'}}</p>
        </div>
        <button v-if="ops&&!pending&&r.status==='ready'&&selected.s.enabled" id="new-dispatch" class="btn primary" @click="edit({action:'dispatch',mode})">
          <Plus/>{{sequence?'生成升级单':'生成交付单'}}
        </button>
      </div>
      <article v-for="d in recent.slice((page-1)*5,page*5)" :key="d.id" :class="{current:d.state==='pending'}">
        <div class="head">
          <b>{{deliveryLabels[d.action]}} · {{d.target.release}} #{{d.target.sequence}}</b>
          <span :class="['tag',d.state==='pending'?'blue':d.state==='accepted'?'':'slate']">{{d.state==='accepted'&&d.mode==='files_only'?'演练已验收':dispatchLabels[d.state]}}</span>
        </div>
        <small>{{stamp(d.createdAt)}} 创建 · 数据库 {{d.target.schema}} · {{d.month}} 授权</small>
        <div v-if="d.state==='pending'" class="guides">
          <div v-if="ops" class="row wrap">
            <button v-if="d.mode==='docker'&&v.packages" class="btn primary" :disabled="building" data-action="package" @click="downloadPackage(d)">
              <PackageCheck/>{{building?'正在验签…':'一键生成学校交付包'}}
            </button>
            <a class="btn" :href="'/ops/dispatch?id='+encodeURIComponent(d.id)" download><Download/>下载交付文件</a>
            <button class="link" data-action="copy" @click="copy(d.sha256)"><Copy/>复制摘要</button>
          </div>
          <template v-if="ops&&d.mode==='docker'">
            <small v-if="!v.packages" class="hint">{{v.demo?'演示环境未接入正式发行库。':'公司尚未配置签名发行库，请联系运维。'}}仍可单独下载交付文件。</small>
            <small v-else>含本校交付单、四个已签名镜像{{d.action==='install'?'及 MySQL 8.4 镜像':''}}。安装工具和两把公钥请独立交接。</small>
            <small v-if="packageInfo" role="status" :class="{problem:packageFailed}">{{packageInfo}}</small>
          </template>
          <small v-if="ops" role="status">{{copyInfo||'请通过另一可信渠道向校方确认交付单摘要。该摘要仅对应 handoff.json。'}}</small>
          <small v-else>请联系商务运营下发文件。学校完成验收后，向校方独立核实回执摘要。</small>
          <small>交付文件 SHA-256　<span class="digest">{{d.sha256}}</span></small>
        </div>
        <p v-if="d.note" class="hint">{{d.note}}</p>
        <details v-if="d.state==='pending'">
          <summary>校方如何完成验收</summary>
          <small>1. 独立核对交付文件摘要和两把公钥，用 school-delivery 预检版本，核实后执行部署并保存证明。</small>
          <small v-if="d.mode==='files_only'">2. 使用隔离测试学校完成初始化。部署时选 --files-only，验收时选 --isolated。</small>
          <small v-else>2. 在维护窗口完成版本切换及开校检查。升级前应核实备份，切换后核对运行版本。</small>
          <small>3. 校方用 school-acceptance 验收并导入本月套餐，将回执文件与独立摘要分开发送。无需交出账号或口令。</small>
        </details>
        <details>
          <summary>核对单号与版本</summary>
          <small>交付单　{{d.id}}</small>
          <small v-if="d.serial">授权码　{{d.serial}}</small>
          <small>提交标识　{{d.target.revision}}</small>
          <small>清单摘要　{{d.target.id}}</small>
          <small v-if="d.state!=='pending'">交付文件摘要　{{d.sha256}}</small>
          <small v-if="d.receiptHash">回执摘要　{{d.receiptHash}}</small>
          <small v-if="d.backup">升级备份　{{d.backup}}</small>
          <small v-if="d.finishedAt">办结时间　{{stamp(d.finishedAt)}}</small>
        </details>
        <div class="row wrap actions">
          <button v-if="selected.s.enabled&&['pending','expired'].includes(d.state)" data-action="acceptDispatch" class="btn primary" @click="edit({action:'acceptDispatch',dispatch:d})">
            {{d.state==='expired'?'补录当月回执':'核对回执'}}
          </button>
          <button v-if="ops&&['pending','expired'].includes(d.state)" class="link" data-action="cancelDispatch" @click="edit({action:'cancelDispatch',dispatch:d})">取消交付单</button>
          <button class="link" data-action="serviceDispatch" @click="handleTicket(d)">
            <Headset/>{{d.ticket?'工单 #'+d.ticket+' · '+progressLabels[tickets.get(d.ticket)?.state||'open']:'转售后工单'}}
          </button>
        </div>
      </article>
      <div v-if="recent.length>5" class="row pager">
        <button class="btn" :disabled="page<=1" @click="page--">上一页</button>
        {{page}} / {{Math.ceil(recent.length/5)}}
        <button class="btn" :disabled="page*5>=recent.length" @click="page++">下一页</button>
      </div>
    </section>
  </div>
  <section v-else class="panel padded">
    <h2>{{v.rollout.length?'没有匹配的学校':'尚无可交付的学校'}}</h2>
    <button v-if="v.rollout.length" class="link" @click="filter=query=''">清除搜索和筛选</button>
    <button v-else-if="ops" class="link" @click="edit({action:'school'})">新增学校<ChevronRight/></button>
  </section>
</div>
</template>

<style scoped>
.work,.detail,.flow,.guides{display:grid;gap:18px;grid-template-columns:minmax(0,1fr);align-content:start}
.work{grid-template-columns:minmax(245px,0.8fr) minmax(0,2.2fr);align-items:start}
.work.single{grid-template-columns:minmax(0,1fr)}
.schools{padding:18px 14px 12px;display:grid;gap:12px}
.lookup{position:relative}
.lookup svg{position:absolute;top:11px;left:11px;color:var(--muted)}
.lookup input{padding-left:36px}
.list{max-height:62vh;overflow:auto}
.list button{width:100%;padding:13px 9px;display:flex;align-items:center;justify-content:space-between;gap:8px;border-radius:9px}
.list button:hover,.list button[aria-current=true]{background:#eef7f4}
.list button[aria-current=true]{box-shadow:inset 3px 0 var(--teal);color:var(--teal)}
.list .tag{flex:none}
.choose{display:none}
.stages{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:20px 0 8px;padding:15px 0;border-top:1px solid var(--line)}
.stages>div+div{border-left:1px solid var(--line);padding-left:17px}
.stages>div{padding-right:7px}
.stages dt{color:var(--muted);font-size:13px}
.stages dt svg{width:16px;color:var(--teal)}
.stages dd{font-size:16px;font-weight:600;margin:7px 0 2px}
.stages button{font-size:12px;padding:0}
.scope{margin:-5px 0 12px}
.tabs{border-radius:9px;background:#f2f6f6;padding:4px;gap:2px;flex-wrap:wrap}
.tabs button{padding:6px 12px;color:#506966;font-size:13px}
.tabs button[aria-pressed=true]{background:white;border-radius:6px;color:var(--teal);font-weight:600;box-shadow:0 1px 4px #19382d1c}
.hint{margin-top:4px}
article{padding-top:15px;border-top:1px solid var(--line)}
article.current{padding:17px;border:1px solid #bddfd4;border-radius:11px;background:#f7fcfa}
article small{margin-top:4px}
.guides{border-top:1px solid var(--line);padding-top:13px;margin-top:14px;gap:4px}
.guides a{text-decoration:none}
.guides .problem{color:#a73328}
.digest{user-select:all}
details{margin:11px 0;color:var(--muted);font-size:13px}
summary{cursor:pointer;width:fit-content}
.actions{gap:15px}
.actions>:last-child{margin-left:auto}
.pager{justify-content:center}
@media(max-width:1170px){
  .stages{grid-template-columns:1fr 1fr;gap:16px}
  .stages>div:nth-child(3){padding-left:0;border:0}
}
@media(max-width:865px){
  .work{grid-template-columns:minmax(0,1fr);gap:13px}
  .schools{grid-template-columns:minmax(0,1fr) minmax(0,1fr);padding:12px;gap:8px}
  .schools .head,.list{display:none}
  .choose{display:block;grid-column:1/-1}
  .actions{gap:10px}
}
@media(max-width:540px){
  .flow>.head>.grow{flex-basis:100%}
  .detail{gap:13px}
  article.current{padding:12px}
  .actions>:last-child{margin-left:0}
}
</style>

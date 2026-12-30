<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, BadgeCheck, Bell, ChartColumn, ContactRound, ScrollText, BookOpenCheck, CalendarClock, CheckCircle2, ChevronRight, CirclePlus, FileSignature, Headset, KeyRound, PackageCheck, School, Wallet } from '@lucide/vue'
import { points } from '../src/school-billing'
import { MonitorCog } from '@lucide/vue'
import { money, nextMonth, pendingOrders, pendingReview, stamp, type Draft, type Tab, type View } from './company'

const p=defineProps<{v:View}>()
defineEmits<{go:[tab:Tab,schoolCode?:string],edit:[draft:Draft]}>()
const schools=computed(()=>new Map(p.v.schools.map(s=>[s.schoolCode,s])))
const active=computed(()=>p.v.contracts.filter(c=>c.status==='active'&&schools.value.get(c.schoolCode)?.enabled))
const licensed=computed(()=>new Set(p.v.licenses.filter(l=>l.month===p.v.currentMonth&&l.kind==='plan').map(l=>l.schoolCode)))
const needsPlan=computed(()=>active.value.filter(c=>!licensed.value.has(c.schoolCode)&&!pendingReview(p.v,c.schoolCode,p.v.currentMonth)))
const tickets=computed(()=>p.v.tickets.filter(t=>t.state!=='closed').sort((a,b)=>Number(b.priority==='high')-Number(a.priority==='high')))
const pending=computed(()=>pendingOrders(p.v))
const missing=computed(()=>{
  const last=nextMonth(p.v.currentMonth,-1)
  const settled=new Set(p.v.statements.filter(s=>s.month===last).map(s=>s.schoolCode))
  return p.v.licenses.filter(l=>l.kind==='plan'&&l.month===last&&!settled.has(l.schoolCode))
})
const waiting=computed(()=>p.v.reviews.filter(r=>r.state==='pending'))
const unread=computed(()=>p.v.alerts.filter(a=>!a.read))
const earnings=computed(()=>p.v.income.filter(x=>x.month===p.v.currentMonth).reduce((sum,x)=>sum+x.receivedCents,0))
const titles={ops:'学校运营总览',admin:'员工与权限总览',reviewer:'授权复核总览',finance:'收款与对账',support:'交付与售后'}
const cards=computed(()=>{
  const n=p.v.schools.filter(s=>s.enabled).length
  const schoolsCard=['schools','客户学校',School,p.v.schools.length,n+' 所启用'] as const
  const supportCard=['tickets','未结工单',Headset,tickets.value.length,tickets.value.filter(t=>t.priority==='high').length+' 项紧急'] as const
  const reviewCard=['reviews','待复核',BadgeCheck,waiting.value.length,'通过后自动签发'] as const
  if(p.v.role==='reviewer')return [schoolsCard,['contracts','履约中合同',FileSignature,active.value.length,'已启用学校'],reviewCard] as const
  if(p.v.role==='admin')return [schoolsCard,['staff','员工账号',ContactRound,p.v.staff.length,p.v.staff.filter(e=>e.enabled).length+' 人启用'],
    ['audit','操作记录',ScrollText,p.v.audit.length,'最近 500 条']] as const
  if(p.v.role==='support')return [schoolsCard,['deliveries','交付记录',PackageCheck,p.v.deliveries.length,'含安装、升级及回退'],supportCard] as const
  return [schoolsCard,['licenses','本月已签套餐',KeyRound,licensed.value.size,needsPlan.value.length+' 所待签发'],
    ['reminders','未读提醒',Bell,unread.value.length,p.v.renewals.length+' 份合同待续费'],
    ['income','本月充值实收',ChartColumn,money(earnings.value),'按实际核收时间统计']] as const
})
const tasks=computed(()=>{
  const rows:Array<{title:string;desc:string;tab:Tab;code:string;draft?:Draft}>=[]
  const ops=p.v.role==='ops',finance=p.v.role==='finance'
  if(p.v.role==='reviewer')for(const r of waiting.value)
    rows.push({title:(r.kind==='credit'?'充值':'套餐')+' · '+r.month+' · '+r.plan,desc:r.applicant+' · '+points(r.amount)+' 积分',tab:'reviews',code:r.schoolCode})
  if(p.v.role==='admin')for(const e of p.v.staff.filter(e=>e.enabled&&e.mustChange))
    rows.push({title:e.name+' · '+e.username,desc:'等待员工首次登录并修改密码',tab:'staff',code:''})
  if(ops||finance)for(const order of pending.value){
    rows.push({title:order.needsConfirmation?'实名核对历史收款':finance?'核实充值到账':'申请签发充值',desc:points(order.amount)+' 积分 · '+money(order.amountCents),
      tab:'orders',code:order.schoolCode,draft:{action:finance?'receive':'credit',order}})
  }
  if(ops)for(const c of needsPlan.value)rows.push({title:'申请签发本月套餐',desc:c.plan+' · '+points(c.amount)+' 积分',tab:'licenses',
    code:c.schoolCode,draft:{action:'plan',contract:c}})
  if(ops||p.v.role==='support')for(const d of p.v.dispatches.filter(d=>d.state==='pending'))
    rows.push({title:(d.mode==='docker'?'正式交付':'离线演练')+'待回执',desc:d.target.release+' #'+d.target.sequence,tab:'dispatch',code:d.schoolCode})
  if(finance)for(const l of missing.value)rows.push({title:'核对上月账单',desc:l.month+' · '+l.plan,tab:'statements',
    code:l.schoolCode,draft:{action:'statement'}})
  if(ops||finance||p.v.role==='support')for(const ticket of tickets.value){
    if(ticket.customerState==='resolved')continue
    rows.push({title:(ticket.priority==='high'?'紧急 · ':'')+ticket.title,desc:(ticket.customer?'校方工单 · ':'')+ticket.owner+' · '+stamp(ticket.updatedAt),
      tab:'tickets',code:ticket.schoolCode,draft:finance?undefined:{action:'progress',ticket}})
  }
  return rows
})
const shortcuts=computed(()=>{
  const ops=[['school','新增学校',CirclePlus],['contract','新增合同',FileSignature],['plan','申请签发套餐',KeyRound],['order','导入订单',Wallet]] as const
  const support=[['dispatch','交付中心',PackageCheck],['remote','远程运维',MonitorCog],['ticket','新建工单',Headset]] as const
  if(p.v.role==='ops')return [...ops,...support]
  if(p.v.role==='support')return support
  return [['statement','核对账单',BookOpenCheck]] as const
})
</script>

<template>
  <section class="panel hero">
    <div><p>{{v.currentMonth}} 账期</p>
      <h1>{{titles[v.role]}}</h1>
    </div>
  </section>
  <section class="panel cards">
    <button v-for="[key,title,icon,count,detail] in cards" :key="key" @click="$emit('go',key)">
      <span class="row"><component :is="icon"/>{{title}}<ArrowUpRight class="arrow"/></span>
      <strong>{{count}}</strong><small>{{detail}}</small>
    </button>
  </section>
  <section v-if="v.role==='reviewer'||v.role==='admin'" class="panel quick padded">
    <h2>常用操作</h2>
    <button v-if="v.role==='reviewer'" @click="$emit('go','reviews')"><BadgeCheck/>查看签发申请</button>
    <template v-else>
      <button @click="$emit('go','staff')"><ContactRound/>管理员工账号</button>
      <button @click="$emit('go','audit')"><ScrollText/>核对操作记录</button>
    </template>
  </section>
  <section v-else class="panel quick padded">
    <h2>常用操作</h2>
    <button v-for="[key,title,icon] in shortcuts" :id="'quick-'+key" :key="key" @click="key==='dispatch'||key==='remote'?$emit('go',key):$emit('edit',{action:key})">
      <component :is="icon"/>{{title}}
    </button>
  </section>
  <div class="sections" :class="{single:!['ops','finance'].includes(v.role)}">
    <section class="panel padded">
      <div class="head"><h2>优先处理 <span class="tag">{{tasks.length}}</span></h2><small>最多显示 6 项</small></div>
      <button v-for="(row,i) in tasks.slice(0,6)" :key="i" class="todo"
        @click="row.draft?$emit('edit',{...row.draft,schoolCode:row.code}):$emit('go',row.tab,row.code)">
        <span class="grow"><b>{{row.title}}</b><small>{{row.code?schools.get(row.code)?.name+' · ':''}}{{row.desc}}</small></span>
        <ChevronRight/>
      </button>
      <p v-if="!tasks.length" class="empty row"><CheckCircle2/>暂无待处理项目</p>
    </section>
    <section v-if="v.role==='ops'||v.role==='finance'" class="panel padded">
      <div class="head"><h2>合同续费提醒</h2><button class="link" @click="$emit('go','contracts')">查看合同<ChevronRight/></button></div>
      <button v-for="c in v.renewals.slice(0,6)" :key="c.schoolCode+'-'+c.contract" class="todo"
        @click="v.role==='ops'?$emit('edit',{action:'follow',schoolCode:c.schoolCode,follow:c}):$emit('go','contracts',c.schoolCode)">
        <span class="grow"><b>{{schools.get(c.schoolCode)?.name}}</b><small>{{c.contract}} · {{c.toMonth}} 到期</small>
          <small v-if="c.followNote" class="one-line">{{c.followNote}}</small>
        </span>
        <span :class="['tag',c.daysLeft<0?'red':'amber']">{{c.daysLeft<0?'已到期':c.daysLeft?'剩 '+c.daysLeft+' 天':'今天到期'}}</span>
      </button>
      <p v-if="!v.renewals.length" class="empty row"><CheckCircle2/>暂无到期或 30 天内到期的未续合同</p>
    </section>
  </div>
</template>
<style scoped>
.hero{padding:24px 28px;background:url('../public/desk-campus.svg') no-repeat right bottom / auto 100%,linear-gradient(105deg,#e3f7ef,#edf7fc);border-color:#d9eee8}
.hero p{color:var(--teal);font-weight:600;letter-spacing:.08em;margin-bottom:5px}
.cards{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);padding-block:19px}
.cards button{padding-inline:24px}
.cards button+button{border-left:1px solid var(--line)}
.cards svg,.quick svg,.todo svg,.empty svg{color:var(--teal)}
.arrow{margin-left:auto;opacity:.55;width:15px}
.cards strong{display:block;font-size:28px;line-height:1.4;margin-block:6px 1px}
.cards strong{font-size:clamp(18px,2.2vw,28px)}.cards button:hover,.todo:hover b{color:var(--teal)}
.quick{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding-block:18px}
.quick button{display:flex;gap:7px;align-items:center;justify-content:center;flex:1 1 112px;background:#f2f7f6;min-height:42px;padding:6px;border-radius:8px}
.quick button:hover,.todo:hover{background:#eaf6f3}
.quick h2{margin-right:8px}
.sections{display:grid;gap:18px;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr)}
.sections.single{grid-template-columns:1fr}
.head{margin-bottom:10px}
.todo{display:flex;width:100%;gap:12px;align-items:center;padding:13px 0}
.todo+.todo{border-top:1px solid var(--line)}
.todo small{margin-top:4px}
.one-line{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.empty{font-size:13px;min-height:90px;justify-content:center}
@media(max-width:840px){
  .cards button{padding-inline:15px}.hero{padding:20px 23px}.quick h2{width:100%}
}
@media(max-width:720px){
  .cards{grid-auto-flow:row;grid-template-columns:1fr 1fr;row-gap:18px}
  .cards button:nth-child(3){border:0}.cards .arrow{display:none}
  .sections{grid-template-columns:minmax(0,1fr);gap:13px}.hero{padding:17px 14px;background-size:auto 78%,cover}
  .hero h1{font-size:18px}.quick button{flex-basis:40%}
}
</style>

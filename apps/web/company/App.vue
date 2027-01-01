<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { ArrowRight, BadgeCheck, Bell, BookOpenCheck, ChartColumn, ContactRound, KeySquare, CheckCircle2, CircleAlert, FileSignature, Headset, KeyRound, LayoutDashboard, LogOut, Menu, PackageCheck, RefreshCw, Rocket, School, ScrollText, ShieldCheck, Wallet, X } from '@lucide/vue'
import emblem from '../public/emblem.svg?url'
import { LoginRequired, pendingOrders, reason, request, roles, type Draft, type Role, type PersonalAction, type RenewalAlert, type Tab, type View } from './company'
import {qrImage} from '../src/meeting-qr'
import Overview from './Overview.vue'
import Records from './Records.vue'
import Operation from './Operation.vue'
import AccountAction from './AccountAction.vue'
import Income from './Income.vue'
import Dispatch from './Dispatch.vue'
import Gateway from './Gateway.vue'
import Remote from './Remote.vue'
import Service from './Service.vue'
import Business from './Business.vue'
import { Network, MonitorCog, MessagesSquare, ChartNoAxesCombined } from '@lucide/vue'

const nav = [
  ['home','运营概览',LayoutDashboard,''],
  ['business','经营看板',ChartNoAxesCombined,''],
  ['schools','客户学校',School,'客户与签约'],
  ['staff','员工与权限',ContactRound,'账号与权限'],
  ['contracts','合同与续费',FileSignature,''],
  ['reminders','续费提醒',Bell,''],
  ['licenses','授权签发',KeyRound,'授权与账务'],
  ['reviews','签发复核',BadgeCheck,''],
  ['orders','充值收款',Wallet,''],
  ['statements','月度对账',BookOpenCheck,''],
  ['income','收入统计',ChartColumn,''],
  ['gateway','AI 网关与计费',Network,''],
  ['dispatch','交付中心',Rocket,'交付与售后'],
  ['service','校方服务',MessagesSquare,''],
  ['remote','远程运维',MonitorCog,''],
  ['deliveries','交付版本',PackageCheck,''],
  ['tickets','售后工单',Headset,''],
  ['audit','操作记录',ScrollText,'']
] as const
const view=shallowRef<View>()
const username=ref(''),password=ref(''),tab=ref<Tab>('home')
type Checkpoint={step:'activate'|'pair'|'verify';challenge:string;secret?:string;expiresAt:number}
const step=shallowRef<Checkpoint>(),proof=ref('')
const qr=computed(()=>{
  const seed=step.value?.secret
  if(!seed)return ''
  const issuer='ZhiXing OA'
  return qrImage('otpauth://totp/'+encodeURIComponent(issuer)+':'+encodeURIComponent(username.value)+
    '?secret='+seed+'&issuer='+encodeURIComponent(issuer)+'&algorithm=SHA1&digits=6&period=30')
})
let codeTimer:number
function forgetStep(){
  window.clearTimeout(codeTimer)
  step.value=undefined
  proof.value=''
  error.value=''
}
const gatewayMonth=ref('')
const gatewayFailures=ref(false)
const serviceTicket=ref(0)
const panel=shallowRef<Draft>(), schoolCode=ref(''), open=ref(false), busy=ref(false), checking=ref(true)
const error=ref(''),notice=ref('')
const account=shallowRef<PersonalAction>()
const visible:Partial<Record<Role,Tab[]>>={
  admin:['home','schools','staff','audit'],
  support:['home','schools','dispatch','service','remote','deliveries','tickets'],
  reviewer:['home','schools','contracts','reviews']
}
const items=computed(()=>nav.filter(([key])=>visible[view.value!.role]?.includes(key)??
  (key!=='staff'&&(!['dispatch','remote','service'].includes(key)||view.value!.role==='ops'))))
const heading=computed(()=>nav.find(([key])=>key===tab.value)?.[1])
// A gateway configuration always belongs to one school. Don't change the user's other list filters.
const selectedCode=computed({
  get:()=>{
    const v=view.value
    if(tab.value!=='gateway'||schoolCode.value||!v)return schoolCode.value
    return v.licenses.find(l=>l.month===v.currentMonth&&l.kind==='plan'&&v.schools.some(s=>s.schoolCode===l.schoolCode&&s.enabled))?.schoolCode
      ||v.schools[0]?.schoolCode||''
  },
  set:(code:string)=>{schoolCode.value=code;gatewayFailures.value=false}
})
const scoped=computed(()=>{
  const v=view.value, code=schoolCode.value
  if(!v||!code)return v
  const subset=<T extends {schoolCode:string}>(a:T[])=>a.filter(s=>s.schoolCode===code)
  return {...v,schools:subset(v.schools),reviews:subset(v.reviews),alerts:subset(v.alerts),income:subset(v.income),
    rollout:subset(v.rollout),dispatches:subset(v.dispatches),
    staff:v.staff.filter(e=>e.allSchools||e.schoolCodes.includes(code)),contracts:subset(v.contracts),renewals:subset(v.renewals),licenses:subset(v.licenses),
    orders:subset(v.orders),statements:subset(v.statements),deliveries:subset(v.deliveries),tickets:subset(v.tickets),audit:subset(v.audit)}
})
const counts=computed<Partial<Record<Tab,number>>>(()=>({
  reminders:scoped.value?.alerts.filter(a=>!a.read).length,
  reviews:scoped.value?.reviews.filter(r=>r.state==='pending').length,
  statements:scoped.value?.statements.filter(s=>s.gatewayStatus==='mismatch').length,
  dispatch:scoped.value?.dispatches.filter(d=>d.state==='pending').length,
  orders:scoped.value?pendingOrders(scoped.value).length:0,
  service:scoped.value?.tickets.filter(t=>t.customer&&(t.customerState==='open'||t.customerState==='working')).length,
  tickets:scoped.value?.tickets.filter(t=>t.state!=='closed').length
}))
function show(key:Tab) {
  open.value=false
  gatewayMonth.value=''
  gatewayFailures.value=false
  serviceTicket.value=0
  notice.value=''
  tab.value=key
  window.scrollTo(0,0)
}
function reset(){
  forgetStep()
  window.clearTimeout(lock)
  view.value=undefined
  account.value=undefined
  panel.value=undefined
  password.value=''
  schoolCode.value=''
  error.value=''
  show('home')
}
let lock:number,tick:number,lastDailyRefresh=0
function expire(){
  reset()
  error.value='登录已失效，请重新登录并核对办理结果。'
}
function changed(data:View,message:string){
  window.clearTimeout(lock)
  const expiresAt=data.expiresAt??Date.now()+20*60000
  lock=window.setTimeout(expire,Math.max(0,expiresAt-Date.now()))
  view.value={...data,expiresAt}
  panel.value=undefined
  error.value=''
  notice.value=message
  account.value=data.me.mustChange?{action:'password'}:undefined
  if(!data.schools.some(s=>s.schoolCode===schoolCode.value))schoolCode.value=''
}
async function update(path:'view'|'login'|'logout'){
  if(busy.value)return
  busy.value=true
  error.value=notice.value=''
  try{
    if(path==='logout'){
      await request(path,{},view.value?.csrf)
      reset()
    }else{
      const attempt=step.value
      const data=attempt&&path==='login'
        ? await request<Checkpoint|View>('factor',{challenge:attempt.challenge,code:proof.value})
        : await request<Checkpoint|View>(path,path==='login'?{username:username.value,password:password.value}:undefined)
      forgetStep()
      if('step' in data){
        step.value=data
        codeTimer=window.setTimeout(()=>{forgetStep();error.value='验证已超时，请重新登录。'},180000)
        return
      }
      if(data.role!==view.value?.role||data.me.username!==view.value.me.username)reset()
      changed(data,'')
    }
  }catch(e){
    if(e instanceof LoginRequired)reset()
    if(!(checking.value&&e instanceof LoginRequired))error.value=reason(e)
  }finally{password.value='';proof.value='';checking.value=false;busy.value=false}
}
async function markRead(a:RenewalAlert){
  if(busy.value||a.read||!view.value)return
  busy.value=true
  try{
    changed(await request<View>('action',{action:'readAlert',data:{schoolCode:a.schoolCode,id:a.id}},view.value.csrf),'提醒已标为已读。')
  }catch(e){
    if(e instanceof LoginRequired)expire()
    else error.value=reason(e)
  }finally{busy.value=false}
}
function edit(d:Draft){
  if(busy.value)return
  if(d.action==='progress'&&d.ticket?.customer){
    if(items.value.some(([tab])=>tab==='service')){
      go('service',d.ticket.schoolCode)
      serviceTicket.value=d.ticket.id
    }
    return
  }
  panel.value={schoolCode:schoolCode.value,...d}
}
function go(target:Tab,code?:string,month?:string,failures=false){
  if(!items.value.some(([key])=>key===target))return
  if(code!==undefined)schoolCode.value=code
  show(target)
  if(target==='gateway'&&month)gatewayMonth.value=month
  if(target==='gateway')gatewayFailures.value=failures
}
function saved(data:View,target:Tab,message:string,code:string){
  show(target)
  if(schoolCode.value&&schoolCode.value!==code)schoolCode.value=code
  changed(data,message)
}
// Never poll a live session to keep it open. Only re-read dates after a Beijing day boundary.
function checkTime(){
  const now=Date.now(),v=view.value
  if(!v)return
  if(v.expiresAt&&now>=v.expiresAt){expire();return}
  if(document.hidden||busy.value||panel.value||account.value||document.querySelector('dialog[open]')||now-lastDailyRefresh<60000)return
  if(v.today!==new Date(now+28800000).toISOString().slice(0,10)){
    lastDailyRefresh=now
    void update('view')
  }
}
onMounted(()=>{
  void update('view')
  tick=window.setInterval(checkTime,15000)
  document.addEventListener('visibilitychange',checkTime)
  window.addEventListener('pageshow',checkTime)
})
onUnmounted(()=>{
  window.clearInterval(tick)
  window.clearTimeout(lock)
  document.removeEventListener('visibilitychange',checkTime)
  forgetStep()
  window.removeEventListener('pageshow',checkTime)
})
</script>

<template>
  <div v-if="checking" class="signin" role="status">正在读取运营台…</div>
  <div v-else-if="!view||!scoped" class="signin">
    <div class="panel login">
      <div class="brand"><img :src="emblem" alt=""><div><b>知行校园</b><small>公司运营中心</small></div></div>
      <form @submit.prevent="update('login')">
        <template v-if="step">
          <div class="factor-step">
            <div class="row"><ShieldCheck/><strong>{{username}}</strong></div>
            <h1>{{step.step==='activate'?'首次登录验证':step.step==='pair'?'绑定身份验证器':'验证动态码'}}</h1>
            <p v-if="step.step==='activate'" class="hint">输入公司独立交付的个人激活码。请在三分钟内完成本步。</p>
            <p v-else-if="qr" class="hint">请在手机身份验证器中扫描下方二维码，添加账号后输入当前动态码。请勿分享或截图。</p>
            <p v-else class="hint">打开身份验证器，输入此账号的六位动态码。设备丢失请联系公司运维核验身份。</p>
          </div>
          <template v-if="qr">
            <img :src="qr" alt="个人验证器绑定二维码" class="factor-qr" />
            <details class="factor-setup"><summary>无法扫码，手动添加</summary><code>{{step.secret}}</code></details>
          </template>
          <label v-if="step.step==='activate'">个人激活码<input id="activation" v-model.trim="proof" type="password" maxlength="24" required autocomplete="off" :disabled="busy"></label>
          <label v-else>六位动态码<input id="otp" v-model="proof" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required autocomplete="one-time-code" :disabled="busy"></label>
        </template>
        <template v-else>
        <div><h1>登录运营中心</h1><p class="hint">使用公司分配的员工账号登录。</p></div>
        <label>员工账号<input id="username" v-model.trim="username" name="username" autocomplete="username" required maxlength="32" :disabled="busy" @input="error=''"></label>
        <label>登录密码<input id="password" v-model="password" type="password" name="password" required autocomplete="current-password" maxlength="128" :disabled="busy"></label>
        </template>
        <p v-if="error" class="notice red" role="alert">{{error}}</p>
        <button id="login" class="btn primary" :disabled="busy">{{busy?'验证中…':step?.step==='activate'?'下一步':step?.step==='pair'?'绑定并登录':step?'验证并登录':'登录'}}<ArrowRight/></button>
        <button v-if="step" type="button" class="link" :disabled="busy" @click="forgetStep">返回账号登录</button>
      </form>
    </div>
  </div>
  <div v-else-if="view.me.mustChange" class="signin"></div>
  <div v-else class="shell" :class="{open}" @keydown.esc="open=false">
    <button v-if="open" class="shade" aria-label="关闭导航" @click="open=false"></button>
    <aside class="sidebar">
      <div class="brand"><img :src="emblem" alt=""><div><b>知行校园</b><small>公司运营中心</small></div></div>
      <nav aria-label="公司运营">
        <template v-for="[key,name,icon,group] in items" :key="key">
          <div v-if="group" class="group">{{group}}</div>
          <button :id="'nav-'+key" :aria-current="key===tab?'page':undefined" :class="{active:tab===key}" @click="show(key)">
            <component :is="icon"/>{{name}}<span v-if="counts[key]" class="badge">{{counts[key]}}</span>
          </button>
        </template>
      </nav>
      <div class="foot"><span class="row"><ShieldCheck/>公司内部使用</span><small>账期按北京时间计算</small></div>
    </aside>
    <div>
      <header class="head top">
        <div class="row">
          <button class="mobile icon" aria-label="打开导航" :aria-expanded="open" @click="open=true"><Menu/></button>
          <h1>{{heading}}</h1>
        </div>
        <span v-if="view.demo" class="tag amber demo">演示环境 · 关闭服务后数据清空</span>
        <div class="row">
          <button class="icon" aria-label="刷新数据" title="刷新数据" :disabled="busy" @click="update('view')"><RefreshCw/></button>
          <div class="person">{{view.me.name}}<small>{{roles[view.role]}}</small></div>
          <button id="change-password" class="icon" aria-label="更改密码" title="更改密码" :disabled="busy" @click="account={action:'password'}"><KeySquare/></button>
          <button id="logout" class="icon" aria-label="退出登录" title="退出登录" :disabled="busy" @click="update('logout')"><LogOut/></button>
        </div>
      </header>
      <main class="main">
        <div class="head filter">
          <div class="row grow">
            <School/>
            <select id="school-filter" v-model="selectedCode" aria-label="按学校筛选" @change="notice='';serviceTicket=0">
              <option v-if="tab!=='gateway'" value="">{{view.me.allSchools?'全部学校':'分管学校'}}（{{view.schools.length}}）</option>
              <option v-else-if="!view.schools.length" value="">尚无学校</option>
              <option v-for="s in view.schools" :key="s.schoolCode" :value="s.schoolCode">{{s.name}} · {{s.schoolCode}}</option>
            </select>
            <button v-if="schoolCode&&tab!=='gateway'" class="link" @click="schoolCode='';notice='';serviceTicket=0">清除</button>
          </div>
          <small v-if="selectedCode">当前仅显示所选学校的记录</small>
        </div>
        <div v-if="error" class="notice red" role="alert"><CircleAlert/>{{error}}<button aria-label="关闭" @click="error=''"><X/></button></div>
        <div v-if="notice" class="notice" role="status"><CheckCircle2/>{{notice}}<button aria-label="关闭" @click="notice=''"><X/></button></div>
        <Overview v-if="tab==='home'" :v="scoped" @go="go" @edit="edit"/>
        <Business v-else-if="tab==='business'" :v="view" :school-code="schoolCode" @go="go" @expired="expire"/>
        <Service v-else-if="tab==='service'" :key="schoolCode+'-'+serviceTicket" :v="view" :school-code="schoolCode" :initial-id="serviceTicket"
          @go="go" @expired="expire" @refresh="update('view')"/>
        <Income v-else-if="tab==='income'" :v="scoped"/>
        <Gateway v-else-if="tab==='gateway'" :key="selectedCode" :school-code="selectedCode" :initial-month="gatewayMonth"
          :initial-failures="gatewayFailures" :v="view" @go="go" @edit="edit" @expired="expire"/>
        <Dispatch v-else-if="tab==='dispatch'" :key="schoolCode" :v="scoped" @go="go" @edit="edit"/>
        <Remote v-else-if="tab==='remote'" :key="schoolCode" :school-code="schoolCode" :v="view"
          @go="go" @edit="edit" @expired="expire" @refresh="update('view')"/>
        <Records v-else :key="tab+'-'+schoolCode" :tab="tab" :v="scoped" @go="go" @edit="edit"
          @account="!busy&&(account=$event)" @read="markRead"/>
        <Operation v-if="panel" :draft="panel" :v="view" @close="panel=undefined" @saved="saved" @expired="expire"/>
      </main>
    </div>
  </div>
  <AccountAction v-if="account&&view" :draft="account" :v="view" @close="account=undefined"
    @logout="update('logout')" @expired="expire" @saved="changed"/>
</template>
<style>
.top .person{max-width:min(25vw,200px);overflow-wrap:anywhere}
@media(max-width:480px){.top .person{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;max-width:20vw}.top{padding-inline:6px}.top .icon{padding:6px}.top .row{gap:2px}}
.filter .row>svg{color:var(--teal)}
.filter select{min-width:0;max-width:min(100% - 71px,380px);padding:4px 25px 4px 0;background:transparent;border:0;font-weight:600;min-height:26px}
.filter select option{background:white}
.shell>div:last-child{min-width:0}
@media(max-width:680px){.filter>small{display:none}.top .demo{order:3;width:100%;justify-content:center;margin-top:6px}}
</style>

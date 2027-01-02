<script setup lang="ts">
import {computed,nextTick,onUnmounted,ref,shallowRef,watch} from 'vue'
import {Bell,CalendarRange,CheckCircle2,ChevronLeft,ChevronRight,Headset,School,Wallet} from '@lucide/vue'
import {LoginRequired,money,nextMonth,reason,request,stamp,type Tab,type View} from './company'
import {points} from '../src/school-billing'
import {amount,duration,failureLabels} from './gateway'
import {siteStates,tone} from './remote'
import type {BusinessReport,BusinessRow} from './service'

const p=defineProps<{v:View;schoolCode:string}>()
const emit=defineEmits<{expired:[];go:[tab:Tab,schoolCode:string,month?:string,failures?:boolean]}>()
const month=ref(p.v.currentMonth),error=ref(''),data=shallowRef<BusinessReport>()
const periods=computed(()=>Array.from({length:12},(_,i)=>nextMonth(p.v.currentMonth,-i)))
const filter=ref(''),page=ref(1),size=10
const schools=computed(()=>data.value?.rows.filter(s=>!p.schoolCode||s.schoolCode===p.schoolCode)??[])
const totals=computed(()=>p.schoolCode?schools.value[0]:data.value)
const low=(s:BusinessRow)=>s.points?.low&&!s.points.stale
const unhealthy=(s:BusinessRow)=>s.site==='warning'||s.site==='offline'
type Check=(s:BusinessRow)=>unknown
const count=(f:Check)=>schools.value.filter(f).length
const filters=computed(()=>[
  {id:'',icon:School,label:'客户学校',test:()=>true,hint:count(s=>s.enabled)+' 所启用'},
  {id:'due',icon:CalendarRange,label:'续费提醒',test:(s:BusinessRow)=>s.renewal,hint:'30 天内到期或已过期'},
  {id:'low',icon:Wallet,label:'积分不足',test:low,hint:'可用额度 ≤ 10%'},
  {id:'connected',icon:Headset,label:'自助服务',test:(s:BusinessRow)=>s.connected,hint:'客服密钥有效'}
].map(c=>({...c,n:count(c.test)})))
const issues=computed<Array<{id:string;label:string;test:Check}>>(()=>[
  {id:'failed',label:'AI 失败',test:s=>s.failed},
  {id:'unpriced',label:'成本待核',test:s=>s.unpriced},
  {id:'pending',label:'充值待核收',test:s=>s.pendingCents},
  {id:'unissued',label:'已收待签发',test:s=>s.unissuedCents},
  ...(p.v.role==='ops'?[{id:'remote',label:'离线或异常',test:unhealthy}]:[]),
])
const reasons=computed(()=>Object.entries(totals.value?.failures??{}).sort((a,b)=>b[1]-a[1])
  .map(([code,n])=>({id:code,label:failureLabels[code]||'服务异常',test:(s:BusinessRow)=>s.failures[code],n})))
const active=computed(()=>[...filters.value,...issues.value,...reasons.value].find(c=>c.id===filter.value)??filters.value[0]!)
const rank=(s:BusinessRow)=>[s.renewal,low(s),s.failed,s.pendingCents,s.unissuedCents,unhealthy(s)].filter(Boolean).length
const rows=computed(()=>schools.value.filter(active.value.test)
  .sort((a,b)=>rank(b)-rank(a)||b.failed-a.failed||b.receivedCents-a.receivedCents))
const trend=computed(()=>{
  const populated=new Map(totals.value?.days.map(d=>[d.date,d]))
  if(!populated.size)return []
  const last=new Date(Date.parse(nextMonth(month.value)+'-01')-86400000).getUTCDate()
  return Array.from({length:last},(_,i)=>{
    const date=month.value+'-'+String(i+1).padStart(2,'0')
    const {success,failed,running}=populated.get(date)??{success:0,failed:0,running:0}
    return {date,success,failed,running,n:success+failed+running}
  })
})
const maximum=computed(()=>Math.max(1,...trend.value.map(d=>d.n)))
const date=ref('')
const day=computed(()=>trend.value.find(d=>d.date===date.value)??trend.value.filter(d=>d.n).at(-1))
const pick=(id:string)=>filter.value=filter.value===id?'':id
const list=ref<HTMLElement>()
async function showSchools(id:string){
  filter.value=id
  page.value=1
  await nextTick()
  list.value?.focus({preventScroll:true})
  list.value?.scrollIntoView({block:'start'})
}
const failedOnly=computed(()=>['failed','unpriced'].includes(filter.value)||reasons.value.some(r=>r.id===filter.value))
const pages=computed(()=>Math.ceil(rows.value.length/size))
const rating=(s:BusinessRow|BusinessReport)=>s.rated?s.score.toLocaleString('zh-CN',{minimumFractionDigits:1,maximumFractionDigits:2})+' 分':'暂无评分'
const titles=['学校 / 续费','可用积分','合同 / 充值实收','预估成本 / 毛利','工单 / 评价','跟进']
let seq=0
async function load(){
  const id=++seq
  data.value=undefined
  error.value=''
  try{
    const report=await request<BusinessReport>('business?month='+month.value)
    if(id!==seq)return
    if(report.month!==month.value)throw Error('统计月份已变化，请刷新核对。')
    data.value=report
  }catch(e){
    if(id!==seq)return
    if(e instanceof LoginRequired)emit('expired')
    else error.value=reason(e)
  }
}
watch([()=>p.v,month],load,{immediate:true})
watch([()=>p.schoolCode,month],()=>{filter.value='';date.value=''})
watch([filter,()=>p.schoolCode,month],()=>page.value=1)
watch(pages,()=>page.value=Math.max(1,Math.min(pages.value,page.value)))
onUnmounted(()=>seq++)
</script>
<template>
  <p v-if="error" class="notice red" role="alert">{{error}}<button class="link" @click="load">重试</button></p>
  <template v-else-if="data&&totals">
    <section class="panel padded" id="business-snapshot">
      <div class="head">
        <h2>当前客户状态</h2>
        <small>更新于 {{stamp(data.now)}} · 仅统计 24 小时内上报的低积分提醒</small>
      </div>
      <div class="cards">
        <button v-for="c in filters" :key="c.id" :aria-pressed="filter===c.id" :data-business="c.id" @click="showSchools(c.id)">
          <div class="row"><component :is="c.icon"/>{{c.label}}</div>
          <strong :class="{warn:c.n&&['low','due'].includes(c.id)}">{{c.n}}<span> 所</span></strong>
          <small>{{c.hint}}</small>
        </button>
      </div>
    </section>
    <section class="panel padded" id="business-stats">
      <div class="head">
        <h2>月度经营{{schoolCode?' · '+schools[0]?.name:''}}</h2>
        <label class="row"><CalendarRange/>统计月份
          <select id="business-month" v-model="month"><option v-for="m in periods" :key="m">{{m}}</option></select>
        </label>
      </div>
      <div class="cards">
        <div class="featured"><b>充值实收</b><strong>{{money(totals.receivedCents)}}</strong><small>登记合同额 {{money(totals.contractCents)}}</small></div>
        <div><b>到期合同续签</b><strong>{{totals.renewed}} / {{totals.due}} <span>份</span></strong><small>按下月连续签约统计</small></div>
        <div><b>预估 AI 毛利</b>
          <template v-if="totals.calls>totals.unpriced">
            <strong :class="{warn:totals.profit.startsWith('-')}">{{amount(totals.profit,true)}}</strong>
            <small>预估成本 {{amount(totals.cost,true)}} · 折算收入 {{amount(totals.revenue,true)}}</small>
          </template>
          <template v-else><strong>—</strong><small>{{totals.unpriced?'成本待核实':'暂无已计价调用'}}</small></template>
        </div>
        <div><b>校方满意度</b><strong>{{rating(totals)}} <span v-if="totals.rated"> · {{totals.rated}} 份评价</span></strong><small>新增 {{totals.opened}} 单 · 结单 {{totals.closed}} 单</small></div>
      </div>
      <div class="head explanation">
        <small>合同额、充值实收与 AI 折算收入独立统计。模型成本按调用时的采购价估算，实际扣款以供应商账单为准。<span class="warn" v-if="totals.unpriced">{{totals.unpriced}} 次未返回用量，实际成本可能更高。</span></small>
      </div>
      <div v-if="!schoolCode&&data.wecom" class="row wrap alert-line">
        <Bell/><b>企业微信告警</b>
        <span class="tag"><CheckCircle2/>已发 {{data.wecom.sent}}</span>
        <span class="tag" :class="data.wecom.pending?'amber':'slate'">待发 {{data.wecom.pending}}</span>
        <span class="tag" :class="data.wecom.failed?'red':'slate'">失败 {{data.wecom.failed}}</span>
        <small>最近发送 {{stamp(data.wecom.lastSentAt)}}</small>
      </div>
    </section>
    <section class="panel padded" id="business-monitor">
      <div class="head">
        <h2>AI 网关 · {{month}}</h2>
        <small>按受理日统计 · 北京时间</small>
      </div>
      <template v-if="day">
        <div class="summary">
          <div>受理 <b>{{totals.calls+totals.running}} 次</b><small>处理中 {{totals.running}} 次</small></div>
          <div>成功 <b>{{totals.success}} 次</b><small>成功率 {{totals.calls?(totals.success/totals.calls*100).toFixed(1)+'%':'—'}} · 不含在途</small></div>
          <div>失败 <b :class="{warn:totals.failed}">{{totals.failed}} 次</b><small>失败退还 {{amount(totals.refunded)}} 积分</small></div>
          <div>平均处理 <b>{{duration(totals.averageMs)}}</b><small>{{totals.samples}} 笔 · 不含中断</small></div>
        </div>
        <div class="trend" role="group" aria-label="每日受理量，选择日期查看明细">
          <button v-for="(d,i) in trend" :key="d.date" :data-day="d.date" :aria-pressed="d.date===day.date"
            :disabled="d.date>v.today" :aria-label="d.date>v.today?d.date+' 未到':d.date+' 成功 '+d.success+' 失败 '+d.failed+' 处理中 '+d.running"
            @click="date=d.date">
            <svg viewBox="0 0 10 72" preserveAspectRatio="none" aria-hidden="true">
              <rect width="10" :y="72-d.n*72/maximum" :height="d.n*72/maximum" fill="#597ca1"/>
              <rect width="10" :y="72-(d.success+d.failed)*72/maximum" :height="(d.success+d.failed)*72/maximum" fill="#b35728"/>
              <rect width="10" :y="72-d.success*72/maximum" :height="d.success*72/maximum" fill="var(--teal)"/>
            </svg>
            <small>{{!i||(i+1)%5===0?i+1:''}}</small>
          </button>
        </div>
        <div class="row wrap day" aria-live="polite">
          <b>{{day.date}}</b><span>成功 {{day.success}}</span><span>失败 {{day.failed}}</span><span>处理中 {{day.running}}</span>
        </div>
        <div v-if="reasons.length" class="row wrap reasons">
          <small>当月失败原因</small>
          <button v-for="r in reasons" :key="r.id" :data-business="r.id" :aria-pressed="filter===r.id"
            class="tag amber" @click="showSchools(r.id)">{{r.label}} {{r.n}} 次</button>
        </div>
      </template>
      <p v-else class="hint explanation">该月暂无网关调用记录</p>
    </section>
    <section class="panel padded" id="business-schools">
      <div class="head"><h2 ref="list" tabindex="-1">{{active.label}} · {{rows.length}} 所</h2>
        <button class="link" v-if="filter" @click="filter=''">清除筛选</button>
        <small v-else>积分取最新上报值，经营与工单统计取 {{month}}</small>
      </div>
      <div class="row wrap issues">
        <button v-for="c in issues" :key="c.id" :data-business="c.id" class="btn" :aria-pressed="filter===c.id"
          @click="pick(c.id)">{{c.label}} {{count(c.test)}}</button>
      </div>
      <small v-if="v.role==='ops'" id="business-sites">当前运维状态 · 在线 {{count(s=>s.site==='online')}} 所 · 运行异常 {{count(s=>s.site==='warning')}} 所 · 离线 {{count(s=>s.site==='offline')}} 所 · 待上报或未接入 {{count(s=>s.site==='waiting'||s.site==='unbound')}} 所</small>
      <table v-if="rows.length">
        <thead><tr><th v-for="name in titles" :key="name">{{name}}</th></tr></thead>
        <tbody>
          <tr v-for="s in rows.slice((page-1)*size,page*size)" :key="s.schoolCode" :data-school="s.schoolCode">
            <td :data-label="titles[0]"><b>{{s.name}}</b><small>{{s.schoolCode}}{{s.enabled?'':' · 停用'}}</small>
              <span v-if="s.renewal" class="tag amber">{{s.renewal}}</span>
              <button v-if="v.role==='ops'&&s.site" :class="['tag',tone(s.site)]" @click="emit('go','remote',s.schoolCode)">{{siteStates[s.site]}} ›</button>
              <small v-if="s.due">到期 {{s.due}} · 续签 {{s.renewed}}</small>
            </td>
            <td :data-label="titles[1]">
              <template v-if="s.points">
                <b :class="{warn:low(s)}">{{points(s.points.available)}} / {{points(s.points.quota)}}</b>
                <small>{{s.points.month}}{{s.points.stale?' · 数据过期':low(s)?' · 余额不足':''}}</small>
                <small>{{stamp(s.points.observedAt)}} 上报</small>
              </template>
              <small v-else>尚未上报</small>
            </td>
            <td :data-label="titles[2]">{{money(s.contractCents)}}<small>{{money(s.receivedCents)}}</small>
              <small class="warn" v-if="s.pendingCents">待核收 {{money(s.pendingCents)}}</small>
              <small class="warn" v-if="s.unissuedCents">已收待签发 {{money(s.unissuedCents)}}</small>
            </td>
            <td :data-label="titles[3]">
              <template v-if="s.calls>s.unpriced">{{amount(s.cost,true)}}<small>{{amount(s.profit,true)}}</small></template>
              <small v-else>—</small>
              <small v-if="s.calls+s.running">成功 {{s.success}} · 失败 {{s.failed}} · 处理中 {{s.running}}</small>
              <small v-if="s.unpriced" class="warn">{{s.unpriced}} 次未计价</small>
            </td>
            <td :data-label="titles[4]">新增 {{s.opened}} · 结单 {{s.closed}}<small>{{rating(s)}}{{s.rated?' · '+s.rated+' 份评价':''}}</small></td>
            <td :data-label="titles[5]"><div class="row wrap">
              <button class="link" @click="emit('go','contracts',s.schoolCode)">合同</button>
              <button class="link" data-action="gateway" @click="emit('go','gateway',s.schoolCode,month,failedOnly)">{{failedOnly?'失败流水':'网关'}}</button>
              <button v-if="s.pendingCents||s.unissuedCents||low(s)" class="link" @click="emit('go','orders',s.schoolCode)">充值收款</button>
              <button v-if="v.role==='ops'" class="link" @click="emit('go','service',s.schoolCode)">客服</button>
            </div></td>
          </tr>
        </tbody>
      </table>
      <p class="empty" v-else>暂无匹配学校</p>
      <div v-if="pages>1" class="row pager">
        <button class="btn" :disabled="page<=1" @click="page--"><ChevronLeft/>上一页</button>
        <small>{{page}} / {{pages}}</small>
        <button class="btn" :disabled="page>=pages" @click="page++">下一页<ChevronRight/></button>
      </div>
    </section>
  </template>
  <p v-else-if="data" class="notice amber">未找到所选学校，请刷新核对。</p>
  <p v-else role="status">正在核对经营数据…</p>
</template>
<style scoped>
.head label{white-space:nowrap}
.head h2{scroll-margin-top:22px}
.head select{width:auto}
.cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:15px}
.cards>div,.cards>button{background:#f5f8f7;border:1px solid transparent;border-radius:10px;padding:13px 16px}
.cards>button:hover,.cards>button[aria-pressed=true]{background:#eff8f5;border-color:#8fc8bb}
.cards>button .row{color:var(--teal);font-weight:600}
.cards strong{display:block;font-size:clamp(18px,1.65vw,25px);margin-block:5px}
.cards strong span{font-weight:400;font-size:13px}
.cards .featured{background:var(--teal);color:white}
.featured small{color:#daf5eb}
.warn{color:var(--amber)}
.explanation{margin-top:10px}
.summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:14px}
.summary b{font-size:16px}
.trend{display:flex;overflow-x:auto;gap:1px;margin:15px 0 6px;padding:4px;scrollbar-width:thin}
.trend button{flex:1;min-width:24px;text-align:center;padding:5px 3px;border-radius:5px}
.trend button:is(:hover,[aria-pressed=true]){background:var(--tint)}
.trend svg{width:100%;display:block;height:72px;border-bottom:1px solid #bbd7ce}
.trend small{height:20px}
.day{font-size:13px;gap:4px 14px}
.day span:before{display:inline-block;content:'';width:8px;height:8px;background:var(--teal);border-radius:50%;margin-right:5px}
.day span:nth-of-type(2):before{background:#b35728}
.day span:nth-of-type(3):before{background:#597ca1}
.reasons{margin-top:13px;border-top:1px solid var(--line);padding-top:12px}
.reasons button,.issues button{min-height:32px;font-size:13px}
.issues{margin-block:12px}
.issues [aria-pressed=true],.reasons [aria-pressed=true]{color:white;background:var(--teal)}
button.tag:hover{text-decoration:underline}
.alert-line{border-top:1px solid var(--line);padding-top:14px;margin-top:14px}
.alert-line svg{width:15px}
.alert-line small{margin-left:auto}
table{width:100%;border-collapse:collapse;text-align:left;font-size:13px;margin-top:14px;table-layout:fixed}
th,td{padding:12px 8px}
td{border-bottom:1px solid var(--line)}
th{background:#f5f8f7;color:var(--muted)}
td .tag{margin:5px 4px 0 0}
td .row{gap:1px 10px}
.pager{justify-content:center;margin-top:15px}
.empty{text-align:center;padding-block:24px}
@media(max-width:900px){
  .summary{grid-template-columns:repeat(2,minmax(0,1fr))}
  .cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.cards>div,.cards>button{padding:11px}
  table,tbody,tr,td{display:block}thead{display:none}tr{padding-block:10px;border-top:1px solid var(--line)}
  td{padding:4px 0 4px 108px;border:0;position:relative}
  td:before{position:absolute;content:attr(data-label);left:0;color:var(--muted)}
  .alert-line small{margin-left:0}
}
</style>

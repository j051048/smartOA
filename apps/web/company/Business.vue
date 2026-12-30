<script setup lang="ts">
import {computed,onUnmounted,ref,shallowRef,watch} from 'vue'
import {Bell,CalendarRange,CheckCircle2,ChevronLeft,ChevronRight,Headset,School,Wallet} from '@lucide/vue'
import {LoginRequired,money,nextMonth,reason,request,stamp,type Tab,type View} from './company'
import {points} from '../src/school-billing'
import {amount} from './gateway'
import type {BusinessReport,BusinessRow} from './service'

const p=defineProps<{v:View;schoolCode:string}>()
const emit=defineEmits<{expired:[];go:[tab:Tab,schoolCode:string,month?:string]}>()
const month=ref(p.v.currentMonth),error=ref(''),data=shallowRef<BusinessReport>()
const periods=computed(()=>Array.from({length:12},(_,i)=>nextMonth(p.v.currentMonth,-i)))
const filter=ref(''),page=ref(1),size=10
const schools=computed(()=>data.value?.rows.filter(s=>!p.schoolCode||s.schoolCode===p.schoolCode)??[])
const totals=computed(()=>p.schoolCode?schools.value[0]:data.value)
const low=(s:BusinessRow)=>s.points?.low&&!s.points.stale
const count=(f:(s:BusinessRow)=>unknown)=>schools.value.filter(f).length
const filters=computed(()=>[
  {id:'',icon:School,label:'客户学校',n:schools.value.length,hint:count(s=>s.enabled)+' 所启用'},
  {id:'due',icon:CalendarRange,label:'续费提醒',n:count(s=>s.renewal),hint:'30 天内到期或已过期'},
  {id:'low',icon:Wallet,label:'积分不足',n:count(low),hint:'可用额度 ≤ 10%'},
  {id:'connected',icon:Headset,label:'自助服务',n:count(s=>s.connected),hint:'客服密钥有效'}
])
const rank=(s:BusinessRow)=>Number(!!s.renewal)+Number(!!low(s))
const rows=computed(()=>schools.value.filter(s=>filter.value==='low'?low(s):filter.value==='due'?s.renewal:filter.value==='connected'?s.connected:true)
  .sort((a,b)=>rank(b)-rank(a)||b.receivedCents-a.receivedCents))
const pages=computed(()=>Math.ceil(rows.value.length/size))
const rating=(s:BusinessRow|BusinessReport)=>s.rated?s.score.toLocaleString('zh-CN',{minimumFractionDigits:1,maximumFractionDigits:2})+' 分':'暂无评分'
const titles=['学校 / 续费','可用积分','合同 / 充值实收','AI 成本 / 毛利','工单 / 评价','跟进']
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
watch(()=>p.schoolCode,()=>{filter.value=''})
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
        <button v-for="c in filters" :key="c.id" :aria-pressed="filter===c.id" :data-business="c.id" @click="filter=c.id">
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
        <div><b>AI 毛利</b><strong>{{amount(totals.profit,true)}}</strong><small>成本 {{amount(totals.cost,true)}} · 折算收入 {{amount(totals.revenue,true)}}</small></div>
        <div><b>校方满意度</b><strong>{{rating(totals)}} <span v-if="totals.rated"> · {{totals.rated}} 份评价</span></strong><small>新增 {{totals.opened}} 单 · 结单 {{totals.closed}} 单</small></div>
      </div>
      <div class="head explanation">
        <small>合同额、充值实收与 AI 折算收入独立统计。AI 调用 {{totals.calls}} 次<span class="warn" v-if="totals.unpriced">，其中 {{totals.unpriced}} 次未返回用量，实际成本可能更高</span>。</small>
      </div>
      <div v-if="!schoolCode&&data.wecom" class="row wrap alert-line">
        <Bell/><b>企业微信告警</b>
        <span class="tag"><CheckCircle2/>已发 {{data.wecom.sent}}</span>
        <span class="tag" :class="data.wecom.pending?'amber':'slate'">待发 {{data.wecom.pending}}</span>
        <span class="tag" :class="data.wecom.failed?'red':'slate'">失败 {{data.wecom.failed}}</span>
        <small>最近发送 {{stamp(data.wecom.lastSentAt)}}</small>
      </div>
    </section>
    <section class="panel padded">
      <div class="head"><h2>{{filters.find(c=>c.id===filter)?.label}} · {{rows.length}} 所</h2>
        <button class="link" v-if="filter" @click="filter=''">清除筛选</button>
        <small v-else>积分取最新上报值，经营与工单统计取 {{month}}</small>
      </div>
      <table v-if="rows.length">
        <thead><tr><th v-for="name in titles" :key="name">{{name}}</th></tr></thead>
        <tbody>
          <tr v-for="s in rows.slice((page-1)*size,page*size)" :key="s.schoolCode" :data-school="s.schoolCode">
            <td :data-label="titles[0]"><b>{{s.name}}</b><small>{{s.schoolCode}}{{s.enabled?'':' · 停用'}}</small>
              <span v-if="s.renewal" class="tag amber">{{s.renewal}}</span>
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
            <td :data-label="titles[2]">{{money(s.contractCents)}}<small>{{money(s.receivedCents)}}</small></td>
            <td :data-label="titles[3]">{{amount(s.cost,true)}}<small>{{amount(s.profit,true)}}</small>
              <small v-if="s.unpriced" class="warn">{{s.unpriced}} 次未计价</small>
            </td>
            <td :data-label="titles[4]">新增 {{s.opened}} · 结单 {{s.closed}}<small>{{rating(s)}}{{s.rated?' · '+s.rated+' 份评价':''}}</small></td>
            <td :data-label="titles[5]"><div class="row wrap">
              <button class="link" @click="emit('go','contracts',s.schoolCode)">合同</button>
              <button class="link" @click="emit('go','gateway',s.schoolCode,month)">网关</button>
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
.alert-line{border-top:1px solid var(--line);padding-top:14px;margin-top:14px}
.alert-line svg{width:15px}
.alert-line small{margin-left:auto}
table{width:100%;border-collapse:collapse;text-align:left;font-size:13px;margin-top:14px;table-layout:fixed}
th,td{padding:12px 8px}
td{border-bottom:1px solid var(--line)}
th{background:#f5f8f7;color:var(--muted)}
td .tag{margin-top:5px}
td .row{gap:1px 10px}
.pager{justify-content:center;margin-top:15px}
.empty{text-align:center;padding-block:24px}
@media(max-width:900px){
  .cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.cards>div,.cards>button{padding:11px}
  table,tbody,tr,td{display:block}thead{display:none}tr{padding-block:10px;border-top:1px solid var(--line)}
  td{padding:4px 0 4px 108px;border:0;position:relative}
  td:before{position:absolute;content:attr(data-label);left:0;color:var(--muted)}
  .alert-line small{margin-left:0}
}
</style>

<script setup lang="ts">
import {computed,onUnmounted,ref,shallowRef,watch} from 'vue'
import {CalendarDays,CheckCircle2,ChevronLeft,ChevronRight,CircleAlert,KeyRound,RotateCw,Settings2,ShieldCheck} from '@lucide/vue'
import {LoginRequired,money,nextMonth,reason,request,stamp,type Draft,type Tab,type View} from './company'
import {amount,checks,duration,failureLabels,sceneLabels,states,type GatewayAction,type GatewayBoard} from './gateway'
import GatewayActionDialog from './GatewayAction.vue'

const p=defineProps<{v:View;schoolCode:string;initialMonth:string;initialFailures:boolean}>()
const emit=defineEmits<{expired:[];go:[tab:Tab,code?:string];edit:[draft:Draft]}>()
const school=computed(()=>p.v.schools.find(s=>s.schoolCode===p.schoolCode))
const ops=computed(()=>p.v.role==='ops')
const month=ref(p.initialMonth||p.v.currentMonth)
const state=ref<GatewayBoard['state']>(p.initialFailures?'released':'')
const periods=computed(()=>[...new Set([
  ...Array.from({length:12},(_,i)=>nextMonth(p.v.currentMonth,-i)),
  ...p.v.licenses.filter(l=>l.kind==='plan'&&l.schoolCode===p.schoolCode&&l.month<=p.v.currentMonth).map(l=>l.month),
  month.value
])].sort().reverse())
const action=ref<GatewayAction>(),board=shallowRef<GatewayBoard>()
const loading=ref(false),error=ref(''),notice=ref('')
const ledger=ref<HTMLElement>()
const linkState=computed(()=>{
  const b=board.value
  if(!school.value?.enabled)return '学校已停用'
  if(!b?.route)return '待配置'
  if(!b.enabled)return '已暂停'
  if(!b.configured)return '路由待核实'
  return b.keyActive?'已启用':'待签发密钥'
})
const pages=computed(()=>board.value?Math.ceil(board.value.total/board.value.size):0)
let latest=0
async function load(page=1){
  const {schoolCode}=p
  if(!schoolCode)return
  const id=++latest
  loading.value=true
  error.value=''
  board.value=undefined
  try{
    const params=new URLSearchParams({schoolCode,month:month.value,page:String(page)})
    if(state.value)params.set('state',state.value)
    const data=await request<GatewayBoard>('gateway?'+params)
    if(id!==latest)return
    if(data.schoolCode!==schoolCode||data.month!==month.value||data.page!==page||(data.state||'')!==state.value)throw Error('学校、账期或筛选条件有变化，请重新查询。')
    if(page>1&&data.total<=(page-1)*data.size){await load(1);return}
    board.value=data
  }catch(e){
    if(id!==latest)return
    if(e instanceof LoginRequired)emit('expired')
    else error.value=reason(e)
  }finally{if(id===latest)loading.value=false}
}
async function paginate(page:number){
  await load(page)
  ledger.value?.scrollIntoView({block:'start'})
}
function close(message?:string){
  action.value=undefined
  if(message==='cancel')return
  notice.value=message||''
  void load()
}
watch([()=>p.v,month],()=>{
  notice.value=''
  void load()
},{immediate:true})
onUnmounted(()=>{latest++})
const count=(n:number)=>n.toLocaleString('zh-CN')
</script>

<template>
  <p v-if="!school" class="notice">当前没有可管理的学校，请先核对学校档案及员工权限范围。</p>
  <template v-else>
    <section class="panel padded account">
      <div class="head">
        <div class="row wrap">
          <h2>学校接入</h2>
          <span v-if="board" :class="['tag',linkState==='已启用'?'':'amber']">{{linkState}}</span>
          <small>当前配置 · {{school.name}}</small>
        </div>
        <div v-if="board&&ops" class="row wrap">
          <button id="gateway-configure" class="btn" :disabled="!school.enabled||!(board.route||board.routes.length)" @click="action='configure'">
            <Settings2/>路由与计价
          </button>
          <template v-if="board.keyActive">
            <button id="gateway-rotate" class="btn" :disabled="!school.enabled" @click="action='rotate'"><RotateCw/>轮换密钥</button>
            <button id="gateway-disable" class="link danger" @click="action='disable'">停用密钥</button>
          </template>
          <button v-else id="gateway-issue" class="btn primary" :disabled="!school.enabled" @click="action='issue'"><KeyRound/>签发学校密钥</button>
        </div>
      </div>
      <dl v-if="board" class="columns">
        <div>
          <dt>学校 API Key</dt>
          <dd id="gateway-key">{{board.keyHint||'未签发'}}{{board.keyHint&&!board.keyActive?' · 已停用':''}}</dd>
          <small>{{board.keyAt?'更新于 '+stamp(board.keyAt):'每校独立，原件仅显示一次'}}</small>
        </div>
        <div>
          <dt>公司模型路由</dt>
          <dd>{{board.route||'未配置'}}</dd>
          <small>{{board.configured?'在线配置已匹配':'请核对公司网关配置'}}</small>
        </div>
        <div><dt>积分折算单价</dt>
          <dd>{{board.unitPriceCents?money(board.unitPriceCents)+' / 积分':'未设置'}}</dd>
          <small>扣费按授权套餐约定的积分价</small>
        </div>
        <div>
          <dt>每百万 Token 采购成本</dt>
          <dd>{{board.route?'输入 '+money(board.inputCostCents):'未设置'}}</dd>
          <small>{{board.route?'输出 '+money(board.outputCostCents):'按路由填写采购价'}}</small>
        </div>
      </dl>
      <p class="notice amber" v-if="board&&!board.routes.length"><CircleAlert/>未检测到在线模型路由，请联系公司运维核对网关服务和配置。</p>
      <p class="notice amber" v-else-if="board?.route&&!board.configured"><CircleAlert/>模型路由已变更或离线，请核实后重新配置路由与采购价。</p>
    </section>
    <p v-if="error" class="notice red" role="alert"><CircleAlert/>{{error}}<button class="link" @click="load()">重新加载</button></p>
    <p v-if="notice" class="notice" role="status"><CheckCircle2/>{{notice}}</p>
    <section class="panel padded statement">
      <div class="head">
        <div class="row wrap">
          <h2>模型用量与毛利</h2>
          <span v-if="board" id="gateway-check" :class="['tag',board.reconciliation==='mismatch'?'red':board.reconciliation==='matched'?'':'blue']">
            {{checks[board.reconciliation]}}
          </span>
        </div>
        <label class="row"><CalendarDays/>账期
          <select id="gateway-month" v-model="month" :disabled="loading">
            <option v-for="m in periods" :key="m" :value="m">{{m}}{{m===v.currentMonth?'（本月）':''}}</option>
          </select>
        </label>
      </div>
      <p v-if="loading" role="status" class="empty">正在读取网关账单…</p>
      <template v-if="board">
        <div v-if="!board.serial" class="head notice amber">
          <span>此账期尚未签发基础套餐，无法发起新的模型调用。</span>
          <button class="link" @click="emit('go','licenses',schoolCode)">核对授权<ChevronRight/></button>
        </div>
        <dl class="totals">
          <div class="consumed">
            <dt>实际扣费（积分）</dt>
            <dd id="gateway-settled">{{amount(board.settled)}}</dd>
            <small>预扣中 {{amount(board.reserved)}} · 已退还 {{amount(board.released)}}</small>
          </div>
          <div><dt>消耗折算额</dt><dd>{{amount(board.revenue,true)}}</dd><small>按调用时的预设单价折算</small></div>
          <div><dt>预估模型成本</dt><dd>{{board.calls>board.running+board.unpriced?amount(board.cost,true):'—'}}</dd><small>{{board.unpriced?board.unpriced+' 笔无用量，未计入':'按调用时的采购价估算'}}</small></div>
          <div>
            <dt>预估毛利</dt>
            <dd id="gateway-profit" :class="board.profit.startsWith('-')?'danger':'profit'">{{board.calls>board.running+board.unpriced?amount(board.profit,true):'—'}}</dd>
            <small>消耗折算额减预估模型成本</small>
          </div>
        </dl>
        <div class="head wrap">
          <p class="hint">已签发 {{amount(board.quota)}} 积分 · 网关可用 {{amount(board.available)}} 积分。仅统计网关模型调用，不含校内智能体扣费。折算额与实际收款分开列示。</p>
          <button v-if="v.role==='finance'&&board.reconciliation==='pending'&&!v.statements.some(s=>s.schoolCode===schoolCode&&s.month===month)"
            class="link" @click="emit('edit',{schoolCode,action:'statement',month})">核对学校月结<ChevronRight/></button>
          <button v-else-if="month!==v.currentMonth" class="link" @click="emit('go','statements',schoolCode)">查看月结<ChevronRight/></button>
        </div>
        <div v-if="board.differences.length" class="mismatch" role="alert">
          <b class="row"><CircleAlert/>请按请求编号核实以下差异</b>
          <p v-for="(reason,i) in board.differences" :key="i">{{reason}}</p>
        </div>
      </template>
    </section>
    <section v-if="board" class="panel ledger" ref="ledger">
      <div class="head padded">
        <div>
          <h2>模型调用流水</h2>
          <p class="hint">{{count(board.calls)}} 次调用 · 成功 {{count(board.success)}} · 失败 {{count(board.failed)}} · 处理中 {{count(board.running)}}</p>
        </div>
        <div class="row wrap">
          <small>输入 {{count(board.inputTokens)}} Token　输出 {{count(board.outputTokens)}} Token</small>
          <label class="row">流水状态
            <select id="gateway-state" v-model="state" @change="paginate(1)">
              <option value="">全部</option><option value="released">失败退还</option>
              <option value="success">成功结算</option><option value="running">处理中</option>
            </select>
          </label>
        </div>
      </div>
      <table v-if="board.events.length" id="gateway-events">
        <thead><tr><th>请求编号 / 时间</th><th>业务场景</th><th>输入 / 输出 Token</th><th>预扣 / 退还（积分）</th><th>实扣（积分）</th><th>预估成本 / 毛利</th><th>结算结果</th></tr></thead>
        <tbody>
          <tr v-for="e in board.events" :key="e.requestId">
            <td data-label="请求编号"><b>{{e.requestId}}</b><small>{{stamp(e.createdAt)}}</small>
              <small v-if="e.elapsedMs!=null">处理 {{duration(e.elapsedMs)}}</small>
            </td>
            <td data-label="场景">{{sceneLabels[e.scene]||e.scene}}<small>{{e.route}}</small>
              <details v-if="e.version">
                <summary>计价详情</summary>
                <small>模型 {{e.model}} · 配置 V{{e.version}}</small>
                <small>每积分 {{money(e.unitPriceCents)}}</small>
                <small>每百万 Token（输入 / 输出）</small>
                <small>扣分 {{count(e.inputPrice)}} / {{count(e.outputPrice)}}</small>
                <small>采购 {{money(e.inputCostCents)}} / {{money(e.outputCostCents)}}</small>
              </details>
            </td>
            <td data-label="输入 / 输出">{{count(e.inputTokens)}} / {{count(e.outputTokens)}}
              <small v-if="e.cacheHitTokens!=null&&e.cacheMissTokens!=null">缓存命中 {{count(e.cacheHitTokens)}} · 未命中 {{count(e.cacheMissTokens)}}</small>
              <small v-else-if="e.inputTokens">无缓存明细</small>
            </td>
            <td data-label="预扣 / 退还">{{amount(e.hold)}} / {{amount(e.released)}}</td>
            <td data-label="实扣（积分）"><b>{{amount(e.settled)}}</b><small>折算 {{amount(e.revenue,true)}}</small></td>
            <td data-label="预估成本 / 毛利">
              <span v-if="e.state==='running'">待结算</span>
              <span v-else-if="e.state==='released'&&!e.inputTokens">成本待核</span>
              <template v-else>{{amount(e.cost,true)}}<small :class="{danger:e.profit.startsWith('-')}">{{amount(e.profit,true)}}</small></template>
            </td>
            <td data-label="结果"><span :class="['tag',e.state==='running'?'blue':e.state==='released'?'amber':'']">{{states[e.state]}}</span>
              <small v-if="e.reason">{{failureLabels[e.reason]||e.reason}}</small>
            </td>
          </tr>
        </tbody>
      </table>
      <p class="empty" v-else><ShieldCheck/>{{state?'此账期暂无符合条件的调用':'此账期暂无网关模型调用'}}</p>
      <div class="head footer">
        <small>成功按用量结算，释放预扣差额。失败退还全部积分。缓存明细仅供核账，输入按统一费率估算。实际扣款以供应商账单为准。</small>
        <div v-if="pages>1" class="row">
          <button class="btn" :disabled="board.page<=1" @click="paginate(board.page-1)"><ChevronLeft/>上一页</button>
          <small>{{board.page}} / {{pages}}</small>
          <button class="btn" :disabled="board.page>=pages" @click="paginate(board.page+1)">下一页<ChevronRight/></button>
        </div>
      </div>
    </section>
    <GatewayActionDialog v-if="action&&board&&ops" :action="action" :school="school" :board="board"
      :csrf="v.csrf" @expired="emit('expired')" @close="close"/>
  </template>
</template>
<style scoped>
.columns,.totals{display:grid;gap:12px;grid-template-columns:repeat(4,minmax(0,1fr))}
.columns{border-top:1px solid var(--line);padding-top:16px;margin-top:16px}
.columns>div:not(:first-child){border-left:1px solid var(--line);padding-left:18px}
.columns dd{font-size:15px;font-weight:650;padding:4px 0}
dt{font-size:13px;color:var(--muted)}
.notice{margin-top:14px}
.totals{margin:18px 0}
.totals>div{background:#f4f8f7;border-radius:10px;padding:14px}
.totals dd{font-size:clamp(16px,1.6vw,23px);line-height:1.4;font-weight:650;padding:6px 0}
.profit{color:var(--teal)}
.totals .consumed{background:var(--teal);color:#fff}
.consumed small,.consumed dt{color:#e2f8eb}
.danger{color:#a33832}
.statement label,.ledger label{white-space:nowrap}.statement select,.ledger select{width:auto}
.mismatch{background:#fff4ec;border-radius:10px;margin-top:12px;padding:12px 16px;color:var(--amber)}
.mismatch p{font-size:13px;line-height:1.7;color:inherit}
table{width:100%;text-align:left;font-size:13px;border-collapse:collapse;table-layout:fixed}
th{background:#f4f8f7;color:#48615c}
th,td{padding:12px 10px;border-block:1px solid var(--line);vertical-align:top}
th:first-child,td:first-child{padding-left:24px;width:18%}
th:last-child,td:last-child{padding-right:24px}
tbody tr:hover{background:#fafcfb}
summary{cursor:pointer;color:var(--teal);font-size:12px;line-height:1.8}
details small{display:block;margin-left:0}
.footer{padding:14px 24px}
.empty{padding:36px 16px;display:flex;justify-content:center;gap:8px;align-items:center}
@media(max-width:940px){
  .columns,.totals{grid-template-columns:repeat(2,minmax(0,1fr))}
  .columns>div:not(:first-child){border:0;padding-left:0}
  table,tbody,tr,td{display:block}thead{display:none}tr{padding:12px 0;border-top:1px solid var(--line)}
  td,td:first-child,td:last-child{width:auto;border:0;padding:4px 0 4px 98px;position:relative}
  td:before{position:absolute;content:attr(data-label);color:var(--muted);left:0}
  tbody{padding:0 16px}
  td small{display:inline;margin-left:8px}
}
@media(max-width:560px){
  .columns,.totals{gap:8px}
  .totals>div{padding:11px}
  .columns dd{font-size:13px}
  .footer{padding:12px 16px}
}
</style>

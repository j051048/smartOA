<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {ChevronLeft, ChevronRight, Download, Files, Plus, Search} from '@lucide/vue'
import { points } from '../src/school-billing'
import { actions, contractLabels, deliveryLabels, money, pendingReview, reviewLabels, progressLabels, rates, roles, stamp, stateLabels, type Action, type Draft, type Tab, type RecordTab, type PersonalAction, type RenewalAlert, type View } from './company'

const p=defineProps<{tab:RecordTab;v:View}>()
defineEmits<{edit:[draft:Draft],go:[tab:Tab,code?:string,month?:string],account:[draft:PersonalAction],read:[alert:RenewalAlert]}>()
const names={
  staff:['公司员工','每人使用独立账号和一个岗位。正式账号由运维单独签发激活码。调整岗位、客户范围或密码后，原有会话失效。'],
  reviews:['签发申请','商务运营提交，签发复核岗核实合同和充值到账情况。通过后立即签发，原件由运营下载。'],
  reminders:['续费提醒','按合同到期日自动提醒。已读状态仅对自己生效，续签请前往合同与续费。'],
  schools:['学校档案','校码是授权和账单的唯一学校标识。点击校名查看该校运营概览。'],
  contracts:['合同与套餐','每校同一个月只采用一份合同。续签时新增下一期合同，保留原有价格。'],
  licenses:['已签授权','下载签名原件交给学校管理员，在「AI 用量与账单」中导入。签发记录不代表学校已导入。'],
  orders:['充值订单','由运营导入校方审批通过的订单，公司财务核实收款后，由运营申请签发并交复核岗办理。'],
  statements:['月结核对','使用学校导出的冻结账单原件与独立渠道留存的 SHA-256 摘要核对。'],
  deliveries:['交付履历','查看历次版本变更。新交付请在交付中心办理，手工登记仅用于补录已完成的操作。'],
  tickets:['工单跟踪','内部工单可重新打开。校方工单通过公开对话办理，由校方评价结单。'],
  audit:['操作记录','展示最近 500 条操作。可按岗位、学校、单号或操作类型检索。']
}
const ops=computed(()=>p.v.role==='ops'),finance=computed(()=>p.v.role==='finance')
const create=computed<Action|undefined>(()=>{
  if(ops.value){
    const byTab:Partial<Record<Tab,Action>>={schools:'school',contracts:'contract',licenses:'plan',orders:'order'}
    if(byTab[p.tab])return byTab[p.tab]
  }
  if(p.v.role==='reviewer'||p.v.role==='admin')return
  if(finance.value)return p.tab==='statements'?'statement':undefined
  if(p.tab==='tickets')return 'ticket'
  if(p.tab==='deliveries')return 'delivery'
})
const headers={
  staff:['岗位','客户范围','登录保护','状态'],
  reminders:['合同编号','到期月份','提醒阶段','提醒时间'],
  reviews:['类型与账期','申请人与时间','申请内容','进度'],
  schools:['联系人','负责人','最近登记版本','状态'],
  contracts:['合同与期限','套餐与额度','签约金额','续费状态'],
  licenses:['账期与类型','套餐与合同','签发积分','授权码'],
  orders:['校方订单','积分与应收','收款流水','进度'],
  statements:['账期','调用与积分','可用积分','SHA-256'],
  deliveries:['交付类型','版本','提交标识','备份编号'],
  tickets:['工单与问题','负责人','最近更新','状态'],
  audit:['时间','岗位','操作','记录']
}
const statementStates={mismatch:'校方与网关有差异',matched:'校方与网关已对平',legacy:'历史账单未核对模型'}
const mismatchCount=computed(()=>p.v.statements.filter(s=>s.gatewayStatus==='mismatch').length)
const options=computed(()=>{
  switch(p.tab){
    case 'staff':return ['启用','停用',...Object.values(roles)]
    case 'reviews':return Object.values(reviewLabels)
    case 'reminders':return ['未读','已读']
    case 'schools':return ['启用','停用']
    case 'contracts':return ['待续费',...Object.values(contractLabels)]
    case 'orders':return ['待复核','待实名核对',...Object.values(stateLabels)]
    case 'licenses':return ['套餐','充值']
    case 'statements':return Object.values(statementStates)
    case 'tickets':return ['紧急','校方提交','待校方确认',...Object.values(progressLabels)]
    case 'deliveries':return Object.values(deliveryLabels)
    case 'audit':return Object.values(roles)
    default:return []
  }
})
const schools=computed(()=>new Map(p.v.schools.map(s=>[s.schoolCode,s])))
const eventLabels:Record<string,string>={...actions,staff:'调整员工权限',review:'复核签发',readAlert:'已读提醒',password:'更改密码',passwordVerified:'密码已核验',factorIssue:'签发个人激活码',factorReset:'重置验证器',factorBound:'绑定验证器',factorFailed:'动态验证失败',factorPair:'激活码已核验',login:'登录',logout:'退出登录',loginFailed:'登录失败',downloadStatement:'下载账单',downloadLicense:'下载授权',downloadDispatch:'下载交付文件',
  requestPackage:'申请生成交付包',readyPackage:'交付包验签通过',startPackage:'发送学校交付包',sentPackage:'交付包已发出',failedPackage:'交付包生成或发送中断',
  remote:'远程运维',service:'校方服务',gatewayConfigure:'配置 AI 网关',gatewayIssue:'签发学校密钥',gatewayRotate:'轮换学校密钥',gatewayDisable:'停用学校密钥'}
type Cell=[string,string?,string?]
type Row={subject?:string;account?:PersonalAction;alert?:RenewalAlert;schoolCode:string;cells:Cell[];flags?:string[];buttons?:Draft[];download?:string;detail?:string;gatewayMonth?:string}
const rows=computed<Row[]>(()=>{
  const v=p.v
  const result:Row[]=[]
  const enabled=(c:string)=>schools.value.get(c)?.enabled
  const writable=ops.value||v.role==='support'
  switch(p.tab){
    case 'staff':{
      for(const s of v.staff){
        const label=s.enabled?'启用':'停用',scope=s.allSchools?'全部学校':s.schoolCodes.length+' 所学校'
        result.push({schoolCode:s.username,subject:s.name,flags:[label,roles[s.role]],
          account:s.username!==v.me.username?{action:'staff',staff:s}:undefined,
          cells:[[roles[s.role]],[scope],[s.mustChange?'登录需改密':'已设密码',v.demo?'演示模式':s.factor==='bound'?'已绑定验证器':s.factor==='issued'?'待绑定验证器':'待发激活码'],[label,'',s.enabled?'green':'slate']],
          detail:s.allSchools?'':s.schoolCodes.map(code=>(schools.value.get(code)?.name||'')+' · '+code).join('\n')})
      }
      break
    }
    case 'reviews':{
      for(const r of [...v.reviews].sort((a,b)=>Number(b.state==='pending')-Number(a.state==='pending'))){
        const label=reviewLabels[r.state],credit=r.kind==='credit'
        result.push({schoolCode:r.schoolCode,flags:[label],
          account:v.role==='reviewer'&&r.state==='pending'&&r.username!==v.me.username?{action:'review',review:r}:undefined,
          cells:[[r.month+' · '+(credit?'充值':'套餐'),r.orderNo||r.contract],
            [r.applicant,stamp(r.createdAt)],[points(r.amount)+' 分',credit?money(r.amountCents):r.plan],
            [label,r.reviewer||'',r.state==='approved'?'green':r.state==='rejected'?'red':r.state==='pending'?'amber':'slate']],
          detail:[r.contract+' · '+r.plan+' · '+r.priceVersion,r.paymentRef&&'收款流水 '+r.paymentRef,
            r.reviewedAt&&stamp(r.reviewedAt)+' '+(r.note||''),r.serial].filter(Boolean).join('\n'),
          download:ops.value&&r.state==='approved'&&r.serial?'license?serial='+encodeURIComponent(r.serial):undefined})
      }
      break
    }
    case 'reminders':{
      for(const r of [...v.alerts].sort((a,b)=>Number(a.read)-Number(b.read))){
        const label=r.read?'已读':'未读',follow=v.renewals.find(c=>c.contract===r.contract)
        result.push({schoolCode:r.schoolCode,flags:[label],alert:r.read?undefined:r,
          cells:[[r.contract],[r.toMonth],[r.stage,label,r.read?'slate':'amber'],[stamp(r.createdAt)]],
          buttons:ops.value&&follow?[{action:'follow',follow}]:[],detail:follow?.followNote||''})
      }
      break
    }
    case 'schools':{
      const latest=new Map([...v.deliveries].reverse().map(d=>[d.schoolCode,d]))
      for(const school of v.schools){
        const {schoolCode,contact,phone,owner,note,enabled}=school
        const d=latest.get(schoolCode)
        const buttons:Draft[]=ops.value?[{action:'updateSchool',school}]:[]
        if(ops.value&&enabled)buttons.push({action:'contract'})
        if(writable)buttons.push({action:'ticket'})
        const flag=enabled?'启用':'停用'
        result.push({schoolCode,flags:[flag],buttons,cells:[
          [contact||'—',phone],[owner||'—'],[d?.release||'—',d?'数据库 '+d.schema:''],[flag,'',enabled?'green':'slate']
        ],detail:note})
      }
      break
    }
    case 'contracts':{
      const reminders=new Map(v.renewals.map(c=>[c.contract,c]))
      for(const c of v.contracts){
        const renewal=reminders.get(c.contract),flag=contractLabels[c.status],buttons:Draft[]=[]
        if(ops.value&&enabled(c.schoolCode)){
          if(renewal)buttons.push({action:'follow',follow:renewal})
          if(c.status!=='expired')buttons.push({action:'plan',contract:c})
          buttons.push({action:'contract',contract:c})
        }
        result.push({schoolCode:c.schoolCode,flags:renewal?[flag,'待续费']:[flag],buttons,cells:[
          [c.contract,c.fromMonth+' 至 '+c.toMonth],[c.plan,points(c.amount)+' 分/月 · '+c.priceVersion],[money(c.amountCents)],
          [renewal?'待续费':flag,renewal?(c.daysLeft<0?'已到期':'剩 '+c.daysLeft+' 天'):'',renewal?'amber':c.status==='active'?'green':'slate']
        ],detail:Object.entries(rates).map(([k,name])=>name+' '+c[k as keyof typeof rates]+' 分').join(' · ')+
          (renewal?.followNote?'\n最近跟进 '+stamp(renewal.followAt)+' · '+renewal.followNote:'')})
      }
      break
    }
    case 'licenses':{
      for(const l of v.licenses){
        const flag=l.kind==='plan'?'套餐':'充值'
        result.push({schoolCode:l.schoolCode,flags:[flag],cells:[
          [l.month+' · '+flag,stamp(l.createdAt)],[l.plan,l.contract],[points(l.amount)+' 分'],[l.serial,l.orderNo]
        ],download:ops.value?'license?serial='+encodeURIComponent(l.serial):undefined})
      }
      break
    }
    case 'orders':{
      const issued=new Map(v.licenses.filter(l=>l.kind==='credit').map(l=>[l.orderNo,l.serial]))
      for(const order of v.orders){
        const flag=stateLabels[order.state],buttons:Draft[]=[],serial=issued.get(order.orderNo)
        const current=order.month===v.currentMonth,pending=pendingReview(v,order.schoolCode,order.month,order.orderNo)
        if(current&&enabled(order.schoolCode)){
          if(ops.value&&!pending&&!order.needsConfirmation&&order.state==='paid')buttons.push({action:'credit',order})
          if(finance.value&&(order.state==='pending'||order.needsConfirmation))buttons.push({action:'receive',order})
        }
        const display=order.needsConfirmation?'待实名核对':pending?'待复核':flag
        result.push({schoolCode:order.schoolCode,flags:[display],buttons,cells:[
          [order.orderNo,order.month],[points(order.amount)+' 分',money(order.amountCents)],[order.paymentRef||'—'],
          [display,!current&&order.state!=='issued'?'已跨月':'',order.state==='issued'?'green':order.state==='pending'?'amber':'blue']
        ],detail:order.note,download:ops.value&&serial?'license?serial='+encodeURIComponent(serial):undefined})
      }
      break
    }
    case 'statements':{
      for(const s of v.statements)result.push({schoolCode:s.schoolCode,gatewayMonth:s.month,flags:[statementStates[s.gatewayStatus||'legacy']],cells:[
        [s.month+' · '+statementStates[s.gatewayStatus||'legacy'],
          s.gatewayStatus==='mismatch'?'请到 AI 网关核对':stamp(s.createdAt),s.gatewayStatus==='mismatch'?'red':''],
        [points(s.totals.settled)+' 分',s.totals.calls+' 次调用 · '+s.totals.success+' 次成功'],
        [points(s.totals.available)+' 分'],[s.sha256]
      ],download:'statement?'+new URLSearchParams({schoolCode:s.schoolCode,month:s.month})})
      break
    }
    case 'deliveries':{
      for(const d of v.deliveries)result.push({schoolCode:d.schoolCode,flags:[deliveryLabels[d.action]],cells:[
        [deliveryLabels[d.action]+' #'+d.sequence,stamp(d.createdAt)],[d.release,'数据库 '+d.schema],[d.revision],[d.backup||'—']
      ],detail:d.note})
      break
    }
    case 'tickets':{
      for(const ticket of v.tickets){
        const flag=ticket.customerState==='resolved'?'待校方确认':progressLabels[ticket.state],high=ticket.priority==='high'
        result.push({schoolCode:ticket.schoolCode,flags:[flag,...(high?['紧急']:[]),...(ticket.customer?['校方提交']:[])],cells:[
          [ticket.title,'#'+ticket.id+(ticket.customer?' · 校方提交':' · 内部')+(high?' · 紧急':'')],[ticket.owner],[stamp(ticket.updatedAt)],
          [flag,'',ticket.state==='closed'?'slate':high?'red':'blue']
        ],detail:ticket.history.map(e=>stamp(e.createdAt)+' '+roles[e.role]+' · '+progressLabels[e.state]+' · '+e.note).join('\n'),
          buttons:!writable?[]:[{action:'progress',ticket}]})
      }
      break
    }
    case 'audit':
      for(const a of v.audit)result.push({schoolCode:a.schoolCode,flags:[roles[a.role]],cells:[
        [stamp(a.createdAt)],[roles[a.role],a.username?a.name+' · '+a.username:a.name],[eventLabels[a.action]||a.action],[a.detail||'—']
      ]})
  }
  return result
})
const search=ref(''),filter=ref(''),page=ref(1),size=12
const filtered=computed(()=>{
  const query=search.value.trim().toLowerCase()
  return rows.value.filter(r=>(!filter.value||r.flags?.includes(filter.value))&&(!query||
    [r.schoolCode,r.subject,schools.value.get(r.schoolCode)?.name,...r.cells.flat(),r.detail].join(' ').toLowerCase().includes(query)))
})
const pageCount=computed(()=>Math.max(1,Math.ceil(filtered.value.length/size)))
watch([search,filter,rows],()=>{page.value=1})
</script>
<template>
<section class="panel records">
  <div class="head padded">
    <div><h2>{{names[tab][0]}}</h2><p class="hint">{{names[tab][1]}}</p></div>
    <button v-if="tab==='deliveries'&&create" class="link" @click="$emit('go','dispatch')">前往交付中心<ChevronRight/></button>
    <button v-if="tab==='staff'" id="new-staff" class="btn primary" @click="$emit('account',{action:'staff'})"><Plus/>新增员工</button>
    <button v-if="create" :id="'new-'+create" class="btn primary" @click="$emit('edit',{action:create})"><Plus/>{{actions[create]}}</button>
  </div>
  <div class="tools row wrap">
    <label class="search row"><Search/><input v-model="search" type="search" aria-label="查找记录" :placeholder="tab==='staff'?'搜索员工、账号或学校':'搜索校名、校码或记录内容'"></label>
    <select v-if="options.length" v-model="filter" aria-label="筛选记录">
      <option value="">全部{{tab==='audit'?'岗位':'状态'}}</option>
      <option v-for="f in options" :key="f">{{f}}</option>
    </select>
    <button v-if="tab==='contracts'&&v.renewals.length" class="link" @click="filter='待续费'">{{v.renewals.length}} 份待续费</button>
    <button v-if="tab==='statements'&&mismatchCount" id="show-mismatches" class="link" @click="filter=statementStates.mismatch;search=''">{{mismatchCount}} 份模型流水有差异</button>
    <small>共 {{filtered.length}} 条</small>
  </div>
  <table v-if="filtered.length">
    <thead><tr><th>{{tab==='staff'?'员工账号':'客户学校'}}</th><th v-for="label in headers[tab]" :key="label">{{label}}</th><th>操作</th></tr></thead>
    <tbody>
      <tr v-for="(r,i) in filtered.slice((page-1)*size,page*size)" :key="page+'-'+i+'-'+r.schoolCode+'-'+r.cells[0][0]">
        <td :data-label="tab==='staff'?'员工账号':'客户学校'">
          <b v-if="r.subject">{{r.subject}}</b>
          <button v-else-if="schools.has(r.schoolCode)" class="link" @click="$emit('go','home',r.schoolCode)">{{schools.get(r.schoolCode)?.name}}</button>
          <small>{{r.schoolCode}}</small>
        </td>
        <td v-for="([title,sub,tone],index) in r.cells" :key="index" :data-label="headers[tab][index]">
          <span :class="tone?['tag',tone]:''">{{title}}</span><small v-if="sub">{{sub}}</small>
        </td>
        <td data-label="操作"><div class="row wrap">
          <button v-if="(ops||finance)&&(r.gatewayMonth||tab==='schools')" class="link" data-action="gateway" @click="$emit('go','gateway',r.schoolCode,r.gatewayMonth)">AI 网关</button>
          <button v-if="(tab==='licenses'&&ops&&r.flags?.[0]==='套餐')||(tab==='schools'&&(ops||v.role==='support'))" class="link" data-action="dispatch" @click="$emit('go','dispatch',r.schoolCode)">交付中心</button>
          <button v-if="(tab==='schools'||tab==='tickets')&&(ops||v.role==='support')" class="link" data-action="remote" @click="$emit('go','remote',r.schoolCode)">远程运维</button>
          <button v-if="tab==='schools'&&(ops||v.role==='support')" class="link" data-action="service" @click="$emit('go','service',r.schoolCode)">校方服务</button>
          <button v-if="r.account" :data-action="r.account.action" class="link" @click="$emit('account',r.account)">
            {{r.account.action==='staff'?'编辑权限':'复核'}}
          </button>
          <button v-if="r.alert" data-action="readAlert" class="link" @click="$emit('read',r.alert)">标为已读</button>
          <button v-for="b in r.buttons" :key="b.action" class="link" :data-action="b.action" @click="$emit('edit',{...b,schoolCode:r.schoolCode})">
            {{b.ticket?.customer?'校方对话':b.action==='contract'&&b.contract?'续签':b.order?.needsConfirmation?'实名核对':actions[b.action]}}
          </button>
          <a v-if="r.download" class="link" :href="'/ops/'+r.download" download><Download/>下载原件</a>
          <small v-if="!r.alert&&!r.account&&!r.download&&!r.buttons?.length&&!r.detail">—</small>
        </div>
          <details v-if="r.detail"><summary>详情</summary><p>{{r.detail}}</p></details>
        </td>
      </tr>
    </tbody>
  </table>
  <div v-else class="no-data"><Files/><p>{{rows.length?'没有匹配的记录':'暂无'+names[tab][0]}}</p>
    <button v-if="filter||search" class="link" @click="search='';filter=''">清除条件</button>
  </div>
  <div v-if="pageCount>1" class="row pager">
    <button class="btn" :disabled="page===1" @click="page--"><ChevronLeft/>上一页</button>
    <span>{{page}} / {{pageCount}}</span>
    <button class="btn" :disabled="page===pageCount" @click="page++">下一页<ChevronRight/></button>
  </div>
</section>
</template>
<style scoped>
.records{padding-bottom:8px}
.hint{margin-top:6px}
.tools{padding:0 24px 18px}
.tools>small{margin-left:auto}
.search{position:relative;width:min(100%,320px)}
.search svg{position:absolute;left:11px;color:var(--muted)}
.search input{padding-left:37px;width:100%}
table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:13px}
thead{background:#f4f8f7;color:#48615c}
th,td{text-align:left;border-block:1px solid var(--line);padding:13px 11px;vertical-align:top;line-height:1.75}
th:first-child,td:first-child{padding-left:24px;width:19%}
th:last-child,td:last-child{padding-right:24px;width:16%}
th:nth-child(4){width:14%}
td .link{padding:0;max-width:100%;display:inline-block;text-decoration:none}
a.link svg{vertical-align:text-bottom;width:14px;margin-right:4px}
td .row{gap:5px 10px}
td small{color:var(--muted)}
tbody tr:hover{background:#fafcfb}
tbody tr:last-child td{border-bottom:0}
summary{color:var(--teal);cursor:pointer}
details p{white-space:pre-wrap;max-height:200px;overflow:auto}
.pager{padding:13px 20px 6px;justify-content:flex-end}
.no-data{display:grid;justify-items:center;gap:12px;padding:60px 18px;border-top:1px solid var(--line)}
.no-data svg{width:34px;height:34px;color:#66978c}
@media(max-width:940px){
  .tools{padding:0 16px 16px}
  thead{display:none}table,tbody,tr,td{display:block}
  tbody{padding:0 14px}
  tr{padding:14px 0;border-top:1px solid var(--line)}
  td,td:first-child,td:last-child{width:auto;border:0;padding:3px 0 3px 98px;position:relative}
  td:before{position:absolute;left:0;content:attr(data-label);color:var(--muted)}
}
</style>

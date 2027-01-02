<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef } from 'vue'
import { CircleAlert, ShieldCheck, X } from '@lucide/vue'
import { points } from '../src/school-billing'
import { actions, cents, deliveryLabels, LoginRequired, money, nextMonth, pendingReview, progressLabels, rates, readOrder, reason, request, roles,
  modes, stamp, type Action, type Build, type Delivery, type DispatchOrder, type Draft, type Tab, type View } from './company'

const p=defineProps<{draft:Draft;v:View}>()
const emit=defineEmits<{close:[],expired:[],saved:[data:View,target:Tab,message:string,code:string]}>()
const {action,school,order,contract,follow,ticket,dispatch,mode}=p.draft
const heading=order?.needsConfirmation?'实名核对历史收款':action==='contract'&&contract?'续签合同':actions[action]
const target:Record<Action,Tab>={school:'schools',updateSchool:'schools',contract:'contracts',follow:'contracts',plan:'reviews',
  order:'orders',receive:'orders',credit:'reviews',statement:'statements',delivery:'deliveries',ticket:'tickets',progress:'tickets',
  dispatch:'dispatch',cancelDispatch:'dispatch',acceptDispatch:'dispatch',serviceDispatch:'dispatch'}
const current=p.v.currentMonth
const starts=action==='contract'&&contract?nextMonth(contract.toMonth):current
const locked=!!(school||order||contract||follow||ticket||dispatch||mode)
const schoolCode=ref(p.draft.schoolCode||'')
const profile=reactive({name:school?.name||'',contact:school?.contact||'',phone:school?.phone||'',owner:school?.owner||'',
  note:school?.note||'',enabled:school?.enabled??true})
const agreement=reactive({contract:'',fromMonth:starts,toMonth:nextMonth(starts,11),plan:contract?.plan||'',
  priceVersion:contract?.priceVersion||'P1',amount:contract?.amount??10000,guide:contract?.guide??2,invoice:contract?.invoice??1,
  receipt:contract?.receipt??3,contractPrice:contract?.contractPrice??4,inputPrice:contract?.inputPrice??5,outputPrice:contract?.outputPrice??15})
const deployment=reactive({action:'install' as Delivery['action'],release:'',schema:'',revision:'',sequence:'',backup:''})
const issue=reactive({title:'',owner:'',priority:'normal'})
const state=ref(ticket?.state==='closed'?'open':'working')
const date=ref(p.draft.month||(action==='statement'?nextMonth(current,-1):action==='plan'&&contract&&contract.fromMonth>current?contract.fromMonth:current))
const yuan=ref(''),note=ref(''),paymentRef=ref(''),sha256=ref('')
const original=shallowRef<File>(),imported=shallowRef<Awaited<ReturnType<typeof readOrder>>>()
const rollout=p.v.rollout.find(s=>s.schoolCode===p.draft.schoolCode)
const last=mode==='docker'?rollout?.sequence:rollout?.drillSequence
const method=ref<DispatchOrder['action']>(last?'upgrade':'install')
const buildFile=shallowRef<Build>(),receipt=ref(''),hash=ref('')
const customer=computed(()=>p.v.schools.find(s=>s.schoolCode===schoolCode.value))
const existing=computed(()=>p.v.licenses.find(l=>l.kind==='plan'&&l.schoolCode===schoolCode.value&&l.month===date.value))
const processing=computed(()=>pendingReview(p.v,schoolCode.value,date.value,order?.orderNo))
const applicable=computed(()=>p.v.contracts.find(c=>c.schoolCode===schoolCode.value&&c.fromMonth<=date.value&&c.toMonth>=date.value))
const latest=computed(()=>p.v.deliveries.find(d=>d.schoolCode===schoolCode.value))
const busy=ref(false),error=ref(''),dirty=ref(false),confirm=ref(false),discard=ref(false)
const modal=ref<HTMLDialogElement>(),body=ref<HTMLDivElement>()
function exit(){
  if(busy.value)return
  if(discard.value){discard.value=false;return}
  if(confirm.value){confirm.value=false;return}
  if(dirty.value){discard.value=true;return}
  emit('close')
}
onMounted(()=>{modal.value?.showModal()})
onUnmounted(()=>{modal.value?.close()})
const requiresConfirmation=['contract','receive','plan','credit','delivery','updateSchool','order','statement','dispatch','acceptDispatch','cancelDispatch'].includes(action)
const serialized=shallowRef<Record<string,unknown>>({})
const summary=ref('')
const billing=['contract','order','credit','plan','receive'].includes(action)
const requiresNote=['follow','receive','ticket','progress','cancelDispatch','serviceDispatch'].includes(action)
const requiresBackup=computed(()=>['upgrade','rollback'].includes(deployment.action))
function build():[Record<string,unknown>,string]{
  const code=schoolCode.value
  if(!code||(!customer.value&&action!=='school'))throw Error('请选择客户学校。')
  if(billing&&!customer.value?.enabled)throw Error('该校已停用，请先核实客户状态。')
  const name=customer.value?.name+'（'+code+'）'
  const base={schoolCode:code},month=date.value,n=note.value.trim()
  switch(action){
    case 'school':
    case 'updateSchool':{
      const {enabled,...fields}=profile
      return [{...base,...fields,...(school?{enabled,version:school.version}:{})},
        profile.name+'（'+code+'）'+(enabled?' · 启用':' · 停用，将暂停该校签发及充值。已发授权仍然有效。')]
    }
    case 'contract':{
      const amountCents=cents(yuan.value)
      if(agreement.fromMonth>agreement.toMonth)throw Error('结束月份不得早于起始月份。')
      return [{...base,...agreement,amountCents},[name,agreement.contract+' · '+money(amountCents),
        agreement.fromMonth+' 至 '+agreement.toMonth,agreement.plan+' · '+agreement.priceVersion+' · '+points(agreement.amount)+' 分/月',
        Object.entries(rates).map(([k,label])=>label+' '+agreement[k as keyof typeof rates]+' 分').join(' · '),
        '合同登记后将作为签发依据，请核对价格和履约期。'].join('\n')]
    }
    case 'follow':return [{...base,contract:follow?.contract,note:n},'']
    case 'plan':{
      const c=applicable.value
      if(!c||contract&&contract.contract!==c.contract)throw Error('该月不在选定合同的履约期内。')
      return [{...base,month},[name,month+' · '+c.contract+' · '+c.plan+' · '+c.priceVersion,
        points(c.amount)+' 积分','提交后由签发复核岗核实。通过后可下载授权原件交给学校。'].join('\n')]
    }
    case 'order':{
      const o=imported.value
      if(!o||o.schoolCode!==code||o.month!==current)throw Error('所选学校与订单不符，或订单并非本月。')
      return [{...base,month:current,order:o},[name,o.orderNo,current+' · '+points(o.amount)+' 积分 · '+money(o.amountCents),
        '导入后交由公司财务核实校方审批和实际到账。'].join('\n')]
    }
    case 'receive':
    case 'credit':{
      if(!order)throw Error('请重新选择订单。')
      const detail={...base,month:order.month,orderNo:order.orderNo}
      const title=[name,order.orderNo,order.month+' · '+points(order.amount)+' 积分 · '+money(order.amountCents)]
      if(action==='credit')return [detail,[...title,'收款流水 '+order.paymentRef,'确认提交充值申请，由签发复核岗核实后发放。'].join('\n')]
      const amountCents=cents(yuan.value)
      if(order.needsConfirmation&&order.paymentRef!==paymentRef.value)throw Error('请重新核对原始流水号。')
      if(amountCents!==order.amountCents)throw Error('实际到账金额与校方订单不一致。')
      return [{...detail,paymentRef:paymentRef.value,amountCents,note:n},[...title,'收款流水 '+paymentRef.value,n,
        '请确认已独立核实校领导审批和实际收款。核收记录不可覆盖。'].join('\n')]
    }
    case 'statement':{
      if(!original.value)throw Error('请选择学校冻结账单原件。')
      return [{schoolCode:code,month,sha256:sha256.value.toLowerCase()},[name,month+' · '+original.value.name,
        '独立留存摘要 '+sha256.value,'核验通过后将存档账单原件。'].join('\n')]
    }
    case 'delivery':return [{...base,...deployment,schema:Number(deployment.schema),sequence:Number(deployment.sequence),note:n},
      [name,deliveryLabels[deployment.action]+' · '+deployment.release+' #'+deployment.sequence,
        '数据库 '+deployment.schema+' · '+deployment.revision,deployment.backup?'备份 '+deployment.backup:'',
        '请确认学校现场已完成此项操作。'].filter(Boolean).join('\n')]
    case 'dispatch':{
      const t=buildFile.value
      if(!mode||!t||t.school!==code)throw Error('请选择本校交付版本的校验结果。')
      return [{...base,mode,action:method.value,target:t},[name,modes[mode]+' · '+deliveryLabels[method.value]+' · '+t.release+' #'+t.sequence,
        '数据库 '+t.schema+' · '+t.revision,'清单摘要 '+t.id,current+' 套餐 · '+rollout?.contract,
        '生成的交付文件包含本月授权原件，仅交给本校指定人员。'].join('\n')]
    }
    case 'acceptDispatch':{
      if(!dispatch||!receipt.value)throw Error('请上传本单的学校验收回执。')
      if(hash.value!==sha256.value.toLowerCase())throw Error('回执摘要不一致，请通过独立渠道核对。')
      return [{...base,id:dispatch.id,receipt:receipt.value,sha256:hash.value},[name,modes[dispatch.mode]+' · '+dispatch.target.release+' #'+dispatch.target.sequence,
        '回执摘要 '+hash.value,dispatch.mode==='docker'?'已与校方独立核实现场运行状态，确认后将登记正式交付版本。':'仅记录演练结果，正式版本保持不变。'].join('\n')]
    }
    case 'cancelDispatch':
      return [{...base,id:dispatch?.id,note:n},[name,'取消交付单 '+dispatch?.id,n,'已下载的文件仍可能被使用，请通知现场停止操作。'].join('\n')]
    case 'serviceDispatch':
      return [{...base,id:dispatch?.id,owner:issue.owner,priority:issue.priority,note:n},'']
    case 'ticket':return [{...base,...issue,note:n},'']
    case 'progress':return [{...base,id:ticket?.id,state:state.value,note:n},'']
  }
}
async function choose(event:Event) {
  const input=event.target as HTMLInputElement,file=input.files?.[0]
  original.value=undefined
  imported.value=undefined
  buildFile.value=undefined
  receipt.value=hash.value=''
  if(!file)return
  busy.value=true
  error.value=''
  try{
    if(action==='order'){
      const o=await readOrder(file)
      if(!p.v.schools.some(s=>s.schoolCode===o.schoolCode))throw Error('订单校码尚未登记。')
      if(schoolCode.value&&o.schoolCode!==schoolCode.value)throw Error('订单校码不符，请重新选择学校或订单。')
      schoolCode.value=o.schoolCode
      imported.value=o
    }else if(action==='dispatch'||action==='acceptDispatch'){
      if(!file.size||file.size>16384)throw Error('请选择不超过 16 KiB 的 JSON 文件。')
      const bytes=await file.arrayBuffer()
      const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:action==='acceptDispatch'}).decode(bytes)
      const doc=JSON.parse(raw)
      if(action==='dispatch'){
        if(!['verified','signed'].includes(doc?.result)||doc.school!==schoolCode.value||
          typeof doc.release!=='string'||!Number.isSafeInteger(doc.schema)||!Number.isSafeInteger(doc.sequence)||
          !/^[0-9a-f]{40}$/.test(doc.revision)||!/^[0-9a-f]{64}$/.test(doc.id))
          throw Error('请选择本校版本打包或验签工具输出的 JSON。')
        if(doc.sequence<=(last||0))throw Error('交付序号必须高于本校当前的版本序号。')
        const {result,school,sequence,revision,release,schema,id}=doc
        buildFile.value={result,school,sequence,revision,release,schema,id}
      }else{
        if(!dispatch||doc?.format!=='campus-acceptance-v1'||doc.schoolCode!==schoolCode.value||
          doc.deployment?.dispatchId!==dispatch.id||doc.deployment.sha256!==dispatch.sha256||
          doc.deployment.mode!==dispatch.mode)throw Error('请选择本交付单对应的学校验收回执。')
        const digest=await crypto.subtle.digest('SHA-256',bytes)
        hash.value=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')
        receipt.value=raw
      }
    }else if(action==='statement'){
      if(!file.size||file.size>33554432)throw Error('请选择不超过 32 MiB 的账单原件。')
      const doc=JSON.parse(await file.text())
      if(doc?.format!==1||doc.licensed!==true||!Array.isArray(doc.events)||!Array.isArray(doc.plans))throw Error('请选择已冻结的授权账单。')
      if(doc.schoolCode!==schoolCode.value||doc.month!==date.value)throw Error('请先核对所选学校和账期。')
      original.value=file
    }else{
      if(file.size>65536)throw Error('交付回执过大。')
      const receipt=JSON.parse(await file.text())
      const t=receipt.target
      if(receipt.result!=='verified_running'||!t||!Object.hasOwn(deliveryLabels,receipt.action)||
        !p.v.schools.some(s=>s.schoolCode===t.school)||receipt.cancel)throw Error('请选择已完成且通过运行检查的正式交付回执。')
      if(schoolCode.value&&schoolCode.value!==t.school)throw Error('交付回执校码不符。')
      schoolCode.value=t.school
      Object.assign(deployment,{action:receipt.action,release:t.release,revision:t.revision,sequence:String(t.sequence),
        schema:String(t.schema),backup:receipt.backup||''})
    }
  }catch(e){
    input.value=''
    error.value=e instanceof SyntaxError?'请上传原始 JSON 文件。':reason(e)
  }finally{busy.value=false}
}
const done:Partial<Record<Action,string>>={
  dispatch:'已生成交付单。请下载交付文件，并通过独立渠道发送摘要。',
  acceptDispatch:dispatch?.mode==='docker'?'已核对回执并登记正式版本。':'已记录离线演练，正式版本未变更。',
  cancelDispatch:'已取消交付单。请通知学校停止使用已下载的文件。',
  serviceDispatch:'已创建关联工单，可在交付单内继续跟踪。',
  order:'已登记订单。由公司财务核实审批和收款后再签发。',
  receive:'已核收。商务运营可在充值收款中申请签发。',
  plan:'已提交套餐复核，通过后可在签发记录中下载原件。',
  credit:'已提交充值复核，通过后可在充值收款中下载授权。',
  statement:'账单验签、用量重算与公司签发记录核对通过。'
}
async function submit(){
  if(busy.value)return
  error.value=''
  try{
    if(!confirm.value){
      const [data,info]=build()
      serialized.value=data
      summary.value=info
      if(requiresConfirmation){
        confirm.value=true
        await nextTick()
        if(body.value)body.value.scrollTop=0
        return
      }
    }
    busy.value=true
    const data=serialized.value
    const result=action==='statement'
      ?await request<View>('statement?'+new URLSearchParams(data as Record<string,string>),original.value,p.v.csrf)
      :await request<View>('action',{action,data},p.v.csrf)
    const mismatch=action==='statement'&&result.statements.some(s=>s.schoolCode===schoolCode.value&&s.month===date.value&&s.gatewayStatus==='mismatch')
    emit('saved',result,target[action],mismatch?'学校账单已归档。模型流水有差异，请到 AI 网关核对。':done[action]||heading+'已保存。',schoolCode.value)
  }catch(e){
    if(e instanceof LoginRequired){emit('expired');return}
    confirm.value=false
    error.value=reason(e)
  }finally{busy.value=false}
}
</script>
<template>
<dialog ref="modal" aria-labelledby="operation-heading" @cancel.prevent="exit">
  <form @input="dirty=true" @submit.prevent="submit">
    <header class="head">
      <h2 id="operation-heading">{{discard?'放弃未保存内容？':confirm?'核对后确认':heading}}</h2>
      <button type="button" class="icon" :disabled="busy" aria-label="关闭" @click="exit"><X/></button>
    </header>
    <div ref="body" class="fields">
      <p v-if="discard" class="wide">当前填写的内容将丢失。</p>
      <template v-else-if="confirm">
        <h3 class="wide row"><ShieldCheck/>{{heading}}</h3>
        <p class="wide summary">{{summary}}</p>
      </template>
      <fieldset v-show="!discard&&!confirm" :disabled="busy||discard||confirm" class="wide">
        <template v-if="action==='school'||action==='updateSchool'">
          <label class="wide">学校名称<input v-model.trim="profile.name" name="name" maxlength="120" required></label>
          <label class="wide">交付校码<input v-model.trim="schoolCode" name="schoolCode" required :readonly="!!school" pattern="[a-z][a-z0-9_]{2,31}" maxlength="32" title="以小写字母开头，3 至 32 位小写字母、数字或下划线">
            <small>与学校部署时使用的校码一致，创建后不可修改。</small>
          </label>
          <label>校方联系人<input v-model.trim="profile.contact" name="contact" maxlength="60"></label>
          <label>联系电话<input v-model.trim="profile.phone" name="phone" maxlength="60"></label>
          <label>客户负责人<input v-model.trim="profile.owner" name="owner" maxlength="60"></label>
          <label v-if="school">客户状态<select v-model="profile.enabled" name="enabled"><option :value="true">启用</option><option :value="false">停用</option></select></label>
          <label class="wide">备注<textarea v-model.trim="profile.note" name="note" maxlength="500"></textarea></label>
        </template>
        <template v-else>
          <label class="wide">客户学校
            <select v-model="schoolCode" name="schoolCode" required :disabled="locked">
              <option value="">请选择学校</option>
              <option v-for="s in v.schools" :key="s.schoolCode" :value="s.schoolCode" :disabled="billing&&!s.enabled">{{s.name}} · {{s.schoolCode}}{{s.enabled?'':'（停用）'}}</option>
            </select>
            <small v-if="!v.schools.length">请先由商务运营登记客户学校。</small>
          </label>
          <template v-if="action==='contract'">
            <label>合同编号<input v-model.trim="agreement.contract" name="contract" maxlength="64" required></label>
            <label>合同金额（元）<input v-model.trim="yuan" name="amountCents" inputmode="decimal" required></label>
            <label>起始月份<input v-model="agreement.fromMonth" name="fromMonth" type="month" required></label>
            <label>结束月份<input v-model="agreement.toMonth" name="toMonth" type="month" :min="agreement.fromMonth" required></label>
            <label class="wide">套餐名称<input v-model.trim="agreement.plan" name="plan" maxlength="80" required></label>
            <label>计价版本<input v-model.trim="agreement.priceVersion" name="priceVersion" maxlength="64" required></label>
            <label>每月基础积分<input v-model.number="agreement.amount" name="amount" type="number" min="1" max="100000000" required></label>
            <div class="wide"><h3>积分单价</h3><small>按成功调用次数或实际 Token 结算。0 表示只记录用量。</small></div>
            <label v-for="(label,k) in rates" :key="k">{{label}}
              <input v-model.number="agreement[k]" :name="k" type="number" min="0" max="1000000" required>
            </label>
          </template>
          <template v-else-if="action==='follow'&&follow">
            <p class="wide">{{follow.contract}} · {{follow.toMonth}} 到期</p>
            <p v-if="follow.followNote" class="wide notice">上次跟进 {{stamp(follow.followAt)}} · {{follow.followNote}}</p>
          </template>
          <template v-else-if="action==='plan'">
            <label class="wide">签发月份<input v-model="date" name="month" type="month" :min="current" :max="nextMonth(current,12)" required></label>
            <div v-if="applicable" class="wide summary">{{applicable.contract}} · {{applicable.plan}} · {{applicable.priceVersion}}
              <br>{{points(applicable.amount)}} 积分 / 月 · {{applicable.fromMonth}} 至 {{applicable.toMonth}}
            </div>
            <p v-else-if="schoolCode" class="wide notice amber">该校在所选月份没有生效合同，请先核对签约记录。</p>
            <p v-if="processing" class="wide notice amber">该月已有待复核申请，请在签发复核中查看进度。</p>
            <p v-if="existing" class="wide notice amber">本月已签发，请直接在列表中下载原件。</p>
          </template>
          <template v-else-if="action==='order'">
            <label class="wide">学校导出的充值订单<input type="file" name="file" accept=".json,application/json" required @change="choose"></label>
            <div v-if="imported" class="wide summary">{{imported.orderNo}}<br>{{imported.month}} · {{points(imported.amount)}} 积分 · {{money(imported.amountCents)}}</div>
            <small class="wide">请使用本月通过校领导审批的原始订单 JSON。导入不代表已到账。</small>
          </template>
          <template v-else-if="order">
            <div class="wide summary">{{order.orderNo}}<br>{{order.month}} · {{points(order.amount)}} 积分 · {{money(order.amountCents)}}</div>
            <template v-if="action==='receive'">
              <p class="wide notice amber" v-if="order.needsConfirmation">旧版收款待实名核对。原流水 {{order.paymentRef}}。请查验原始审批和到账证据，再填写相同流水与金额。无需重复收款。</p>
              <label>收款流水号<input v-model.trim="paymentRef" name="paymentRef" maxlength="64" pattern="[A-Za-z0-9_\-]{3,64}" required title="3 至 64 位字母、数字、下划线或连字符"></label>
              <label>实收金额（元）<input v-model.trim="yuan" name="amountCents" inputmode="decimal" required></label>
              <p class="wide notice amber">请核对学校审批和实际到账，勿将银行账号或敏感凭据写入备注。</p>
            </template>
            <p v-else class="wide">流水 {{order.paymentRef}} · {{order.note}}</p>
          </template>
          <template v-else-if="action==='statement'">
            <label class="wide">冻结账期<input v-model="date" type="month" name="month" :max="nextMonth(current,-1)" required></label>
            <label class="wide">冻结账单原件<input :key="schoolCode+date" type="file" name="file" accept=".json,application/json" required @change="choose"></label>
            <label class="wide">独立留存的 SHA-256 摘要<input v-model.trim="sha256" name="sha256" maxlength="64" pattern="[A-Fa-f0-9]{64}" required>
              <small>请通过独立渠道取得 64 位摘要，避免从待核对文件直接计算。文件上限 32 MiB。</small>
            </label>
          </template>
          <template v-else-if="action==='delivery'">
            <p v-if="latest" class="wide notice">上次登记 {{latest.release}} · 序号 {{latest.sequence}} · 数据库 {{latest.schema}}</p>
            <label class="wide">交付回执 JSON（可选）<input type="file" name="file" accept=".json,application/json" @change="choose"></label>
            <label>交付类型<select v-model="deployment.action" name="action">
              <option v-for="(label,k) in deliveryLabels" :key="k" :value="k">{{label}}</option>
            </select></label>
            <label>发布版本<input v-model.trim="deployment.release" name="release" required placeholder="1.0.0-rc.4.2"></label>
            <label>交付序号<input v-model="deployment.sequence" name="sequence" type="number" min="1" required></label>
            <label>数据库版本<input v-model="deployment.schema" name="schema" type="number" min="1" max="1000000" required></label>
            <label class="wide">完整 Git 提交标识<input v-model.trim="deployment.revision" name="revision" pattern="[a-f0-9]{40}" required placeholder="40 位小写十六进制"></label>
            <label class="wide">备份编号{{requiresBackup?'':'（可选）'}}<input v-model.trim="deployment.backup" name="backup" maxlength="120" :required="requiresBackup"></label>
          </template>
          <template v-else-if="action==='dispatch'&&mode">
            <label>交付方式<input :value="modes[mode]" readonly></label>
            <label>操作类型
              <select v-model="method" name="method" :disabled="!!last">
                <option v-if="last" value="upgrade">升级</option>
                <template v-else><option value="install">首次安装</option><option value="adopt">接管已运行版本</option></template>
              </select>
            </label>
            <p class="wide hint">{{current}} · {{rollout?.contract}} · 已签发本月套餐。{{last?'当前序号 #'+last+'，升级包序号须递增。':method==='install'?'首次安装仅限全新空库。':'请核对已运行服务和本次提交的版本一致。'}}</p>
            <p v-if="v.demo&&mode==='files_only'&&schoolCode==='xinghe'&&!last" class="wide notice">演练可选择本次启动说明中的 verify.json 样例。</p>
            <label class="wide">交付版本 JSON
              <input name="file" type="file" required accept=".json,application/json" @change="choose">
              <small>选择 school-release 的 verify 或 pack 输出。文件须来自可信发布人员，校方安装前将独立验签。</small>
            </label>
            <p v-if="buildFile" class="wide summary">{{buildFile.release}} #{{buildFile.sequence}} · 数据库 {{buildFile.schema}}<br>提交 {{buildFile.revision}}</p>
            <p v-if="mode==='docker'" class="notice amber wide">正式交付将在回执验收通过后更新版本。请提前落实校方维护窗口和备份安排。</p>
          </template>
          <p v-else-if="dispatch" class="wide summary">{{modes[dispatch.mode]}} · {{deliveryLabels[dispatch.action]}} · {{dispatch.target.release}} #{{dispatch.target.sequence}}<br>交付单 {{dispatch.id}}</p>
          <template v-if="action==='acceptDispatch'&&dispatch">
            <label class="wide">学校验收回执 JSON<input name="file" type="file" required accept=".json,application/json" @change="choose"></label>
            <label class="wide">校方独立确认的 SHA-256
              <input v-model.trim="sha256" name="sha256" required pattern="[0-9a-fA-F]{64}" placeholder="粘贴 64 位十六进制摘要" @input="error=''">
              <small>请通过另一可信渠道取得摘要，同时核实校方的验收结论。</small>
            </label>
            <p v-if="dispatch.state==='expired'" class="notice amber wide">仅可补录在原授权月份完成的验收。</p>
          </template>
          <template v-else-if="action==='ticket'||action==='serviceDispatch'">
            <label v-if="action==='ticket'" class="wide">工单标题<input v-model.trim="issue.title" name="title" maxlength="120" required></label>
            <label>负责人<input v-model.trim="issue.owner" name="owner" maxlength="60" required></label>
            <label>优先级<select v-model="issue.priority" name="priority"><option value="normal">普通</option><option value="high">紧急</option></select></label>
          </template>
          <template v-else-if="ticket">
            <h3 class="wide">#{{ticket.id}} {{ticket.title}} · {{ticket.owner}}</h3>
            <div class="wide history">
              <p v-for="(e,i) in ticket.history" :key="i"><small>{{stamp(e.createdAt)}} · {{roles[e.role]}} · {{progressLabels[e.state]}}</small>{{e.note}}</p>
            </div>
            <label class="wide">处理状态<select v-model="state" name="state">
              <option v-if="ticket.state==='closed'" value="open">重新打开</option>
              <template v-else><option value="working">处理中</option><option value="closed">关闭工单</option></template>
            </select></label>
          </template>
          <label v-if="requiresNote||action==='delivery'" class="wide">
            {{action==='receive'?'核收依据':action==='follow'?'跟进记录':action==='ticket'||action==='serviceDispatch'?'问题描述':action==='progress'?'处理记录':action==='cancelDispatch'?'取消原因':'交付说明（可选）'}}
            <textarea v-model.trim="note" name="note" :maxlength="action==='receive'?200:500" :required="requiresNote"></textarea>
          </label>
        </template>
      </fieldset>
    </div>
    <p v-if="error&&!discard" class="notice red" role="alert"><CircleAlert/>{{error}}</p>
    <footer class="row">
      <button type="button" class="btn" :disabled="busy" @click="exit">{{discard?'继续填写':confirm?'返回修改':'取消'}}</button>
      <button v-if="discard" type="button" class="btn" @click="emit('close')">放弃内容</button>
      <button v-else :id="confirm?'confirm':'save'" type="submit" class="btn primary" :disabled="busy||action==='plan'&&!!(existing||processing)">
        {{busy?'处理中…':confirm?'确认办理':requiresConfirmation?'下一步核对':heading}}
      </button>
    </footer>
  </form>
</dialog>
</template>
<style>
body:has(dialog[open]){overflow:hidden}
dialog{padding:0;width:min(600px,96vw);max-height:94dvh;max-width:96vw;color:inherit;border:0;border-radius:16px;box-shadow:0 20px 80px #10302b38}
dialog::backdrop{background:#102d2b6e}
dialog form{display:flex;flex-direction:column;max-height:94dvh}
dialog header,dialog footer{flex-shrink:0;padding:15px 22px;border-bottom:1px solid var(--line)}
dialog footer{justify-content:flex-end;border-top:1px solid var(--line);border-bottom:0}
.fields{padding:20px 22px;overflow:auto;min-height:0}
.fields,fieldset{border:0;display:grid;gap:15px;grid-template-columns:repeat(2,minmax(0,1fr));min-width:0}
.wide{grid-column:1/-1;min-width:0}
label{display:grid;align-content:start;gap:6px;font-size:13px;font-weight:550;min-width:0}
label>*{font-weight:400}
label input,label textarea,label select{width:100%}
.summary,.history{white-space:pre-wrap;word-break:break-word;line-height:1.9;background:#eff7f5;border-radius:10px;padding:13px 16px;color:#21423e}
.history p+p{margin-top:9px;border-top:1px solid var(--line);padding-top:9px}
dialog form>.notice{margin:5px 22px 14px;max-height:18vh;overflow:auto}
@media(max-width:520px){
  dialog{max-height:96dvh}
  dialog form{max-height:96dvh}
  dialog header,dialog footer,.fields{padding:12px 14px}
  fieldset{grid-template-columns:1fr}
}
</style>

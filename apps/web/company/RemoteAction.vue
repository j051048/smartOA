<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref} from 'vue'
import {ShieldCheck,X} from '@lucide/vue'
import {LoginRequired,modes,reason,request,stamp,type School,type View} from './company'
import {canQueue,canRequest,incidents,operations,scopes,type Change,type RemoteBoard} from './remote'
import SecretOnce from './SecretOnce.vue'

const p=defineProps<{change:Change;board:RemoteBoard;school:School;v:View}>()
const emit=defineEmits<{close:[message?:string];expired:[]}>()
const {change:d,school,board:b}=p
const {action}=d,schoolCode=school.schoolCode
const dialog=ref<HTMLDialogElement>(),busy=ref(false),error=ref(''),ack=ref(false),note=ref(''),secret=ref('')
const choices=p.v.tickets.filter(t=>canRequest(t,b))
const bundles=p.v.dispatches.filter(item=>canQueue(item,b)&&
  (d.action!=='queue'||!b.serviceEnrolled||d.grant.consent?.dispatchId===item.id))
const held=new Set(b.grants.filter(g=>g.requestedBy===p.v.me.username&&['pending','active'].includes(g.state)).map(g=>g.scope))
const owner=ref(p.v.role==='support'?p.v.me.name:''),scope=ref<keyof typeof scopes>(held.has('inspect')?'upgrade':'inspect'),minutes=ref(30)
const ticket=ref(choices.length===1?choices[0].id:''),dispatchId=ref(bundles.length===1?bundles[0].id:'')
const selected=computed(()=>bundles.find(item=>item.id===dispatchId.value))
const warning={
  issue:'仅交给该校运维客户端。密钥与 AI 服务分开保管。',
  rotate:'旧密钥立即失效，相关运维授权与待执行任务会撤销。请安排校方同步更新凭据。',
  disable:'旧密钥立即失效并撤销相关授权。学校将无法上报状态与领取任务。执行中的升级须在校内核实结果。',
  request:b.serviceEnrolled?'申请原因会发送给校方，请勿填写内部备注或隐私信息。校方确认时间后，须由商务运营复核。':'由商务运营独立审批，授权仅限当前实名账号、所选工单和学校。',
  approve:b.serviceEnrolled?'请核实工单、校方许可和维护时段。通过后仅在校方指定时段内有效。':'请核实工单与校方许可。审批后立即开始计时。',
  deny:'本次申请将失效，申请人可重新发起。',
  revoke:'授权将失效。已在校内执行的任务须核对实际结果。',
  queue:'学校会在本地校验交付单与签名包。任务执行后请核对发布结果、备份与回执。',
  cancel:'仅可取消尚未开始执行的任务。请在任务记录核对最终状态。',
  ack:'确认后转为跟进中。收到恢复信号后，监控告警会自动解除。',
  ticket:'创建该校售后工单，保留关联告警，后续可在工单内更新进度。',
  resolve:'请先检查学校当前版本、服务可用性和工单处理结果。'
}[action]
const confirm=['issue','rotate','disable','approve','revoke','queue','cancel','resolve'].includes(action)||action==='request'&&b.serviceEnrolled
let disposed=false,attempted=false
onMounted(()=>dialog.value?.showModal())
onUnmounted(()=>{disposed=true;secret.value=''})
function close(){
  if(busy.value)return
  if(secret.value){secret.value='';emit('close','密钥已更新，请核对学校端配置。')}
  else emit('close',attempted?'':undefined)
}
function payload(){
  switch(d.action){
    case 'issue':case 'rotate':case 'disable':return {version:b.version}
    case 'approve':case 'deny':case 'revoke':return {id:d.grant.id}
    case 'queue':return {grantId:d.grant.id,dispatchId:dispatchId.value}
    case 'request':return {ticket:Number(ticket.value),minutes:minutes.value,scope:scope.value,
      ...(b.serviceEnrolled&&scope.value==='upgrade'?{dispatchId:dispatchId.value}:{})}
    case 'ack':case 'resolve':return {id:d.alert.id}
    case 'ticket':return {id:d.alert.id,owner:owner.value.trim()}
    case 'cancel':return {id:d.job.id}
  }
}
async function save(){
  if(busy.value||secret.value||confirm&&!ack.value)return
  error.value=''
  try{
    if(!note.value.trim()||/\p{C}|sk_(oa|ops|svc)_|Bearer\s/iu.test(note.value))throw Error('请用一行填写办理说明，勿输入任何密钥。')
    busy.value=attempted=true
    const result=await request<{ok:boolean;secret?:string;id?:number|string}>('remote',
      {action,schoolCode,note:note.value.trim(),...payload()},p.v.csrf)
    if(disposed)return
    if(!result.ok)throw Error('未确认办理结果，请刷新后核对。')
    if(action==='issue'||action==='rotate'){
      if(!result.secret)throw Error('未收到密钥，请核对状态后重新轮换。')
      secret.value=result.secret
    }else emit('close',action==='ticket'?'已创建关联售后工单。':action==='request'?(b.serviceEnrolled?'申请已发送，等待校方确认。':'申请已提交，等待商务运营审批。'):
      action==='queue'?'已派发任务，等待学校领取。':operations[action]+'已完成。')
  }catch(e){
    if(disposed)return
    if(e instanceof LoginRequired)emit('expired')
    else{error.value=reason(e);ack.value=false}
  }finally{busy.value=false}
}
</script>
<template>
  <dialog ref="dialog" aria-labelledby="remote-heading" @cancel.prevent="close()">
    <form @submit.prevent="save">
      <header class="head"><h2 id="remote-heading">{{secret?'妥善保管接入密钥':operations[action]}}</h2>
        <button type="button" class="icon" :disabled="busy" aria-label="关闭" @click="close()"><X/></button>
      </header>
      <div class="fields">
        <div class="wide"><h3>{{school.name}} · {{schoolCode}}</h3>
          <small v-if="!secret&&b.keyHint&&['rotate','disable'].includes(action)">当前密钥 {{b.keyHint}}</small>
        </div>
        <SecretOnce v-if="secret" id="issued-remote-key" :secret="secret" @close="close"/>
        <fieldset v-else class="wide" :disabled="busy">
          <div v-if="'alert' in d" class="summary wide">
            <b>{{incidents[d.alert.kind]}} · #{{d.alert.id}}</b>
            <small>{{stamp(d.alert.openedAt)}} 发现 {{d.alert.ticket?' · 关联工单 #'+d.alert.ticket:''}}</small>
          </div>
          <label v-if="action==='ticket'" class="wide">工单负责人<input name="owner" v-model.trim="owner" maxlength="60" required></label>
          <div v-if="'grant' in d" class="summary wide">
            <b>{{d.grant.requester}} · {{d.grant.requestedBy}} · 工单 #{{d.grant.ticket}}</b>
            <p>{{scopes[d.grant.scope]}} · {{d.grant.minutes}} 分钟</p>
            <small>{{d.grant.reason}}</small>
            <small v-if="d.grant.consent?.dispatchId">交付单 {{d.grant.consent.dispatchId}} · {{modes[d.grant.consent.mode]}} · {{d.grant.consent.release}} #{{d.grant.consent.sequence}}</small>
            <small v-if="d.grant.consent?.startsAt">校方许可 {{stamp(d.grant.consent.startsAt)}} 至 {{stamp(d.grant.consent.endsAt)}} · 北京时间</small>
            <small v-if="d.grant.consent?.decisionNote">校方意见 · {{d.grant.consent.decisionNote}}</small>
          </div>
          <div v-if="'job' in d" class="summary wide">{{modes[d.job.mode]}} · {{d.job.target.release}} #{{d.job.target.sequence}} · 工单 #{{d.job.ticket}}</div>
          <template v-if="action==='request'">
            <label class="wide">关联未结工单<select name="ticket" v-model="ticket" required>
              <option value="" disabled>选择工单</option>
              <option v-for="t in choices" :key="t.id" :value="t.id">#{{t.id}} · {{t.title}}</option>
            </select></label>
            <label>授权范围<select name="scope" v-model="scope">
              <option v-for="(label,key) in scopes" :key="key" :value="key" :disabled="held.has(key)">{{label}}{{held.has(key)?'（已申请）':''}}</option>
            </select></label>
            <label>时长<select name="minutes" v-model="minutes">
              <option v-for="n in [15,30,60,120]" :key="n" :value="n">{{n}} 分钟</option>
            </select></label>
          </template>
          <template v-if="action==='queue'||(action==='request'&&b.serviceEnrolled&&scope==='upgrade')">
            <p v-if="!bundles.length" class="notice wide amber">暂无可用的升级交付单，请联系商务运营准备。</p>
            <label class="wide">升级交付单<select name="dispatchId" v-model="dispatchId" required @change="ack=false">
              <option value="" disabled>选择待执行交付单</option>
              <option v-for="bundle in bundles" :key="bundle.id" :value="bundle.id">{{modes[bundle.mode]}} · {{bundle.target.release}} #{{bundle.target.sequence}}</option>
            </select></label>
            <div v-if="selected" class="summary wide">
              <b>{{selected.mode==='docker'?'正式交付会切换学校服务，请先确认维护窗口':'演练仅切换文件，学校服务不变'}}</b>
              <small>交付单摘要 {{selected.sha256}}</small><small>目标摘要 {{selected.target.id}}</small>
            </div>
          </template>
          <label class="wide">{{action==='request'?(b.serviceEnrolled?'申请原因（校方可见）':'申请原因'):'办理说明'}}<textarea name="note" placeholder="填写校方确认依据或处理记录，勿输入密钥和私人信息" v-model.trim="note" maxlength="240" required></textarea></label>
          <p class="notice wide" :class="{amber:confirm}">{{warning}}</p>
          <label v-if="confirm" class="row wide"><input id="remote-consent" type="checkbox" v-model="ack" required>{{action==='request'?'已核对工单、授权范围及申请原因，确认发送给校方':'已核对学校、授权范围及操作影响'}}</label>
        </fieldset>
      </div>
      <p v-if="error" class="notice red" role="alert">{{error}}</p>
      <footer class="row">
        <button v-if="secret" id="finish-key" type="button" class="btn primary" @click="close"><ShieldCheck/>已保存，关闭</button>
        <template v-else>
          <button class="btn" type="button" :disabled="busy" @click="close">取消</button>
          <button id="remote-submit" class="btn primary" :disabled="busy||confirm&&!ack">{{busy?'办理中…':operations[action]}}</button>
        </template>
      </footer>
    </form>
  </dialog>
</template>
<style scoped>
.row input{width:16px;flex:none}
@media print{dialog{display:none}}
</style>

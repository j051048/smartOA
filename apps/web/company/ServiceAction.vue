<script setup lang="ts">
import {onMounted,onUnmounted,ref} from 'vue'
import {ShieldCheck,X} from '@lucide/vue'
import {LoginRequired,reason,request,type School} from './company'
import {serviceActions,type Conversation,type ServiceAction,type ServiceReport} from './service'
import SecretOnce from './SecretOnce.vue'

const {action,csrf,school,report,ticket}=defineProps<{
  action:ServiceAction;csrf:string;school:School;report:ServiceReport;ticket?:Conversation
}>()
const emit=defineEmits<{close:[message?:string];expired:[]}>()
const dialog=ref<HTMLDialogElement>(),busy=ref(false),ack=ref(false),text=ref(''),error=ref(''),secret=ref('')
const publicReply=action==='reply'||action==='resolve'
const warning={
  issue:'客服密钥用于校方提交工单和确认运维申请。开通后，运维授权须先由校方在线同意，再由公司复核。',
  rotate:'旧客服密钥会立即失效。请安排校方同步更新服务器凭据。',
  disable:'学校将无法在线跟进工单或确认运维申请，原有校方确认要求仍然有效。',
  reply:'回复将直接发给校方，工单进入处理中。请勿填写内部备注、账号、密钥或个人隐私。',
  resolve:'解决方案将直接发给校方，并结束该工单的待批和有效运维授权。校方可以评价结单，或退回继续处理。请勿填写内部备注、账号、密钥或个人隐私。'
}[action]
const title=serviceActions[action]
let disposed=false
onMounted(()=>dialog.value?.showModal())
onUnmounted(()=>{disposed=true;secret.value=''})
function close(){
  if(busy.value)return
  if(secret.value){secret.value='';emit('close','客服密钥已更新，请提醒校方同步配置。')}
  else emit('close')
}
async function save(){
  if(busy.value||!ack.value||secret.value)return
  error.value=''
  const content=text.value.trim()
  try{
    if(!content||/sk_(oa|ops|svc)_|Bearer\s/iu.test(content))throw Error('请填写有效内容，勿输入任何密钥。')
    if(publicReply&&!ticket)throw Error('请重新选择工单。')
    const data=publicReply?{id:ticket!.id,version:ticket!.version,text:content}:{version:report.version,note:content}
    busy.value=true
    const result=await request<{ok:boolean;secret?:string}>('service',{action,schoolCode:school.schoolCode,...data},csrf)
    if(disposed)return
    if(!result.ok)throw Error('未确认办理结果，请刷新后核对。')
    if(action==='issue'||action==='rotate'){
      if(!result.secret)throw Error('未收到密钥，请核对状态后重新轮换。')
      secret.value=result.secret
    }else emit('close',action==='disable'?'客服密钥已停用。':action==='reply'?'已回复校方。':'解决方案已提交，等待校方确认。')
  }catch(e){
    if(disposed)return
    if(e instanceof LoginRequired)emit('expired')
    else{error.value=reason(e);ack.value=false}
  }finally{busy.value=false}
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="service-heading" @cancel.prevent="close">
    <form @submit.prevent="save">
      <header class="head"><h2 id="service-heading">{{secret?'妥善保管客服密钥':title}}</h2>
        <button type="button" class="icon" :disabled="busy" aria-label="关闭" @click="close"><X/></button>
      </header>
      <div class="fields">
        <div class="wide"><h3>{{school.name}} · {{school.schoolCode}}</h3>
          <small v-if="publicReply&&ticket">校方工单 #{{ticket.id}} · {{ticket.title}}</small>
          <small v-else-if="!secret&&report.keyHint">当前客服密钥 {{report.keyHint}}</small>
        </div>
        <SecretOnce v-if="secret" id="issued-service-key" :secret="secret" @close="close"/>
        <fieldset v-else class="wide" :disabled="busy">
          <p class="notice wide amber">{{warning}}</p>
          <small class="wide" v-if="!publicReply">此操作会撤销该校待批和有效运维授权，取消尚未开始的相关升级任务。</small>
          <label class="wide">{{publicReply?'发送至校方':'内部办理说明'}}
            <textarea name="content" rows="4" v-model="text" :maxlength="publicReply?500:240" required @input="ack=false"></textarea>
            <small>{{text.length}} / {{publicReply?500:240}}</small>
          </label>
          <label class="row wide"><input id="service-confirm" type="checkbox" v-model="ack" required>{{publicReply?'已核对学校和工单，确认内容可向校方公开':'已核对学校及密钥变更影响'}}</label>
        </fieldset>
      </div>
      <p v-if="error" class="notice red" role="alert">{{error}}</p>
      <footer class="row">
        <button v-if="secret" id="finish-key" type="button" class="btn primary" @click="close"><ShieldCheck/>已保存，关闭</button>
        <template v-else>
          <button class="btn" type="button" :disabled="busy" @click="close">取消</button>
          <button id="service-submit" class="btn primary" :disabled="busy||!ack||!text.trim()">{{busy?'办理中…':title}}</button>
        </template>
      </footer>
    </form>
  </dialog>
</template>
<style scoped>
.row input{width:16px;flex:none}
@media print{dialog{display:none}}
</style>

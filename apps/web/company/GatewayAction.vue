<script setup lang="ts">
import {computed, onMounted, onUnmounted, ref} from 'vue'
import {ShieldCheck, X} from '@lucide/vue'
import SecretOnce from './SecretOnce.vue'
import {LoginRequired, request, reason, type School} from './company'
import {operations,price,type GatewayAction,type GatewayBoard} from './gateway'

const p=defineProps<{action:GatewayAction;board:GatewayBoard;school:School;csrf:string}>()
const emit=defineEmits<{close:[message?:string];expired:[]}>()
const {action,board:b,school}=p
const dialog=ref<HTMLDialogElement>(),busy=ref(false),error=ref(''),ack=ref(false),note=ref('')
const configuring=action==='configure'
const route=ref(b.route||b.routes[0]||'')
const enabled=ref(school.enabled&&b.enabled&&b.configured)
const unit=ref(b.unitPriceCents?String(b.unitPriceCents/100):'')
const input=ref(b.version&&b.route?String(b.inputCostCents/100):'')
const output=ref(b.version&&b.route?String(b.outputCostCents/100):'')
const secret=ref('')
const effect=computed(()=>({
  issue:'密钥仅供这所学校的服务端调用。生成后只显示一次。',
  rotate:'轮换后旧密钥立即失效。请与学校运维确认更换时间，并同步更新校方服务端。',
  disable:'停用后这所学校将无法使用原密钥发起新的模型调用。如需恢复，应重新签发。',
  configure:'修改将影响后续模型调用。历史结算保留原计价，积分扣费规则仍按授权套餐执行。'
})[action])
let disposed=false,attempted=false
function close(message?:string){
  if(busy.value)return
  if(secret.value){
    secret.value=''
    emit('close','密钥已更新。请核对校方服务端配置。')
  }else emit('close',message??(attempted?'':'cancel'))
}
onMounted(()=>dialog.value?.showModal())
onUnmounted(()=>{disposed=true;secret.value=''})
async function submit(){
  if(!ack.value||busy.value||secret.value)return
  error.value=''
  try{
    if(!note.value.trim())throw Error('请填写操作原因。')
    const settings=configuring?{route:route.value,enabled:enabled.value,unitPriceCents:price(unit.value,true),
      inputCostCents:price(input.value),outputCostCents:price(output.value)}:{}
    busy.value=true
    attempted=true
    const result=await request<{ok:boolean;secret?:string}>('gateway',
      {action,schoolCode:b.schoolCode,version:b.version,note:note.value.trim(),...settings},p.csrf)
    if(disposed)return
    if(!result.ok)throw Error('未确认办理结果，请刷新核对。')
    if(action==='issue'||action==='rotate'){
      if(!result.secret)throw Error('密钥未返回，请核对最新状态并重新轮换。')
      secret.value=result.secret
    }else emit('close',configuring?'路由与计价已更新。':'密钥已停用。')
  }catch(e){
    if(disposed)return
    if(e instanceof LoginRequired)emit('expired')
    else{error.value=reason(e);ack.value=false}
  }finally{busy.value=false}
}
</script>
<template>
  <dialog ref="dialog" aria-labelledby="gateway-heading" @cancel.prevent="close()">
    <form @submit.prevent="submit">
      <header class="head">
        <h2 id="gateway-heading">{{secret?'妥善保管新密钥':operations[action]}}</h2>
        <button type="button" class="icon" :disabled="busy" aria-label="关闭" @click="close()"><X/></button>
      </header>
      <div class="fields">
        <div class="wide">
          <h3>{{school.name}} · {{school.schoolCode}}</h3>
          <small v-if="!secret&&b.keyHint">密钥标识 {{b.keyHint}} · {{b.keyActive?'使用中':'已停用'}}</small>
        </div>
        <SecretOnce v-if="secret" id="issued-school-key" :secret="secret" @close="close()"/>
        <fieldset v-else class="wide" :disabled="busy">
          <template v-if="configuring">
            <label>公司模型路由<select v-model="route" name="route" required>
              <option v-if="b.route&&!b.routes.includes(b.route)" :value="b.route">{{b.route}} · 暂不可用</option>
              <option v-for="r in b.routes" :key="r" :value="r">{{r}}</option>
            </select></label>
            <label>模型调用<select v-model="enabled" name="enabled">
              <option :value="false">暂停服务</option><option :value="true" :disabled="!school.enabled||!b.routes.includes(route)">启用服务</option>
            </select></label>
            <label class="wide">每积分折算单价（元）<input v-model.trim="unit" inputmode="decimal" name="unitPrice" placeholder="按合同填写" required></label>
            <label>百万输入 Token 成本（元）<input v-model.trim="input" inputmode="decimal" name="inputCost" required></label>
            <label>百万输出 Token 成本（元）<input v-model.trim="output" inputmode="decimal" name="outputCost" required></label>
          </template>
          <label class="wide">操作原因<textarea v-model.trim="note" name="note" required maxlength="240" placeholder="填写办理依据，勿输入任何密钥"></textarea></label>
          <p :class="['notice wide',action==='issue'||configuring?'':'amber']">{{effect}}</p>
          <label class="wide row"><input id="gateway-consent" type="checkbox" v-model="ack" required>已核对学校及操作影响</label>
        </fieldset>
      </div>
      <p class="notice red" role="alert" v-if="error">{{error}}</p>
      <footer class="row">
        <button v-if="secret" type="button" id="finish-key" class="btn primary" @click="close()"><ShieldCheck/>已保存，关闭</button>
        <template v-else>
          <button type="button" class="btn" :disabled="busy" @click="close()">取消</button>
          <button class="btn primary" id="gateway-submit" :disabled="busy||!ack">{{busy?'办理中…':configuring?'确认保存':operations[action]}}</button>
        </template>
      </footer>
    </form>
  </dialog>
</template>
<style scoped>
.row input{width:16px;flex:none}
@media print{dialog{display:none}}
</style>

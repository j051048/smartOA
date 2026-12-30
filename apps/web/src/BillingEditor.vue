<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { ApiError, errorText, request } from './api'
import { agentLabels, billingDraft, billingInput, commercialPath, estimatePoints, points, type Action, type Board } from './school-billing'

const props=defineProps<{ board:Board; action:Action }>()
const emit=defineEmits<{ saved:[board:Board]; closed:[] }>()
const open=ref(true),saving=ref(false),message=ref(''),uncertain=ref(false),stale=ref(false)
const adding=props.action==='add'
const title=adding ? '模拟追加额度' : props.board.enabled ? '调整本月试算' : '设置本月试算'
const draft=ref(billingDraft(props.board,props.action))
const initial=JSON.stringify(draft.value)
const requestId=crypto.randomUUID()
const input=ref('1000000'),output=ref('250000')
const estimate=computed(()=>estimatePoints(input.value,output.value,draft.value.inputPrice,draft.value.outputPrice))
const projected=computed(()=>{
  if(!/^\d{1,9}$/.test(draft.value.amount) || Number(draft.value.amount)>100_000_000 || Number(draft.value.amount)<1)return '—'
  return points(props.board.extra+Number(draft.value.amount)+(adding?props.board.base:0))+' 分'
})
const controller=new AbortController()
onScopeDispose(()=>controller.abort())

async function canLeave() {
  if(saving.value)return false
  if(!open.value || JSON.stringify(draft.value)===initial)return true
  return !!await ElMessageBox.confirm(uncertain.value ? '服务端可能已保存，请先刷新并核对变更记录再继续操作。' : '未保存的试算修改将丢失。',
    uncertain.value ? '离开并检查记录？' : '放弃修改？',
    { confirmButtonText:uncertain.value?'离开':'放弃修改',cancelButtonText:'返回编辑' }).catch(()=>false)
}
async function close(done?:()=>void) {
  if(await canLeave()) {
    if(done)done()
    else open.value=false
  }
}
async function submit() {
  if(saving.value || stale.value || !open.value)return
  message.value=''
  try {
    const body=billingInput(props.board,draft.value,requestId)
    saving.value=true
    const board=await request<Board>(commercialPath,body,undefined,controller.signal)
    if(controller.signal.aborted)return
    open.value=false
    ElMessage.success(adding?'已记入本月模拟追加':'已保存试算设置')
    emit('saved',board)
  }catch(e){
    if(controller.signal.aborted)return
    if(e instanceof ApiError && e.disconnected) {
      uncertain.value=true
      message.value='尚未确认保存结果。可用同一请求重试，或关闭后刷新核对变更记录。'
    }else{
      stale.value=e instanceof ApiError && e.status===409
      message.value=(e instanceof Error?e.message:errorText(e))+(stale.value?' 请关闭并刷新。':'')
    }
  }finally{saving.value=false}
}
defineExpose({canLeave})
</script>

<template>
  <ElDrawer v-model="open" :title="title" size="min(480px,100%)" :before-close="close"
    :close-on-click-modal="false" @closed="emit('closed')">
    <form id="billing-edit" @submit.prevent="submit">
      <p class="explain">{{ board.month }} · 本次调整仅供模拟，不扣个人积分，不发生收款。试算额度月底到期，下月需重新设置。</p>
      <fieldset class="layout" :disabled="saving || uncertain || stale">
        <label>{{ adding?'追加积分':'基础额度（分）' }}
          <input id="billing-amount" v-model.trim="draft.amount" inputmode="numeric" placeholder="1 至 100,000,000 的整数" maxlength="9"/>
        </label>
        <p class="diff">本月总额度　{{ points(board.base+board.extra) }} → <strong>{{ projected }}</strong></p>
        <template v-if="!adding">
          <p>{{ board.enabled?'单价仅对新受理的业务生效，历史记录仍使用原价。':'下列单价为可修改的示例。生效前的用量不补记。' }}</p>
          <h3>按次试算 · 分 / 次</h3>
          <div class="pair">
            <label v-for="(name,key) in agentLabels" :key="key">{{ name }}
              <input v-model.trim="draft[key]" :id="'billing-'+key" inputmode="numeric" maxlength="7"/>
            </label>
          </div>
          <h3>模型试算 · 分 / 百万 Token</h3>
          <div class="pair">
            <label>输入单价<input id="billing-inputPrice" v-model.trim="draft.inputPrice" inputmode="numeric" maxlength="7"/></label>
            <label>输出单价<input id="billing-outputPrice" v-model.trim="draft.outputPrice" inputmode="numeric" maxlength="7"/></label>
          </div>
          <details>
            <summary>试算单次用量</summary>
            <div class="pair">
              <label>输入 Token<input v-model.trim="input" inputmode="numeric" maxlength="9"/></label>
              <label>输出 Token<input v-model.trim="output" inputmode="numeric" maxlength="9"/></label>
            </div>
            <p aria-live="polite">模拟消耗 <strong>{{ estimate }}</strong> 分</p>
          </details>
        </template>
        <label>调整原因
          <textarea id="billing-reason" v-model="draft.reason" maxlength="200" rows="2" placeholder="请填写原因，勿输入密码或业务原文"></textarea>
        </label>
      </fieldset>
      <p class="error" role="alert" v-if="message">{{ message }}</p>
    </form>
    <template #footer>
      <div class="buttons">
        <ElButton :disabled="saving" @click="close()">取消</ElButton>
        <ElButton id="billing-save" type="primary" :loading="saving" :disabled="stale" @click="submit">
          {{ uncertain?'重试原请求':adding?'确认模拟追加':'保存试算设置' }}
        </ElButton>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped>
.layout{display:grid;gap:14px;margin:16px 0;grid-template-columns:minmax(0,1fr)}
.pair{display:grid;gap:12px;grid-template-columns:repeat(2,minmax(0,1fr))}
label{display:grid;gap:7px;min-width:0}
input,textarea{color:inherit;font:inherit;padding:10px 12px;width:100%;min-width:0;border-radius:8px;border:1px solid #d6e1e5}
textarea{resize:vertical}
strong,summary{color:var(--teal)}
.explain{background:#eef8f5;color:#305d54;padding:10px 14px;border-radius:8px}
p{font-size:13px;overflow-wrap:anywhere}
.diff{margin-top:-6px}
summary{cursor:pointer}
details .pair{margin:10px 0}
.buttons{display:flex;flex-wrap:wrap;justify-content:flex-end;row-gap:10px}
</style>

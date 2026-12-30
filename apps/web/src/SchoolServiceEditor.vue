<script setup lang="ts">
import {computed,onScopeDispose,ref,shallowRef} from 'vue'
import {ElButton,ElDrawer,ElMessage,ElMessageBox} from 'element-plus'
import {Star} from '@lucide/vue'
import {ApiError,request} from './api'
import {beijing,draftFor,labels,ratings,serviceCommand,servicePath,windowStart,type Selection} from './school-service'

const props=defineProps<{target:Selection}>()
const emit=defineEmits<{closed:[];saved:[id:number]}>()
const target=props.target, action=target.action
const grant='grant' in target ? target.grant : undefined
const issue='issue' in target ? target.issue : undefined
const open=ref(true),saving=ref(false),stale=ref(false),message=ref('')
const draft=ref(draftFor(target))
const initial=JSON.stringify(draft.value)
const retry=shallowRef<ReturnType<typeof serviceCommand>>()
const controller=new AbortController()
const limit=action==='create'||action==='reply'?500:240
const title=action==='reply' && issue?.state==='resolved'?'退回继续处理':labels[action]
const end=computed(()=>{
  if(!grant || !draft.value.scheduled || !draft.value.start)return ''
  try {
    const start=windowStart(draft.value.start,Date.now())
    return beijing(new Date(Date.parse(start)+grant.minutes*60000).toISOString())
  }catch{return ''}
})
async function canLeave() {
  if(saving.value)return false
  if(!open.value || !retry.value && JSON.stringify(draft.value)===initial)return true
  return !!await ElMessageBox.confirm(retry.value?'操作可能已成功，请先刷新并核实记录，避免重复提交。':'关闭后将丢失尚未提交的内容。',
    retry.value?'离开并核实记录？':'放弃编辑？',{confirmButtonText:'关闭',cancelButtonText:'返回'}).catch(()=>false)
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
    // After a lost reply replay the exact payload, including the original window, version and request ID.
    const body=retry.value??serviceCommand(target,draft.value,crypto.randomUUID())
    saving.value=true
    retry.value=body
    const ack=await request<{ok:boolean;id:number}>(servicePath,body,undefined,controller.signal)
    if(controller.signal.aborted)return
    if(!ack?.ok || !ack.id)throw new ApiError('未收到有效回执。',true)
    open.value=false
    ElMessage.success(({create:'已提交工单',reply:'已发送反馈',rate:'已评价并关闭工单',
      approve:'校方已同意，等待服务方复核',deny:'已拒绝申请',revoke:'已撤回授权'})[action])
    emit('saved',ack.id)
  }catch(e){
    if(controller.signal.aborted)return
    if(e instanceof ApiError && !e.disconnected) {
      stale.value=[403,404,409].includes(e.status)
      retry.value=undefined
    }
    message.value=(e instanceof Error?e.message:'提交失败。')+(retry.value?' 可按原请求重试或关闭后刷新核对。':'')
  }finally{saving.value=false}
}
defineExpose({canLeave})
onScopeDispose(()=>controller.abort())
</script>

<template>
  <ElDrawer v-model="open" :title="title" size="min(490px,100%)" :before-close="close"
    :close-on-click-modal="false" @closed="emit('closed')">
    <form id="service-editor" @submit.prevent="submit" @input="!retry && !stale && (message='')">
      <div class="record" v-if="grant">
        <b>#{{ grant.ticket }}　{{ grant.title }}</b>
        <p>{{ grant.requester }}（{{ grant.operator }}） · {{ grant.scope==='upgrade'?'版本升级':'健康巡检' }} · {{ grant.minutes }} 分钟</p>
        <p v-if="grant.scope==='upgrade'">{{ grant.release }} · 序号 {{ grant.sequence }} · {{ grant.mode==='docker'?'容器升级':'仅更新文件' }}</p>
        <p>{{ grant.reason }}</p>
        <p v-if="grant.startsAt">北京时间 {{ beijing(grant.startsAt) }} 至 {{ beijing(grant.endsAt) }}</p>
      </div>
      <div class="record" v-else-if="issue">
        <b>#{{ issue.id }}　{{ issue.title }}</b>
        <p v-if="action==='rate'">确认已解决后将关闭工单。若仍存在问题，请返回并选择“退回继续处理”。</p>
        <p v-if="action==='reply' && issue.state==='resolved'">发送后，工单将回到处理中。</p>
      </div>
      <fieldset :disabled="saving || !!retry || stale">
        <template v-if="action==='create'">
          <label>工单标题<input id="service-title" v-model="draft.title" maxlength="100" placeholder="例如，升级后报账页面无法打开" required/></label>
          <label>优先级<select id="service-priority" v-model="draft.priority"><option value="normal">普通</option><option value="high">紧急 · 影响正常使用</option></select></label>
        </template>
        <template v-if="action==='rate'">
          <div>本次服务满意度</div>
          <div class="stars">
            <button type="button" v-for="(name,i) in ratings" :key="name" :aria-label="(i+1)+' 分 · '+name"
              :aria-pressed="draft.rating===i+1" @click="draft.rating=i+1"><Star :size="25" :fill="i<draft.rating?'currentColor':'none'"/></button>
            {{ ratings[draft.rating-1] }}
          </div>
        </template>
        <template v-if="action==='approve'">
          <label>授权开始时间（北京时间）
            <select v-model="draft.scheduled" id="service-schedule"><option :value="true">预约未来 7 天内的时间</option><option :value="false">确认后立即开始计时</option></select>
          </label>
          <label v-if="draft.scheduled">选择开始时间<input id="service-start" type="datetime-local" v-model="draft.start" required/></label>
          <p v-if="end">预计结束于 {{ end }}，请预留 {{ grant?.minutes }} 分钟。</p>
          <p>服务方仍需复核。请安排专人值守，升级可能短暂中断服务。</p>
        </template>
        <label>{{ action==='create'?'问题描述':action==='reply'?'补充说明':action==='rate'?'评价意见（选填）':'校方意见' }}
          <textarea id="service-text" rows="5" v-model="draft.text" :maxlength="limit" :required="action!=='rate'"
            :placeholder="action==='create'?'说明出现时间、受影响功能及复现步骤':'填写说明'"/>
          <small>{{ draft.text.length }} / {{ limit }}</small>
        </label>
        <p>内容将发送给服务方。请勿填写师生个人信息、业务原文、密码或密钥。</p>
        <label class="consent" v-if="action==='approve'"><input id="service-consent" v-model="draft.accepted" type="checkbox" required/>我已核实人员、范围和时间，同意本次限时授权</label>
      </fieldset>
      <p v-if="message" class="warn" role="alert">{{ message }}</p>
    </form>
    <template #footer>
      <ElButton :disabled="saving" @click="close()">取消</ElButton>
      <ElButton id="service-send" type="primary" :loading="saving" :disabled="stale" @click="submit">{{retry?'按原请求重试':title}}</ElButton>
    </template>
  </ElDrawer>
</template>

<style scoped>
#service-editor,fieldset,label{display:grid;gap:14px;grid-template-columns:minmax(0,1fr);min-width:0;overflow-wrap:anywhere}
fieldset{border:none;padding:0;margin:0}
label{gap:7px}
input,textarea,select{font:inherit;color:inherit;background:white;border:1px solid #cddfda;border-radius:8px;padding:10px;min-width:0;max-width:100%}
textarea{resize:vertical}
small{text-align:right}
small,p{color:var(--muted);font-size:13px;line-height:1.7;margin:0;white-space:pre-wrap}
.record{background:#f1f8f7;padding:16px;border-radius:10px;display:grid;gap:5px}
.stars,.consent{display:flex;align-items:center;gap:8px}
.stars{color:#b66a0b}.stars button{padding:4px;color:inherit}
.warn{color:#a23a25}
</style>

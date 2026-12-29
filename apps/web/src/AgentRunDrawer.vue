<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { ElDrawer, ElButton, ElMessageBox } from 'element-plus'
import { FileSearch, RefreshCw } from '@lucide/vue'
import type { AgentInfo, AgentInput, AgentRun, AgentWallet } from '../../shared/agents'
import { ApiError, request, errorText } from './api'
import { checkUpload } from './claim-drafts'
import { makeRunInput, stateLabel } from './agents'
import { createReadGuard } from './scoped-read'
import { localTime } from './office'

const props = defineProps<{userId:number; wallet:AgentWallet}>()
const emit = defineEmits<{changed:[]}>()
const open = ref(false), busy = ref(false)
const text = ref(''), failure = ref('')
const file = shallowRef<File>()
const target = shallowRef<AgentInfo>()
const result = shallowRef<AgentRun>()
const loadingId = ref<number>()
const retry = shallowRef<AgentInput>()
const guard = createReadGuard()
let timer: ReturnType<typeof setTimeout> | undefined
const pending = computed(()=>!!target.value && !result.value && !loadingId.value)
const hint = computed(()=>target.value?.code==='guide' ? !text.value.trim() : !file.value)
function reset() {
  clearTimeout(timer)
  guard.cancel()
  target.value=undefined
  result.value=undefined
  loadingId.value=undefined
  retry.value=undefined
  file.value=undefined
  text.value=failure.value=''
  busy.value=false
}
onScopeDispose(reset)
function start(agent:AgentInfo) {
  reset()
  target.value=agent
  open.value=true
}
function show(id:number) {
  reset()
  open.value=true
  void read(id)
}
async function canLeave() {
  if (!open.value || result.value) return true
  if (busy.value) return false
  if (!text.value && !file.value && !retry.value) return true
  return !!await ElMessageBox.confirm(retry.value ? '请先查阅调用记录，避免重复扣分。' : '未提交的内容将丢失。','离开智能体？',
    {confirmButtonText:'离开',cancelButtonText:'留在此页'}).catch(()=>false)
}
async function close(done:()=>void) { if (await canLeave()) done() }
function choose(event:Event) {
  const input = event.target as HTMLInputElement
  const selected = input.files?.[0]
  input.value=''
  if (!selected) return
  failure.value=checkUpload([selected],0)
  file.value=failure.value?undefined:selected
}
function accept(data:AgentRun, id?:number) {
  if (data.call.userId!==props.userId || (id && data.call.id!==id) || (target.value && data.call.agent!==target.value.code))
    throw new ApiError('调用记录已变化，请重新打开。',true)
  const changed = !id || result.value?.call.state==='running' && data.call.state!=='running'
  result.value=data
  retry.value=undefined
  if (changed) emit('changed')
  if (data.call.state==='running') timer=setTimeout(()=>void read(data.call.id),2000)
}
async function read(id:number) {
  clearTimeout(timer)
  const ticket=guard.begin()
  loadingId.value=id
  busy.value=true
  failure.value=''
  try {
    const data=await request<AgentRun>('agents/runs/'+id,undefined,undefined,ticket.signal)
    if (guard.accepts(ticket)) accept(data,id)
  } catch(e) { if (guard.accepts(ticket)) failure.value=errorText(e) }
  finally { if (guard.accepts(ticket)) busy.value=false }
}
async function submit() {
  const agent=target.value
  if (!agent || busy.value || !pending.value || hint.value) return
  const ticket=guard.begin()
  busy.value=true
  failure.value=''
  try {
    // Keep the original payload for an uncertain response, including its upload and idempotency key.
    if (!retry.value) {
      let uploadId:number|undefined
      if (agent.code!=='guide') {
        const body=new FormData()
        body.append('file',file.value!)
        uploadId=(await request<{id:number}>('attachments',body)).id
        if (!guard.accepts(ticket)) return
      }
      retry.value=makeRunInput(agent,text.value,uploadId)
    }
    const data=await request<AgentRun>('agents/runs',retry.value)
    if (guard.accepts(ticket)) accept(data)
  } catch(e) {
    if (!guard.accepts(ticket)) return
    if (retry.value && e instanceof ApiError && !e.disconnected) retry.value=undefined
    failure.value=e instanceof Error?e.message:errorText(e)
    emit('changed')
  } finally { if (guard.accepts(ticket)) busy.value=false }
}
defineExpose({start,show,open,canLeave})
</script>

<template>
  <ElDrawer v-model="open" :title="target?.name || result?.call.name || '调用详情'" size="min(545px,100%)"
    destroy-on-close :before-close="close" @close="reset">
    <div class="run">
      <template v-if="pending && target">
        <p class="intro">{{ target.description }}</p>
        <template v-if="target.code==='guide'">
          <div class="row">
            <label for="agent-text">报账事由及金额</label>
            <button id="agent-example" class="text-link" :disabled="busy || !!retry" @click="text='采购实验用品合计 1260 元'">填入示例</button>
          </div>
          <textarea id="agent-text" v-model="text" maxlength="400" rows="5" placeholder="例如，采购实验用品合计 1260 元" :disabled="busy || !!retry" />
        </template>
        <label v-else class="file">
          <FileSearch :size="27" />
          <strong>{{ file?.name || '选择一份原件' }}</strong>
          <small>JPG、PNG 或 PDF，单份不超过 5 MB</small>
          <input id="agent-file" type="file" accept=".jpg,.jpeg,.png,.pdf" :disabled="busy || !!retry" @change="choose"/>
        </label>
        <div class="row bill"><b>本次 {{ target.price }} 积分</b><span>当前可用 {{ wallet.balance }} 分</span></div>
        <p>确认后扣分，运行失败自动退还。请核对结果，提交报账仍需履行审批手续。</p>
        <p v-if="retry && !busy" class="warning">调用结果尚未确认。继续查询将沿用原请求号，不重复扣分。</p>
      </template>
      <div v-if="result" id="agent-result" :data-state="result.call.state">
        <div class="row bill">
          <strong>{{ stateLabel[result.call.state] }}</strong>
          <b>扣减 {{ result.call.charged }} 分 · 退还 {{ result.call.refunded }} 分</b>
        </div>
        <p class="time">调用 #{{ result.call.id }}　{{ localTime(result.call.createdAt) }}</p>
        <p v-if="result.call.state==='running'">正在分析材料，完成后将自动刷新。可关闭此页，稍后从调用记录查看。</p>
        <p v-if="result.error" class="warning">{{ result.error }}</p>
        <ol v-if="result.lines.length"><li v-for="(line,index) in result.lines" :key="index">{{ line }}</li></ol>
        <p v-if="result.call.state==='success'">以上建议供核对，请以材料原件及学校制度为准。</p>
      </div>
      <p v-else-if="loadingId && busy" role="status">正在读取结果…</p>
      <p v-if="failure" class="error" role="alert">{{ failure }}</p>
      <button v-if="loadingId && failure" class="text-link" @click="read(loadingId)"><RefreshCw :size="15"/>重新读取</button>
    </div>
    <template #footer>
      <ElButton :disabled="pending && busy" @click="close(()=>open=false)">{{ result ? '完成':'关闭' }}</ElButton>
      <ElButton v-if="pending" id="agent-submit" type="primary" :loading="busy" :disabled="hint" @click="submit">
        {{ retry && !busy ? '查询原请求' : '确认调用 · '+target?.price+' 积分' }}
      </ElButton>
    </template>
  </ElDrawer>
</template>

<style scoped>
.run { display:grid; gap:15px; font-size:14px; overflow-wrap:anywhere; }
.row { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; }
.bill,.intro { background:#eef8f5; padding:15px; color:#12645b; border-radius:10px; }
textarea { width:100%; border:1px solid #d1dfdb; border-radius:9px; padding:12px; resize:vertical; line-height:1.65; }
.file { display:grid; gap:10px; justify-items:center; padding:28px; border:1px dashed #80bcb1; border-radius:12px; color:var(--teal); cursor:pointer; }
.file input { display:block; max-width:100%; color:transparent; width:94px; }
.file input::file-selector-button { width:100%; border:0; border-radius:7px; padding:8px; color:white; background:var(--teal); cursor:pointer; }
.time { margin:12px 0; }
.warning { color:#9f500f; }
ol { padding:0 0 12px 21px; }
li { white-space:pre-wrap; margin-bottom:7px; }
</style>

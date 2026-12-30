<script setup lang="ts">
import {computed, ref, shallowRef, onScopeDispose, watch} from 'vue'
import {ElButton, ElMessage} from 'element-plus'
import {ClipboardCheck, FileUp, Copy, Download} from '@lucide/vue'
import {request,sessionGeneration} from './api'
import {checkDelivery} from './delivery-acceptance'
import {points} from './school-billing'

const props=defineProps<{school:string; blocked:boolean}>()
const emit=defineEmits<{pending:[boolean]; completed:[]}>()
type Result=Awaited<ReturnType<typeof checkDelivery>>
const handoff=shallowRef<File>(),proof=shallowRef<File>()
const hash=ref(''),confirm=ref(''),isolated=ref(false),busy=ref(false),failure=ref('')
const preview=shallowRef<Extract<Result,{result:'preview'}>>()
const output=shallowRef<Exclude<Result,{result:'preview'}>>()
const controller=new AbortController(),signal=controller.signal
const live=computed(()=>preview.value?.dispatch.mode==='docker')
const ready=computed(()=>!!preview.value&&confirm.value===props.school&&(live.value||isolated.value))
const actions={install:'首次安装',upgrade:'版本升级',adopt:'存量登记'}
function reset(){
  preview.value=undefined
  output.value=undefined
  confirm.value=''
  isolated.value=false
  failure.value=''
}
watch(hash,reset,{flush:'sync'})
watch(()=>props.blocked,value=>{if(value&&!busy.value&&!output.value)reset()})
function pick(event:Event,first:boolean){
  const input=event.target as HTMLInputElement
  reset()
  const selected=first?handoff:proof
  selected.value=input.files?.[0]
  input.value=''
}
async function run(apply:boolean){
  if(props.blocked||busy.value||!handoff.value||!proof.value||(apply&&!ready.value))return
  const session=sessionGeneration()
  const active=()=>!signal.aborted&&session===sessionGeneration()
  const api=async(path:string,data?:object)=>{
    if(!active())throw Error('登录状态已改变，请重新预检。')
    if(path!=='version.json')return request(path,data,undefined,signal)
    const res=await fetch('/version.json',{cache:'no-store',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])})
    if(!res.ok||!res.headers.get('content-type')?.includes('application/json'))throw Error('请核对学校网页的发布版本。')
    return res.json()
  }
  if(!apply)reset()
  busy.value=true
  emit('pending',true)
  try{
    const result=await checkDelivery({school:props.school,handoff:handoff.value,proof:proof.value,sha256:hash.value},api,
      apply?{confirm:confirm.value,isolated:isolated.value,expectedImported:preview.value!.imported}:undefined)
    if(!active())return
    if(result.result==='preview')preview.value=result
    else{
      reset()
      output.value=result
      emit('completed')
    }
  }catch(e){
    if(active()){
      reset()
      failure.value=(e instanceof Error?e.message:'请检查交付资料。')+(apply?' 请重新预检并核实套餐是否已导入。':'')
    }
  }finally{
    busy.value=false
    emit('pending',false)
  }
}
function download(){
  if(!output.value)return
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([output.value.receipt],{type:'application/json'}))
  a.download=props.school+'-'+(output.value.result==='rehearsed'?'演练':'正式')+'-交付回执.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),2000)
}
async function copy(){
  if(!output.value)return
  try{await navigator.clipboard.writeText(output.value.sha256);ElMessage.success('回执摘要已复制')}
  catch{ElMessage.info('请选中回执摘要手动复制。')}
}
onScopeDispose(()=>controller.abort())
</script>

<template>
  <details class="panel" id="delivery-acceptance">
    <summary><ClipboardCheck :size="18"/>学校交付验收 <small>新校开通、存量登记或升级时使用</small></summary>
    <p>向交付人员取得两份 JSON 文件，并通过独立渠道核实交付单摘要。预检不会发放积分。</p>
    <fieldset :disabled="busy||blocked">
      <label><FileUp :size="16"/>{{ handoff?.name || '选择交付单 · ≤32 KiB' }}
        <input id="delivery-handoff" type="file" accept=".json,application/json" aria-label="交付单" @change="pick($event,true)"/></label>
      <label><FileUp :size="16"/>{{ proof?.name || '选择部署证明 · ≤16 KiB' }}
        <input id="delivery-proof" type="file" accept=".json,application/json" aria-label="部署证明" @change="pick($event,false)"/></label>
      <input type="text" id="delivery-hash" v-model.trim="hash" placeholder="交付单 SHA-256 摘要（64 位）" aria-label="交付单 SHA-256 摘要" autocomplete="off"/>
      <ElButton id="delivery-preview" :disabled="busy||blocked||!handoff||!proof||!hash" :loading="busy&&!preview" @click="run(false)">交付预检</ElButton>
    </fieldset>
    <p v-if="blocked&&!output">请先办完当前授权或充值操作，再开始验收。</p>
    <p v-if="failure" id="delivery-error" role="alert" class="error">{{ failure }}</p>
    <div v-if="preview" class="review" :class="{warn:!live}">
      <strong>{{ live?'正式交付 · 运行版本已核验':'仅文件演练 · 未验证上线版本' }} · {{ actions[preview.dispatch.action] }}</strong>
      <p>{{ preview.dispatch.schoolName }} · {{ school }} · {{ preview.dispatch.month }} · 合同 {{ preview.dispatch.contract }}</p>
      <p>版本 {{ preview.dispatch.target.release }} · 序号 {{ preview.dispatch.target.sequence }} · 结构 {{ preview.dispatch.target.schema }} · 提交 {{ preview.dispatch.target.revision }}</p>
      <p v-if="preview.proof.backup">升级前备份 {{ preview.proof.backup }}</p>
      <p>套餐 {{ preview.grant.plan }} · {{ points(preview.grant.amount) }} 分 · 授权码 {{ preview.grant.serial }}</p>
      <p>单次积分为引导 {{ preview.grant.guide }}、发票 {{ preview.grant.invoice }}、签收单 {{ preview.grant.receipt }}、合同 {{ preview.grant.contractPrice }}。每百万 Token 输入 {{ preview.grant.inputPrice }} 分，输出 {{ preview.grant.outputPrice }} 分。</p>
      <p>{{ preview.imported?'当前套餐已导入，验证后可再次生成回执。':'确认后将导入当月正式套餐并关闭手动试算调整。' }}</p>
      <label v-if="!live" class="check"><input type="checkbox" v-model="isolated" id="delivery-isolated" :disabled="busy||blocked"/>已确认仅在隔离测试学校演练，操作会写入这所学校的授权台账。</label>
      <div class="line">
        <input type="text" id="delivery-confirm" v-model.trim="confirm" autocomplete="off" :disabled="busy||blocked" :placeholder="'输入校码 '+school+' 确认'" aria-label="确认学校代码"/>
        <ElButton type="primary" id="delivery-accept" :disabled="busy||blocked||!ready" :loading="busy" @click="run(true)">{{ preview.imported?'生成回执':'导入套餐并生成回执' }}</ElButton>
      </div>
    </div>
    <div v-if="output" class="review" :class="{warn:output.result==='rehearsed'}" role="status">
      <strong>{{ output.result==='accepted'?'正式交付验收通过':'隔离演练完成 · 不作上线凭据' }} · 授权连续有效至 {{ output.through }}</strong>
      <p>请下载回执交给公司，并通过另一渠道发送以下回执 SHA-256 摘要。</p>
      <code id="delivery-digest">{{ output.sha256 }}</code>
      <div class="line">
        <ElButton type="primary" id="delivery-download" @click="download"><Download :size="16"/>下载回执</ElButton>
        <ElButton id="delivery-copy" @click="copy"><Copy :size="16"/>复制摘要</ElButton>
      </div>
    </div>
  </details>
</template>

<style scoped>
details{padding:16px 24px;min-width:0;overflow-wrap:anywhere;font-size:13px}
summary{cursor:pointer;color:var(--teal);font-size:15px;font-weight:600}
summary svg{vertical-align:middle;margin:0 7px}
small,p{font-weight:400;color:var(--muted);line-height:1.65;margin:8px 0}
fieldset{display:grid;gap:9px;grid-template-columns:1fr 1fr;min-width:0;border:0;margin:0;padding:0}
fieldset label,.line,.check{display:flex;align-items:center;gap:8px}
fieldset label{position:relative;min-width:0;justify-content:center;padding:12px;color:var(--teal);border:1px dashed #63ab9e;background:#f1faf6;border-radius:8px}
fieldset label:focus-within{outline:2px solid var(--teal)}
fieldset:disabled{opacity:.65}
input[type=file]{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
input[type=text]{border:1px solid #c3d6d1;min-width:0;border-radius:8px;background:white;padding:9px;font:inherit}
fieldset input[type=text]{grid-column:1/-1}
fieldset button{justify-self:start}
.review{margin-top:14px;background:#f1faf6;color:#15443c;border-radius:9px;padding:15px}
.line{flex-wrap:wrap;margin-top:12px}
.warn{background:#fff6e6;color:#854700}
.error{color:#a24027}
code{user-select:all}
@media(max-width:600px){details{padding:15px}fieldset{grid-template-columns:1fr}small{display:block}}
</style>

<script setup lang="ts">
import FieldGuide from './FieldGuide.vue'
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import { Plus, RefreshCw, X } from '@lucide/vue'
import { travelTotal, type TravelDetail } from '../../shared/travel'
import { caps, expenses, itinerary, leg, materialCheck, settlement, yuan } from './travel'
import { checkUpload } from './claim-drafts'
import { precheck, quantityText, type Precheck } from './reimbursement'
import { errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import type { Claim } from './office'

const props=defineProps<{item:TravelDetail}>()
const trip=reactive(itinerary(props.item))
const limits=caps(props.item)
const rows=[{key:'lodging',text:'住宿费'},{key:'meal',text:'伙食费'},{key:'local',text:'市内交通费'}] as const
const expense=computed(()=>expenses(trip,props.item))
const total=computed(()=>typeof expense.value==='string'?0:travelTotal(expense.value))
const net=computed(()=>settlement(total.value,props.item.paidCents))
const policy=shallowRef<Precheck>()
const rules=createReadGuard()
const previous=createReadGuard()
const error=ref(''),fileError=ref(''),previousError=ref(''),opinion=ref('')
const files=ref<Array<{code:string;name:string;file?:File;id?:number}>>([])
const loading=ref(false), prior=ref(false)
const validation=computed(()=>typeof expense.value==='string'?expense.value:prior.value?'正在读取退回材料…':
  error.value||materialCheck(total.value,policy.value,files.value.map(f=>f.code)))
let timer:number|undefined
async function refresh(){
  clearTimeout(timer)
  const ticket=rules.begin()
  loading.value=true
  error.value=''
  policy.value=undefined
  try{
    const result=await precheck({category:'travel',amountCents:total.value})
    if(rules.accepts(ticket)&&total.value===result.amountCents)policy.value=result
  }catch(e){if(rules.accepts(ticket))error.value=errorText(e)}
  finally{if(rules.accepts(ticket))loading.value=false}
}
watch(total,n=>{
  clearTimeout(timer);rules.cancel()
  policy.value=undefined;error.value=''
  loading.value=n>0
  if(n)timer=window.setTimeout(refresh,270)
},{immediate:true})
onScopeDispose(()=>{clearTimeout(timer);rules.cancel();previous.cancel()})
async function restore(){
  if(props.item.state!=='returned'||!props.item.claimId)return
  prior.value=true
  const ticket=previous.begin()
  try{
    const c=await request<Claim>('claims/'+props.item.claimId,undefined,undefined,ticket.signal)
    if(!previous.accepts(ticket))return
    if(c.id!==props.item.claimId||c.state!=='rejected')throw Error()
    opinion.value=c.records.filter(r=>r.decision==='rejected').at(-1)?.opinion??''
    files.value=c.attachments.map(f=>({id:f.id,name:f.name,code:f.code}))
  } catch {if(previous.accepts(ticket))previousError.value='未能载入退回材料，请重新选择文件，或返回详情后刷新。'}
  finally{if(previous.accepts(ticket))prior.value=false}
}
void restore()
function addFiles(event:Event,code:string){
  const input=event.target as HTMLInputElement
  const list=Array.from(input.files??[])
  input.value=''
  fileError.value=checkUpload(list,files.value.length)
  if(fileError.value)return
  if(list.some(file=>files.value.some(f=>f.file&&f.file.name===file.name&&f.file.size===file.size&&f.file.lastModified===file.lastModified))){
    fileError.value='该文件已经在清单里，请核对是否重复。';return
  }
  files.value.push(...list.map(file=>({file,name:file.name,code})))
}
function split(index:number){
  const current=trip.legs[index]
  const last=current.to
  current.to=''
  trip.legs.splice(index+1,0,leg(current.date,'',last))
}
function remove(index:number){
  trip.legs[index-1].to=trip.legs[index].to
  trip.legs.splice(index,1)
}
async function payload(upload:(file:File)=>Promise<number>){
  if(validation.value||typeof expense.value==='string'||!policy.value)throw Error()
  const result={...expense.value,ruleVersion:policy.value.ruleVersion,materialCodes:files.value.map(f=>f.code)}
  const attachmentIds:number[]=[]
  for(const f of files.value)attachmentIds.push(f.id??await upload(f.file!))
  return {...result,attachmentIds}
}
defineExpose({validation,payload})
</script>

<template>
  <p v-if="opinion" class="warn">退回意见 · {{opinion}}</p>
  <p v-if="previousError" class="warn">{{previousError}}</p>
  <h3>实际行程</h3>
  <FieldGuide :fields="trip.legs.map((l,i)=>['travel-mode-'+i,'第'+(i+1)+'段交通方式',l.mode])"
    hint="按顺序填写往返行程。途中经停可拆分为多段，金额均为元。" />
  <div v-for="(l,i) in trip.legs" :key="i" class="leg">
    <div class="inline"><strong>第 {{i+1}} 段</strong>
      <button type="button" class="text-link" v-if="trip.legs.length<20" @click="split(i)"><Plus :size="14"/>增加经停</button>
      <button type="button" class="text-link" v-if="i>0&&trip.legs.length>2" @click="remove(i)">并入上一段</button>
    </div>
    <div class="triple">
      <label>日期<input :id="'travel-date-'+i" type="date" v-model="l.date" :min="item.start" :max="item.end"/></label>
      <label>出发地<input v-model="l.from" maxlength="80" :readonly="i===0"/></label>
      <label>到达地<input v-model="l.to" maxlength="80" :readonly="i===trip.legs.length-1" @change="i<trip.legs.length-1&&(trip.legs[i+1].from=l.to)"/></label>
    </div>
    <div class="pair">
      <label>交通方式<input :id="'travel-mode-'+i" v-model="l.mode" maxlength="20" placeholder="如 高铁" /></label>
      <label>交通费<input :id="'travel-fare-'+i" v-model="l.fare" inputmode="decimal" placeholder="无费用填 0"/></label>
    </div>
  </div>
  <div class="triple">
    <label v-for="r in rows" :key="r.key">{{r.text}}
      <input :id="'travel-'+r.key" v-model="trip[r.key]" inputmode="decimal"/>
      <small>上限 {{yuan(limits[r.key])}}</small>
    </label>
  </div>
  <p v-if="typeof expense==='string'" class="warn">{{expense}}</p>
  <template v-else>
    <div class="figures" aria-live="polite">
      <div>报销总额<b>{{yuan(total)}}</b></div>
      <div>预计抵扣<b>{{yuan(net.offset)}}</b></div>
      <div>{{net.refund?'应归还':net.supplement?'应补付':'无需补退'}}<b>{{yuan(net.refund||net.supplement)}}</b></div>
    </div>
    <div class="inline"><h3>报销材料</h3><button type="button" class="text-link" :disabled="loading" @click="refresh"><RefreshCw :size="14"/>刷新清单</button></div>
    <p v-if="loading" class="hint">正在读取制度…</p>
    <p v-if="error" class="error">{{error}}</p>
    <template v-if="policy">
      <p class="hint">{{policy.policyName}} · 第 {{policy.ruleVersion}} 版 · JPG、PNG 或 PDF，单份最多 5 MB</p>
      <p v-for="notice in policy.notices" :key="notice" class="hint">{{notice}}</p>
      <label v-for="r in policy.requirements" :key="r.code">{{r.label}} · {{quantityText(r)}} · 已选 {{files.filter(f=>f.code===r.code).length}} 份
        <input type="file" :id="'travel-file-'+r.code" multiple accept=".pdf,.jpg,.jpeg,.png" :disabled="prior" @change="addFiles($event,r.code)"/>
      </label>
      <p v-if="fileError" class="error" role="alert">{{fileError}}</p>
      <div v-for="(f,i) in files" :key="i" class="attachment">
        <span>{{f.name}}</span>
        <select v-model="f.code" aria-label="材料类型">
          <option v-if="!policy.requirements.some(r=>r.code===f.code)" disabled :value="f.code">重新选择类型</option>
          <option v-for="r in policy.requirements" :key="r.code" :value="r.code">{{r.label}}</option>
        </select>
        <button type="button" :aria-label="'移除'+f.name" @click="files.splice(i,1);fileError=''"><X :size="16"/></button>
      </div>
    </template>
  </template>
</template>

<style scoped>
.leg{display:grid;gap:10px;background:#f7fafb;border:1px solid var(--line);border-radius:10px;padding:14px}
.attachment{display:grid;grid-template-columns:minmax(0,1fr) minmax(100px,35%) auto;align-items:center;gap:10px;font-size:13px}
.attachment span{overflow-wrap:anywhere}
</style>

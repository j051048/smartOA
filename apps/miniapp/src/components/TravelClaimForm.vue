<script setup lang="ts">
import FieldGuide from '@/components/FieldGuide.vue'
import { computed,onMounted,onUnmounted,reactive,ref,shallowRef,watch } from 'vue'
import { errorText,getClaim,precheck,travelAction } from '@/api'
import { formatCents,type PrecheckResult } from '@/domain'
import { matchMaterials,materialProgress,type Attachment } from '@/office'
import { confirmAction } from '@/routing'
import { chinaDay } from '@/workbench'
import { expenseData,expenseForm,expenseIssue,limits,projectedOffset,proofIssue } from '@/travel'
import { travelTotal,type TravelDetail } from '../../../shared/travel'
import Attachments from './Attachments.vue'
import MaterialPreviews from './MaterialPreviews.vue'

const props=defineProps<{item:TravelDetail;visible:boolean}>()
const emit=defineEmits<{done:[TravelDetail];back:[]}>()
const form=reactive(expenseForm(props.item,props.item.expense))
const cap=limits(props.item,props.item.policy)
const files=ref<Attachment[]>([]),rules=shallowRef<PrecheckResult>(),note=ref('')
const busy=ref(false),loading=ref(false),uploading=ref(false),editing=ref(false)
const previous=ref(false),previousError=ref(''),opinion=ref('')
const failure=ref(''),error=ref('')
const locked=computed(()=>busy.value || uploading.value || editing.value || previous.value)
const data=computed(()=>expenseData(form))
const total=computed(()=>data.value?travelTotal(data.value):0)
const net=computed(()=>projectedOffset(total.value,props.item.paidCents))
const check=computed(()=>materialProgress(files.value,rules.value?.requirements||[]))
const issue=computed(()=>expenseIssue(props.item,form,chinaDay()))
const returned=props.item.state==='returned'
let timer:ReturnType<typeof setTimeout>|undefined,generation=0
async function refresh(){
  clearTimeout(timer)
  const seq=++generation
  const cents=total.value
  if(!cents || cents>props.item.amountCents)return
  loading.value=true
  failure.value=''
  try{
    const next=await precheck('travel',cents)
    if(seq!==generation)return
    rules.value=next
    files.value=matchMaterials(files.value,next.requirements)
  }catch(e){if(seq===generation){rules.value=undefined;failure.value=errorText(e)}}
  finally{if(seq===generation)loading.value=false}
}
watch(total,cents=>{
  generation++;clearTimeout(timer)
  rules.value=undefined
  loading.value=false
  failure.value=''
  if(cents && cents<=props.item.amountCents)timer=setTimeout(refresh,300)
},{immediate:true})
onUnmounted(()=>{generation++;clearTimeout(timer)})
onMounted(async()=>{
  if(!returned || !props.item.claimId)return
  previous.value=true
  try{
    const old=await getClaim(props.item.claimId)
    if(old.state!=='rejected')throw new Error('原报账状态已更新，请返回并刷新。')
    opinion.value=old.records.find(r=>r.revision===old.revision && r.decision==='rejected')?.opinion||''
    files.value=matchMaterials(old.attachments,rules.value?.requirements||[])
  }catch(e){previousError.value=errorText(e)+' 请核实原单并重新提供材料。'}
  finally{previous.value=false}
})
function add(){
  const legs=form.legs
  if(locked.value||legs.length>=20)return
  const last=legs[legs.length-1]
  legs.splice(legs.length-1,0,{date:last.date,from:last.from,to:'',mode:'',fare:''})
  last.from=''
}
function remove(i:number){
  if(locked.value||i<=0||i>=form.legs.length-1)return
  form.legs.splice(i,1)
  form.legs[i].from=form.legs[i-1].to
}
function arrive(index:number){
  const leg=form.legs[index],next=form.legs[index+1]
  if(next&&!next.from.trim())next.from=leg.to.trim()
}
function recognize(id:number,code:string){
  const rule=rules.value?.requirements.find(r=>r.code===code)
  const file=files.value.find(f=>f.id===id)
  if(rule && file && !file.code && !locked.value){file.code=code;file.label=rule.label}
}
async function submit(){
  if(locked.value||loading.value)return
  const t=props.item
  error.value=issue.value||failure.value||proofIssue(total.value,rules.value,files.value)
  if(!error.value && returned && !note.value.trim())error.value='请填写本次补正说明。'
  if(error.value || !data.value || !rules.value)return
  busy.value=true
  try{
    const p=net.value
    const summary='报销 ¥'+formatCents(total.value)+'，抵扣借款 ¥'+formatCents(p.offset)+'。'+
      (p.refund?'预计需归还 ¥'+formatCents(p.refund)+'。':p.supplement?'预计补付 ¥'+formatCents(p.supplement)+'。':'无需收付款。')
    if(!await confirmAction(returned?'确认补正重提':'确认差旅报销',summary,'确认提交'))return
    emit('done',await travelAction(t.id,{version:t.version,action:'claim',note:note.value.trim()||'已按实际行程核对差旅费用和凭证。',
      ...data.value,ruleVersion:rules.value.ruleVersion,attachmentIds:files.value.map(f=>f.id),materialCodes:files.value.map(f=>f.code!)}))
  }catch(e){
    error.value=errorText(e)
    if((e as {status?:number}).status===409)await refresh()
  }finally{busy.value=false}
}
</script>

<template>
  <view id="travel-claim-form">
    <FieldGuide :fields="[['travel-mode-0','首段交通方式',form.legs[0]?.mode]]" />
    <view v-if="previous" class="hint">正在读取退回材料…</view>
    <view v-if="previousError" class="notice warning">{{previousError}}</view>
    <view v-if="opinion" class="notice warning wrap">退回意见 · {{opinion}}</view>
    <view class="card section">
      <view class="between"><text class="heading">实际行程</text><text class="hint">{{cap.days}} 天 · {{cap.days-1}} 晚</text></view>
      <view class="hint wrap">请核对每一段交通方式和票价，免费填 0。</view>
      <view v-for="(leg,i) in form.legs" :key="i" class="route">
        <view class="between">
          <text class="link">第 {{i+1}} 段</text>
          <picker mode="date" :value="leg.date" :start="item.start" :end="item.end"
            :disabled="locked || i===0 || i===form.legs.length-1" @change="leg.date=$event.detail.value">
            <text class="hint">{{leg.date}} {{i>0 && i<form.legs.length-1?'›':''}}</text>
          </picker>
          <button v-if="i>0 && i<form.legs.length-1" class="remove" :disabled="locked" @tap="remove(i)">移除</button>
        </view>
        <view class="pair">
          <label class="field">出发地<input v-model="leg.from" :disabled="locked||i===0" maxlength="80" placeholder="从哪里出发" /></label>
          <label class="field">到达地<input v-model="leg.to" :disabled="locked||i===form.legs.length-1" maxlength="80" placeholder="到哪里" @blur="arrive(i)" /></label>
        </view>
        <view class="pair">
          <label class="field" :id="'travel-mode-'+i">交通方式<input v-model="leg.mode" :disabled="locked" maxlength="20" placeholder="如高铁" /></label>
          <label class="field" :id="'travel-fare-'+i">票价（元）<input type="digit" v-model="leg.fare" :disabled="locked" maxlength="12" placeholder="0.00" /></label>
        </view>
      </view>
      <button v-if="form.legs.length<20" class="link section" id="travel-add-leg" :disabled="locked" @tap="add">＋ 在返程前增加一段</button>
    </view>

    <view class="card">
      <view class="heading">其他实报费用（元）</view>
      <view class="hint">请填写全程合计，无此费用可留空。</view>
      <label v-if="cap.lodging" class="field" id="travel-lodging">住宿费 · 上限 ¥{{formatCents(cap.lodging)}}<input v-model="form.lodging" type="digit" :disabled="locked" maxlength="12" placeholder="0.00" /></label>
      <label v-if="cap.meal" class="field" id="travel-meal">伙食费 · 上限 ¥{{formatCents(cap.meal)}}<input v-model="form.meal" type="digit" :disabled="locked" maxlength="12" placeholder="0.00" /></label>
      <label v-if="cap.local" class="field" id="travel-local">市内交通费 · 上限 ¥{{formatCents(cap.local)}}<input v-model="form.local" type="digit" :disabled="locked" maxlength="12" placeholder="0.00" /></label>
      <view v-if="!cap.lodging&&!cap.meal&&!cap.local" class="hint">本次适用标准仅支持报销行程票价。</view>
      <view class="notice">
        <view class="between"><text>合计报销</text><text class="money">¥{{formatCents(total)}}</text></view>
        <view class="between line"><text>预计抵扣借款</text><text>¥{{formatCents(net.offset)}}</text></view>
        <view class="between line"><text>{{net.refund?'预计应归还':'预计应补付'}}</text><text>¥{{formatCents(net.refund||net.supplement)}}</text></view>
      </view>
      <view v-if="issue && total" class="error">{{issue}}</view>
    </view>
    <view class="card">
      <view class="between"><text class="heading">报销材料</text>
        <button class="link" v-if="total && total<=item.amountCents" :disabled="locked||loading" @tap="refresh">{{loading?'读取中…':'刷新清单'}}</button></view>
      <view v-if="failure" class="error">{{failure}}</view>
      <template v-else-if="rules">
        <view class="hint">{{rules.policyName}} · 第 {{rules.ruleVersion}} 版</view>
        <view v-if="rules.formal && !rules.confirmed" class="notice warning">本金额档尚未核定，请联系财务后提交。</view>
        <view class="between line" v-for="r in check" :key="r.code">
          <text>{{r.label}} · {{r.quantity}}</text><text :class="r.issue?'remove':'muted'">{{r.issue||'已附 '+r.count+' 份'}}</text>
        </view>
        <view class="section">
          <Attachments heading="票据及行程凭证" :files="files" editable :rules="rules.requirements" :disabled="busy||editing||previous"
            @busy="uploading=$event" @change="files=matchMaterials($event,rules?.requirements||[])" />
        </view>
      </template>
      <view class="hint" v-else>{{loading?'正在读取材料…':'填写合规金额后，按学校材料清单上传。'}}</view>
    </view>
    <MaterialPreviews v-if="rules && files.length" :files="files" :amount-cents="total"
      :disabled="busy||uploading||previous" :active="visible && !busy" :has-contract="false" @recognized="recognize" @editing="editing=$event" />
    <view class="card">
      <label class="field">{{returned?'补正说明':'备注（选填）'}}
        <textarea v-model="note" :disabled="locked" maxlength="500" :placeholder="returned?'逐项说明补正情况':'说明费用明细或特殊情况'" />
      </label>
      <view v-if="editing" class="notice">请先保存或退出原件核对。</view>
      <view v-if="error" class="error">{{error}}</view>
      <view class="buttons">
        <button class="button secondary" :disabled="locked" @tap="emit('back')">返回详情</button>
        <button class="button" id="travel-claim-submit" :disabled="locked||loading" @tap="submit">{{busy?'请稍候…':returned?'补正重提':'提交报销'}}</button>
      </view>
    </view>
  </view>
</template>

<style scoped>
@import './travel.css';
.route{padding:24rpx 0;border-bottom:1px solid var(--line)}
.field{margin-top:20rpx;font-size:26rpx}
.remove{color:#ab4529;font-size:26rpx}
</style>

<script setup lang="ts">
import FieldGuide from '@/components/FieldGuide.vue'
import { computed,reactive,ref,shallowRef } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import { createTravel, errorText,getBudgetOptions,getTravels,requireUser } from '@/api'
import { formatCents,parseCents } from '@/domain'
import { estimateBudget,selectedProject,type BudgetOptions,type BudgetSelection } from '@/budget'
import { requestId } from '@/office'
import { confirmAction } from '@/routing'
import { advanceLimit,optionalAmount,planIssue,type PlanForm } from '@/travel'
import { travelDays,type TravelBoard } from '../../../../shared/travel'
import BudgetPanel from '@/components/BudgetPanel.vue'
import TravelStandard from '@/components/TravelStandard.vue'

const board=shallowRef<TravelBoard>(),budget=shallowRef<BudgetOptions>(),selection=ref<BudgetSelection>()
const form=reactive<PlanForm>({origin:'',destination:'',start:'',end:'',amount:'',advance:'',reason:''})
const busy=ref(false),loading=ref(false),error=ref(''),warning=ref(''),stale=ref(false)
const amount=computed(()=>parseCents(form.amount)||0)
const limit=computed(()=>board.value?advanceLimit(board.value.policy,amount.value):0)
const project=computed(()=>selectedProject(budget.value,selection.value))
const estimate=computed(()=>project.value && budget.value ? estimateBudget(project.value,amount.value,budget.value.warningPercent) : undefined)
const budgetIssue=computed(()=>{
  if(loading.value) return '正在读取经费项目…'
  if (!budget.value) return warning.value||'请刷新预算。'
  if (!budget.value.required || !budget.value.version) return '本年度预算尚未发布，请联系财务。'
  if (!budget.value.projects.length) return '部门尚未分配经费项目，请联系财务。'
  if (!project.value) return stale.value?'预算已变更，请重新选择项目。':'请选择经费项目。'
  if (!project.value.balance.availableCents) return '项目余额为零，请更换项目。'
  if (estimate.value?.exceeded) return '超出预算 ¥'+formatCents(-estimate.value.after)+'，请核对预计总额。'
  return ''
})
let request='',identity=''
async function load(){
  if(!requireUser() || loading.value) return
  loading.value=true
  warning.value=''
  try{
    const b=await getTravels()
    if(!b.canApply || !b.policy.version){
      board.value=undefined
      warning.value=b.policy.version?'当前账号或学校未开放差旅申请。':'学校尚未发布出差标准，请联系财务。'
      return
    }
    board.value=b
    if(!form.start)form.start=form.end=b.today
    budget.value=await getBudgetOptions()
    if(selection.value && !project.value){selection.value=undefined;stale.value=true}
  }catch(e){budget.value=undefined;warning.value=errorText(e)}
  finally{loading.value=false}
}
onLoad(load)
function select(projectCode:string) {
  const b=budget.value
  if(!b||busy.value||loading.value)return
  selection.value={budgetYear:b.year,budgetVersion:b.version,projectCode}
  stale.value=false
}
function start(date:string){
  form.start=date
  if(form.end<date) form.end=date
}
async function submit(){
  if(busy.value||loading.value||!board.value)return
  error.value=planIssue(form,board.value.policy,board.value.today)||budgetIssue.value
  if(error.value||!selection.value||!project.value)return
  const data={origin:form.origin.trim(),destination:form.destination.trim(),start:form.start,end:form.end,
    reason:form.reason.trim(),amountCents:amount.value,advanceCents:optionalAmount(form.advance)??0,
    policyVersion:board.value.policy.version,...selection.value}
  const next=JSON.stringify(data)
  if(next!==identity){ identity=next; request=requestId() }
  busy.value=true
  try{
    const msg=project.value.name+' 将预占 ¥'+formatCents(data.amountCents)+'。'+(data.advanceCents?'其中申请预借 ¥'+formatCents(data.advanceCents)+'。':'本次不申请借款。')
    if(!await confirmAction('提交出差申请',msg,'确认提交'))return
    const item=await createTravel({...data,requestId:request})
    uni.redirectTo({url:'/pages/travel/index?id='+item.id+'&created=1'})
  }catch(e){
    error.value=errorText(e)
    if((e as {status?:number}).status===409)await load()
  }finally{busy.value=false}
}
</script>

<template>
  <view class="sheet">
    <view v-if="!board && warning" class="card error">{{warning}} <button class="link" @tap="load">刷新</button></view>
    <view v-else-if="!board" class="hint empty">正在读取出差标准…</view>
    <view v-else id="travel-apply">
      <TravelStandard :policy="board.policy" />
      <view class="card">
        <FieldGuide :fields="[['travel-origin','出发地',form.origin], ['travel-destination','目的地',form.destination], ['travel-reason','事由',form.reason], ['travel-amount','总额',form.amount]]" />
        <view class="between"><text class="heading">行程计划</text><text class="state">{{travelDays(form.start,form.end)}} 天</text></view>
        <view class="pair">
          <label class="field" id="travel-origin">出发地<input v-model="form.origin" :disabled="busy" maxlength="80" placeholder="出发城市" /></label>
          <label class="field" id="travel-destination">目的地<input v-model="form.destination" :disabled="busy" maxlength="80" placeholder="到达城市" /></label>
        </view>
        <view class="pair">
          <picker id="travel-start" mode="date" :value="form.start" :start="board.today" :disabled="busy" @change="start($event.detail.value)">
            <view class="field">出发日期</view><view class="date">{{form.start}}</view>
          </picker>
          <picker id="travel-end" mode="date" :value="form.end" :start="form.start" :disabled="busy" @change="form.end=$event.detail.value">
            <view class="field">返程日期</view><view class="date">{{form.end}}</view>
          </picker>
        </view>
        <label class="field" id="travel-reason">出差事由<textarea v-model="form.reason" :disabled="busy" maxlength="500" placeholder="说明公务安排及出行目的" /></label>
      </view>
      <view class="card">
        <view class="heading">预计费用</view>
        <view class="pair">
          <label class="field" id="travel-amount">预计总额（元）<input type="digit" v-model="form.amount" :disabled="busy" maxlength="12" placeholder="0.00" /></label>
          <label class="field" id="travel-advance">预借款（元）<input type="digit" v-model="form.advance" :disabled="busy" maxlength="12" placeholder="不借可留空" /></label>
        </view>
        <view class="notice">借款上限为总额的 {{board.policy.advancePercent}}%<text v-if="amount">，本次最多 ¥{{formatCents(limit)}}</text>。借款包含在总额内。</view>
      </view>
      <view class="card">
        <BudgetPanel :budget="budget" :project="project" :estimate="estimate" :amount-cents="amount"
          :disabled="busy" :loading="loading" :issue="budgetIssue" :stale="stale" @select="select" @refresh="load" />
      </view>
      <view v-if="error" class="error">{{error}}</view>
      <button id="travel-submit" class="button" :disabled="busy||loading" @tap="submit">{{busy?'请稍候…':'提交申请并预占预算'}}</button>
    </view>
  </view>
</template>

<style scoped>
@import '../../components/travel.css';
</style>
